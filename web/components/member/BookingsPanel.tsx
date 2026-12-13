"use client";
import { backdropDismiss } from "@/lib/overlay";
import { memberErrorText, eventDetailsPath } from "@/lib/memberErrorText";

// Bookings — every reservation for the selected athlete (events, classes,
// privates) with check-in, event chat, cancel and change-request. Extracted
// from the old /member/bookings page so it can render both as the Bookings
// tab inside /member/schedule and on the /member/bookings deep link.
// Desktop ≥ md gets a real table (Date · Session · Type · Status · actions);
// mobile keeps stacked cards. All mutation flows are unchanged.

import { sharedGet } from "@/lib/sharedGet";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CheckSquare, MessageCircle } from "lucide-react";
import {
  resolveActiveProfileId,
  onActiveProfileChange,
  isFamilyScope,
  familyEligible,
} from "@/lib/activeProfile";
import SegmentedControl from "@/components/member/SegmentedControl";
import { EmptyState, AccentButton } from "@/components/member/ui";
import { kindIsWallClockUTC, wallClockUTCToInstant } from "@/lib/datetime";
import { effectiveClassStaff, staffNames } from "@/lib/staffAssignments";
import { refundPolicyView, type RefundPolicyEvent } from "@/lib/eventRefundPolicy";
import { CANCELED_LABEL, bookingIsActionable, classBookingState, isPastBooking, isUpcomingBooking } from "@/lib/memberClassCancel";

// Classes store the owner's wall clock pinned to UTC; events/privates are true
// instants. Render each in the CLUB's clock so a traveling parent (or any
// viewer outside the club's tz) sees the club's day and hour, not her own.
// Fixes the DST bug reported 2026-12-13 (parent portal showed class on yesterday).
function timeOpts(kind: Booking["kind"], clubTz: string | null): Intl.DateTimeFormatOptions {
  return {
    hour: "numeric",
    minute: "2-digit",
    ...(kindIsWallClockUTC(kind ?? "event")
      ? { timeZone: "UTC" as const }
      : clubTz
        ? { timeZone: clubTz }
        : {}),
  };
}
function dateOpts(
  kind: Booking["kind"],
  clubTz: string | null,
  base: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatOptions {
  return {
    ...base,
    ...(kindIsWallClockUTC(kind ?? "event")
      ? { timeZone: "UTC" as const }
      : clubTz
        ? { timeZone: clubTz }
        : {}),
  };
}

type Booking = {
  id: string;
  status: string;
  kind?: "event" | "class" | "private";
  coach?: string | null;
  /** Which athlete this reservation belongs to. Carried on the booking itself
   *  because in family scope the list mixes athletes, and check-in / cancel
   *  must act on the booking's owner rather than the current selection. */
  memberId: string;
  memberFirstName: string;
  // Self check-in target: classSession id for classes, event id for events.
  checkinId?: string | null;
  checkedInAt?: string | null;
  /** The CLUB cancelled this class day: it stays listed, marked Canceled, with no actions. */
  dayCanceled?: boolean;
  cancelReason?: string | null;
  event: {
    id: string;
    name: string;
    type: string;
    startsAt: string;
    endsAt: string;
    capacity?: number | null;
    customEventType: { name: string; color: string; textColor: string } | null;
    pricingModel?: string | null;
  } & Partial<Omit<RefundPolicyEvent, "startsAt">>;
};

/** The event's refund policy under its booking: the sentence and the club's note. */
function refundLine(b: Booking, tz: string | null): string | null {
  if (b.event.pricingModel === "FREE") return null;
  const v = refundPolicyView(b.event, { timezone: tz }, new Date());
  return v ? v.lines.join(" ") : null;
}

type MemberContext = {
  id: string;
  firstName: string;
  lastName: string;
  kind: "self" | "child";
  bookings: Booking[];
};

type RawAttendanceRecord = {
  id: string;
  status: string;
  checkedInAt?: string | null;
  classSession: {
    id: string;
    startsAt: string;
    endsAt: string;
    staffOverride?: unknown;
    canceled?: boolean;
    cancelReason?: string | null;
    cancelNotifyAudience?: string | null;
    recurringClass: {
      id: string;
      name: string;
      color: string | null;
      textColor: string | null;
      assignedStaffIds: unknown;
    } | null;
  } | null;
};

type RawPrivateBooking = {
  id: string;
  status: string;
  createdAt: string;
  confirmedStartAt: string | null;
  confirmedEndAt: string | null;
  requestedSlots: unknown;
  lessonType: { id: string; title: string; durationMin: number } | null;
  coach: { id: string; firstName: string; lastName: string } | null;
};

// Pull the earliest requested slot date+time from the JSON column. Returns a
// best-effort ISO string for display purposes; falls back to createdAt if the
// slot data is malformed so the booking still appears in the list.
function firstRequestedSlotAt(raw: unknown, fallback: string): string {
  if (!Array.isArray(raw) || raw.length === 0) return fallback;
  const sorted = (raw as Array<{ date?: string; startTime?: string }>)
    .filter((s) => typeof s?.date === "string" && typeof s?.startTime === "string")
    .sort((a, b) => `${a.date}T${a.startTime}`.localeCompare(`${b.date}T${b.startTime}`));
  const first = sorted[0];
  if (!first?.date || !first?.startTime) return fallback;
  // Strings are stored as "YYYY-MM-DD" + "HH:mm" in the request payload.
  // new Date("YYYY-MM-DDTHH:mm") parses as local time, which matches how
  // the member entered their preferred slot.
  const iso = new Date(`${first.date}T${first.startTime}`);
  return Number.isNaN(iso.getTime()) ? fallback : iso.toISOString();
}

/** Athlete-agnostic booking shape; the owner is stamped on at assembly. */
type UnownedBooking = Omit<Booking, "memberId" | "memberFirstName">;

function privateBookingsToBookings(records: RawPrivateBooking[] | undefined): UnownedBooking[] {
  if (!records) return [];
  return records
    .filter((r) => r.lessonType)
    .map((r) => {
      const startsAt =
        r.confirmedStartAt ?? firstRequestedSlotAt(r.requestedSlots, r.createdAt);
      const endsAt =
        r.confirmedEndAt ??
        new Date(
          new Date(startsAt).getTime() + (r.lessonType!.durationMin || 60) * 60_000,
        ).toISOString();
      const coachName = r.coach
        ? `${r.coach.firstName} ${r.coach.lastName}`.trim() || null
        : null;
      return {
        id: `private:${r.id}`,
        status: r.status,
        kind: "private" as const,
        coach: coachName,
        event: {
          id: r.id,
          name: r.lessonType!.title,
          type: "PRIVATE",
          startsAt,
          endsAt,
          capacity: null,
          customEventType: null,
        },
      };
    });
}

function classAttendanceToBookings(
  records: RawAttendanceRecord[] | undefined,
  staffById: Map<string, string>,
): UnownedBooking[] {
  if (!records) return [];
  return records
    .filter((r) => r.classSession && r.classSession.recurringClass)
    .map((r) => {
      const cs = r.classSession!;
      const rc = cs.recurringClass!;
      // A one-day substitute (ClassSession.staffOverride) wins over the series.
      const staffIds = effectiveClassStaff(rc.assignedStaffIds, cs.staffOverride).staffIds;
      const coach = staffNames(staffIds, staffById).join(", ") || null;
      // Status semantics differ: AttendanceRecord uses PRESENT/LATE/DROP_IN/TRIAL
      // ahead of time as "booked" markers. Show all as Confirmed in the list —
      // unless the club cancelled the class day, which reads "Canceled".
      const state = classBookingState(cs);
      return {
        id: `class:${r.id}`,
        status: state.status,
        dayCanceled: state.dayCanceled,
        cancelReason: state.cancelReason,
        kind: "class" as const,
        coach,
        checkinId: cs.id,
        checkedInAt: r.checkedInAt ?? null,
        event: {
          id: rc.id,
          name: rc.name,
          type: "CLASS",
          startsAt: cs.startsAt,
          endsAt: cs.endsAt,
          capacity: null,
          customEventType: rc.color
            ? { name: "Class", color: rc.color, textColor: rc.textColor || "#fff" }
            : null,
        },
      };
    });
}

const builtInColors: Record<string, { bg: string; fg: string }> = {
  CLASS: { bg: "var(--color-primary)", fg: "#fff" },
  PRIVATE: { bg: "var(--color-primary)", fg: "#fff" },
  CLINIC: { bg: "var(--color-success)", fg: "#1F1F23" },
  CAMP: { bg: "var(--color-warning)", fg: "#fff" },
  TOURNAMENT: { bg: "#FCE4E0", fg: "#7B2415" },
  OTHER: { bg: "var(--color-bg)", fg: "var(--color-muted)" },
};

const statusBadge: Record<string, { bg: string; fg: string; label: string }> = {
  CONFIRMED: { bg: "var(--color-success)", fg: "#1F1F23", label: "Confirmed" },
  WAITLISTED: { bg: "var(--color-warning)", fg: "#fff", label: "Waitlisted" },
  CANCELED: { bg: "var(--color-bg)", fg: "var(--color-muted)", label: "Canceled" },
  ATTENDED: { bg: "var(--color-primary)", fg: "#fff", label: "Attended" },
  NO_SHOW: { bg: "#FCE4E0", fg: "#7B2415", label: "No show" },
  // PrivateBooking states. REQUESTED + PENDING_COACH are pre-confirmation —
  // the athlete is waiting on the coach to accept / propose a time.
  REQUESTED: { bg: "var(--color-warning)", fg: "#fff", label: "Requested" },
  PENDING_COACH: { bg: "var(--color-warning)", fg: "#fff", label: "Pending coach" },
  COMPLETED: { bg: "var(--color-bg)", fg: "var(--color-muted)", label: "Completed" },
  DECLINED: { bg: "#FCE4E0", fg: "#7B2415", label: "Declined" },
};

function getEventColor(b: Booking) {
  // A cancelled class day is greyed out wherever its colour chip appears (same grey as the schedule).
  if (b.dayCanceled) return { bg: "#E7E5E4", fg: "#78716C" };
  if (b.event.customEventType) {
    return { bg: b.event.customEventType.color, fg: b.event.customEventType.textColor };
  }
  return builtInColors[b.event.type] || builtInColors.OTHER;
}

function getEventLabel(b: Booking) {
  if (b.event.customEventType) return b.event.customEventType.name;
  return b.event.type.charAt(0) + b.event.type.slice(1).toLowerCase();
}

// Registrations that are NOT bookings yet (Phase 5). A registration awaiting a
// coach has no Booking by design — Booking is the confirmed spot — so without
// this a family who signed up for a tournament saw nothing at all here until
// somebody approved them. Rendered from the same resolver as the confirmation
// page and the emails, so the words match what they were sent.
type PendingRegistration = {
  id: string;
  memberId: string | null;
  memberName: string;
  eventId: string;
  eventName: string;
  startsAt: string;
  headline: string;
  chargeTiming: string;
  refundPolicy?: string[];
  waitingOn: "COACH" | "PARENT" | "PAYMENT" | "COMPLETE" | "CANCELED";
  waitingOnLabel: string;
  confirmationCode: string;
};

function RegistrationRequests({ memberId }: { memberId: string | null }) {
  const [rows, setRows] = useState<PendingRegistration[]>([]);

  useEffect(() => {
    fetch("/api/member/registrations")
      .then((r) => (r.ok ? r.json() : { registrations: [] }))
      .then((d) => setRows(Array.isArray(d.registrations) ? d.registrations : []))
      .catch(() => setRows([]));
  }, []);

  // Only the states with no Booking behind them: everything else is already in
  // the list below, and showing it twice would double-count the same spot.
  const shown = rows.filter(
    (r) =>
      (r.waitingOn === "COACH" || r.waitingOn === "PARENT") &&
      (!memberId || r.memberId === memberId),
  );
  if (shown.length === 0) return null;

  return (
    <div className="mb-4 space-y-2">
      {shown.map((r) => {
        const needsReply = r.waitingOn === "PARENT";
        return (
          <div
            key={r.id}
            className={`pcard p-4 ${needsReply ? "border-amber-300 bg-amber-50" : ""}`}
          >
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-stone-900">
                  {r.eventName}
                  <span className="ml-2 text-[12px] font-normal text-stone-500">
                    {r.memberName} · #{r.confirmationCode}
                  </span>
                </p>
                <p className="text-xs text-stone-600 mt-0.5">{r.headline}</p>
                <p className="text-[12px] text-stone-500 mt-0.5">{r.chargeTiming}</p>
                {(r.refundPolicy ?? []).map((l) => <p key={l} className="text-[12px] text-stone-500 mt-0.5">{l}</p>)}
              </div>
              {needsReply ? (
                <Link
                  href={`/member/bookings/${r.id}/proposal`}
                  className="text-xs px-3 py-1.5 rounded-lg bg-amber-900 text-amber-50 font-semibold hover:bg-amber-800 flex-shrink-0"
                >
                  Review the change
                </Link>
              ) : (
                <span className="text-[12px] px-2 py-1 rounded-full bg-stone-100 text-stone-600 flex-shrink-0">
                  {r.waitingOnLabel}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function BookingsPanel({ showContextNote = false }: { showContextNote?: boolean }) {
  const router = useRouter();
  const [members, setMembers] = useState<MemberContext[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<"upcoming" | "past" | "all">("upcoming");
  // Manage-booking sheet: privates can cancel or request a time change;
  // classes and events can cancel (refunds always go to staff review).
  const [manage, setManage] = useState<{
    kind: "private" | "class" | "event";
    id: string;
    name: string;
    /** Owning athlete, so the optimistic update lands on the right row. */
    memberId: string;
  } | null>(null);
  const [manageMode, setManageMode] = useState<"menu" | "cancel" | "change">("menu");
  // What canceling this event means for their money, from the server, shown
  // before they confirm and sent back with the confirm (lib/eventRefundPolicy).
  const [cancelPlan, setCancelPlan] = useState<{ text: string; token: string; blocked: boolean } | null>(null);
  const [planError, setPlanError] = useState("");
  const [cancelError, setCancelError] = useState("");
  const planFor = manage?.kind === "event" && manageMode === "cancel" ? manage.id : null;
  useEffect(() => {
    setCancelPlan(null);
    setPlanError("");
    setCancelError("");
    if (!planFor) return;
    let live = true;
    fetch(`/api/member/bookings/cancel?kind=event&id=${encodeURIComponent(planFor)}`, { cache: "no-store" })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!live) return;
        if (r.ok) setCancelPlan(d);
        else setPlanError(memberErrorText(d, "We couldn't check what canceling would mean. Close this and try again."));
      })
      .catch(() => live && setPlanError("We couldn't check what canceling would mean. Check your connection and try again."));
    return () => { live = false; };
  }, [planFor]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState<string | null>(null);
  const [checkinBusy, setCheckinBusy] = useState<string | null>(null);
  // Event check-ins confirmed this session (event rows carry no attendance
  // state from the portal payload, so we track success locally).
  const [eventCheckedIn, setEventCheckedIn] = useState<Set<string>>(new Set());

  // Club.timezone (IANA) from the portal payload. Class times are stored as
  // wall clock pinned to UTC, so the check-in window needs this to know the
  // REAL instant a class starts. null = not set: fall back to treating the
  // stored stamp as the instant (pre-timezone behavior).
  const [clubTz, setClubTz] = useState<string | null>(null);

  // Check-in opens 1h before start and closes 12h after end (mirrors the
  // server rules in /api/member/checkin/[id]).
  function withinCheckinWindow(b: Booking): boolean {
    const now = Date.now();
    const isClass = b.kind === "class";
    const start = (isClass ? wallClockUTCToInstant(b.event.startsAt, clubTz) : new Date(b.event.startsAt)).getTime();
    const end = (isClass ? wallClockUTCToInstant(b.event.endsAt, clubTz) : new Date(b.event.endsAt)).getTime();
    return now >= start - 60 * 60_000 && now <= end + 12 * 3_600_000;
  }

  async function checkIn(b: Booking) {
    const target = b.kind === "class" ? b.checkinId : b.event.id;
    if (!target) return;
    setCheckinBusy(b.id);
    const res = await fetch(`/api/member/checkin/${target}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // The booking's own athlete — in family scope `activeId` is a sentinel,
      // and even per-child it would be right only by coincidence.
      body: JSON.stringify({ memberId: b.memberId }),
    });
    const d = await res.json().catch(() => ({}));
    setCheckinBusy(null);
    if (!res.ok) {
      setToast(memberErrorText(d, "Couldn't check in — ask your club for help."));
      return;
    }
    setToast(d.message || "Checked in.");
    if (b.kind === "event") {
      setEventCheckedIn((prev) => new Set(prev).add(b.event.id));
    } else {
      const stamped = new Date().toISOString();
      setMembers((prev) =>
        prev.map((m) =>
          m.id === b.memberId
            ? { ...m, bookings: m.bookings.map((x) => (x.id === b.id ? { ...x, checkedInAt: stamped } : x)) }
            : m,
        ),
      );
    }
  }

  async function openEventChat(eventId: string) {
    setChatBusy(eventId);
    const res = await fetch(`/api/member/events/${eventId}/chat`, { method: "POST" });
    const d = await res.json().catch(() => ({}));
    setChatBusy(null);
    if (!res.ok || !d.groupId) {
      setToast(memberErrorText(d, "Couldn't open the event chat."));
      return;
    }
    router.push(`/member/messages/group/${d.groupId}`);
  }

  useEffect(() => {
    (async () => {
      const portal = await sharedGet<any>("/api/member/portal").then((r) => (r.ok ? r.data : null));
      if (!portal) { setLoading(false); return; }
      if (typeof portal?.club?.timezone === "string") setClubTz(portal.club.timezone);

      // Resolve coach names for class attendance records by looking up the
      // assigned staff IDs we already have in the payload.
      const staffIds = new Set<string>();
      const collect = (arr: RawAttendanceRecord[] | undefined) => {
        for (const r of arr ?? []) {
          if (!r.classSession?.recurringClass) continue;
          effectiveClassStaff(r.classSession.recurringClass.assignedStaffIds, r.classSession.staffOverride)
            .staffIds.forEach((id) => staffIds.add(id));
        }
      };
      collect(portal?.user?.memberProfile?.attendanceRecords);
      for (const g of portal?.user?.guardianOf ?? []) collect(g.member?.attendanceRecords);

      const staffById = new Map<string, string>();
      if (staffIds.size > 0) {
        const res = await fetch("/api/member/staff").then((r) => (r.ok ? r.json() : []));
        const items: Array<{ id: string; firstName: string; lastName: string }> = Array.isArray(res) ? res : res.items ?? [];
        for (const u of items) staffById.set(u.id, `${u.firstName} ${u.lastName}`.trim());
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const own = (m: any, rows: UnownedBooking[]): Booking[] =>
        rows.map((b) => ({ ...b, memberId: m.id, memberFirstName: m.firstName }));

      const list: MemberContext[] = [];
      if (portal?.user?.memberProfile) {
        const m = portal.user.memberProfile;
        list.push({
          id: m.id,
          firstName: m.firstName,
          lastName: m.lastName,
          kind: "self",
          bookings: own(m, [
            ...((m.bookings ?? []) as UnownedBooking[]).map((b) => ({ ...b, kind: "event" as const })),
            ...classAttendanceToBookings(m.attendanceRecords, staffById),
            ...privateBookingsToBookings(m.privateBookings),
          ]),
        });
      }
      for (const g of portal?.user?.guardianOf ?? []) {
        list.push({
          id: g.member.id,
          firstName: g.member.firstName,
          lastName: g.member.lastName,
          kind: "child",
          bookings: own(g.member, [
            ...((g.member.bookings ?? []) as UnownedBooking[]).map((b) => ({ ...b, kind: "event" as const })),
            ...classAttendanceToBookings(g.member.attendanceRecords, staffById),
            ...privateBookingsToBookings(g.member.privateBookings),
          ]),
        });
      }
      setMembers(list);
      setActiveId(
        resolveActiveProfileId(
          list.map((m) => m.id),
          { allowFamily: true, defaultFamily: familyEligible(list) },
        ),
      );
      setLoading(false);
    })();
  }, []);

  // Follow the account-level switcher (shared across all portal pages).
  useEffect(() => onActiveProfileChange((id) => id && setActiveId(id)), []);

  const family = isFamilyScope(activeId);
  const active = useMemo(() => members.find((m) => m.id === activeId), [members, activeId]);
  // Every reservation in scope. The old code collected all accessible members'
  // bookings and then threw away everyone but `activeId` — which is why
  // booking a second child appeared to erase the first.
  const scoped = useMemo(
    () => (family ? members.flatMap((m) => m.bookings) : active?.bookings ?? []),
    [family, members, active],
  );

  const now = new Date();
  // Terminal statuses never appear in "upcoming" regardless of time, since
  // they're no longer actionable. DECLINED/COMPLETED come from privates;
  // CANCELED applies to events and classes (TERMINAL_BOOKING_STATUSES).
  // A class day the CLUB cancelled is the exception: it stays under Upcoming,
  // marked Canceled, until its time passes (lib/memberClassCancel).
  const filtered = scoped
    .filter((b) => {
      const at = { status: b.status, dayCanceled: b.dayCanceled, startMs: new Date(b.event.startsAt).getTime() };
      if (filter === "upcoming") return isUpcomingBooking(at, now.getTime());
      if (filter === "past") return isPastBooking(at, now.getTime());
      return true;
    })
    .sort((a, b) => new Date(a.event.startsAt).getTime() - new Date(b.event.startsAt).getTime());

  async function submitManage() {
    if (!manage) return;
    setBusy(true);
    const action = manageMode === "cancel" ? "CANCEL" : "REQUEST_CHANGE";
    const res =
      manage.kind === "private"
        ? await fetch(`/api/member/privates/${manage.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action, reason: reason.trim() || null }),
          })
        : await fetch(`/api/member/bookings/cancel`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: manage.kind, id: manage.id, reason: reason.trim() || null, ...(cancelPlan ? { agreed: cancelPlan.token } : {}) }),
          });
    setBusy(false);
    if (res.ok) {
      const d = await res.json().catch(() => ({}));
      if (action === "CANCEL") {
        setMembers((prev) =>
          prev.map((m) =>
            m.id === manage.memberId
              ? {
                  ...m,
                  bookings: m.bookings.map((b) => {
                    if (manage.kind === "private") {
                      return b.kind === "private" && b.event.id === manage.id ? { ...b, status: "CANCELED" } : b;
                    }
                    if (manage.kind === "class") {
                      return b.kind === "class" && b.id === `class:${manage.id}` ? { ...b, status: "CANCELED" } : b;
                    }
                    return b.kind === "event" && b.id === manage.id ? { ...b, status: "CANCELED" } : b;
                  }),
                }
              : m,
          ),
        );
        // Paid bookings return a refund-request message — surface it verbatim
        // so the member knows the refund is requested, not automatic.
        setToast(
          typeof d.message === "string" && d.message
            ? d.message
            : "Booking canceled — your club has been notified.",
        );
      } else {
        setToast("Change request sent to your coach.");
      }
      setManage(null);
      setReason("");
    } else {
      const d = await res.json().catch(() => ({}));
      const text = memberErrorText(d, "Something went wrong. Please try again.");
      if (manage.kind === "event") {
        // Still registered: the reason stays on the sheet, and what they'd be
        // agreeing to now if it changed (a deadline that just passed).
        setCancelError(text);
        if (d.plan) setCancelPlan(d.plan);
      } else setToast(text);
    }
    setTimeout(() => setToast(null), 3500);
  }

  // Row action cluster, shared by the table + cards.
  function actionsFor(b: Booking) {
    if (!bookingIsActionable(b)) return null;
    if (b.kind === "private") {
      return (
        <button
          onClick={() => { setManage({ kind: "private", id: b.event.id, name: b.event.name, memberId: b.memberId }); setManageMode("menu"); setReason(""); }}
          className="text-xs px-3 py-1.5 rounded-md border border-stone-300 text-stone-700 hover:bg-stone-50 whitespace-nowrap"
        >
          Manage
        </button>
      );
    }
    return (
      <>
        {withinCheckinWindow(b) &&
          (b.checkedInAt || (b.kind === "event" && eventCheckedIn.has(b.event.id)) ? (
            <span className="text-xs px-3 py-1.5 rounded-md bg-green-50 text-green-700 font-medium inline-flex items-center gap-1 whitespace-nowrap">
              <CheckSquare className="h-3.5 w-3.5" strokeWidth={2} />
              Checked in
            </span>
          ) : (
            <button
              disabled={checkinBusy === b.id}
              onClick={() => checkIn(b)}
              className="text-xs px-3 py-1.5 rounded-md bg-stone-900 text-white font-medium hover:bg-stone-700 disabled:opacity-50 whitespace-nowrap"
            >
              {checkinBusy === b.id ? "Checking in…" : "Check in"}
            </button>
          ))}
        {b.kind === "event" && (
          <Link
            href={eventDetailsPath(b.event.id, b.memberId)}
            className="text-xs px-3 py-1.5 rounded-md border border-stone-300 text-stone-700 hover:bg-stone-50 inline-flex items-center whitespace-nowrap"
          >
            Details
          </Link>
        )}
        {b.kind === "event" && (
          <button
            disabled={chatBusy === b.event.id}
            onClick={() => openEventChat(b.event.id)}
            className="text-xs px-3 py-1.5 rounded-md border border-stone-300 text-stone-700 hover:bg-stone-50 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap"
          >
            <MessageCircle className="h-3.5 w-3.5" strokeWidth={2} />
            {chatBusy === b.event.id ? "Opening…" : "Chat"}
          </button>
        )}
        {new Date(b.event.startsAt) > new Date() && (
          <button
            onClick={() => {
              setManage({
                kind: b.kind as "class" | "event",
                id: b.kind === "class" ? b.id.replace(/^class:/, "") : b.id,
                name: b.event.name,
                memberId: b.memberId,
              });
              setManageMode("cancel");
              setReason("");
            }}
            className="text-xs px-3 py-1.5 rounded-md border border-stone-300 text-stone-700 hover:bg-stone-50 whitespace-nowrap"
          >
            Cancel
          </button>
        )}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <SegmentedControl
          className="!w-auto"
          size="sm"
          ariaLabel="Booking filter"
          options={[
            { value: "upcoming", label: "Upcoming" },
            { value: "past", label: "Past" },
            { value: "all", label: "All" },
          ]}
          value={filter}
          onChange={(v) => setFilter(v as typeof filter)}
        />
        {showContextNote && (family || active) && (
          <span className="text-xs text-stone-400">
            {family
              ? "Every reservation across your athletes — whoever booked it."
              : `Every reservation for ${active!.kind === "self" ? "you" : active!.firstName} — whoever booked it.`}
          </span>
        )}
      </div>

      <RegistrationRequests memberId={active?.id ?? null} />

      {loading ? (
        <div className="text-center py-8 text-stone-400 text-sm">Loading…</div>
      ) : !family && !active ? (
        <div className="pcard p-12 text-center">
          <p className="text-base font-medium text-stone-900 mb-1">No member context</p>
          <p className="text-sm text-stone-500">Link a child or contact your club to get started.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="pcard">
          <EmptyState
            icon={<CheckSquare className="h-6 w-6" strokeWidth={2} />}
            title="No bookings found"
            description={
              filter !== "upcoming"
                ? "No bookings in this category."
                : family
                  ? "None of your athletes have upcoming bookings."
                  : `${active!.kind === "self" ? "You have" : `${active!.firstName} has`} no upcoming bookings.`
            }
            action={<AccentButton href="/member/shop">Browse Book</AccentButton>}
          />
        </div>
      ) : (
        <>
          {/* ── Desktop table ── */}
          <div className="hidden md:block pcard overflow-hidden">
            <table className="w-full text-left">
              <thead>
                <tr className="bg-stone-50">
                  {(family
                    ? ["Date", "Athlete", "Session", "Type", "Status", ""]
                    : ["Date", "Session", "Type", "Status", ""]
                  ).map((h, i) => (
                    <th
                      key={i}
                      scope="col"
                      className="text-[12px] font-bold uppercase tracking-[0.05em] text-stone-400 px-4 py-2.5"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((b) => {
                  const c = getEventColor(b);
                  const s = statusBadge[b.status] || statusBadge.CONFIRMED;
                  return (
                    <tr key={b.id} className="border-t border-stone-100">
                      <td className="px-4 py-3 text-[12.5px] font-semibold text-stone-900 whitespace-nowrap">
                        {new Date(b.event.startsAt).toLocaleDateString("en-US", dateOpts(b.kind, clubTz, { month: "short", day: "numeric" }))}
                      </td>
                      {family && (
                        <td className="px-4 py-3 text-[12.5px] font-semibold text-stone-700 whitespace-nowrap">
                          {b.memberFirstName}
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <div className={`text-[13px] font-semibold ${b.dayCanceled ? "text-stone-500 line-through" : "text-stone-900"}`}>{b.event.name}</div>
                        <div className="text-[12px] text-stone-500">
                          {new Date(b.event.startsAt).toLocaleTimeString("en-US", timeOpts(b.kind, clubTz))}
                          {b.coach ? ` · ${b.coach}` : ""}
                        </div>
                        {b.kind === "event" && refundLine(b, clubTz) && (
                          <div className="text-[12px] text-stone-500">{refundLine(b, clubTz)}</div>
                        )}
                        {b.dayCanceled && (
                          <div className="text-[12px] text-red-700">{b.cancelReason ? `${CANCELED_LABEL}: ${b.cancelReason}` : "The club canceled this class day."}</div>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-[12px] px-1.5 py-0.5 rounded font-medium whitespace-nowrap" style={{ background: c.bg, color: c.fg }}>
                          {getEventLabel(b)}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-[12px] px-1.5 py-0.5 rounded-full font-medium whitespace-nowrap" style={{ background: s.bg, color: s.fg }}>
                          {s.label}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1.5">{actionsFor(b)}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* ── Mobile cards ── */}
          <div className="md:hidden space-y-3">
            {filtered.map((b) => {
              const c = getEventColor(b);
              const s = statusBadge[b.status] || statusBadge.CONFIRMED;
              return (
                <div key={b.id} className="pcard p-4">
                  <div className="flex items-start gap-4">
                    <div
                      className="w-12 h-12 rounded-lg flex flex-col items-center justify-center flex-shrink-0 text-base font-bold leading-none"
                      style={{ background: c.bg, color: c.fg }}
                    >
                      {new Date(b.event.startsAt).toLocaleDateString("en-US", dateOpts(b.kind, clubTz, { day: "numeric" }))}
                      <span className="text-[12px] font-extrabold mt-0.5 tracking-wide">
                        {new Date(b.event.startsAt).toLocaleDateString("en-US", dateOpts(b.kind, clubTz, { month: "short" })).toUpperCase()}
                      </span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap mb-0.5">
                        {family && (
                          <span
                            className="text-[12px] px-1.5 py-0.5 rounded-full font-semibold"
                            style={{ background: "var(--club-accent-soft)", color: "var(--club-accent)" }}
                          >
                            {b.memberFirstName}
                          </span>
                        )}
                        <h3 className={`text-sm font-semibold ${b.dayCanceled ? "text-stone-500 line-through" : "text-stone-900"}`}>{b.event.name}</h3>
                        <span
                          className="text-[12px] px-1.5 py-0.5 rounded font-medium"
                          style={{ background: c.bg, color: c.fg }}
                        >
                          {getEventLabel(b)}
                        </span>
                        <span
                          className="text-[12px] px-1.5 py-0.5 rounded-full font-medium"
                          style={{ background: s.bg, color: s.fg }}
                        >
                          {s.label}
                        </span>
                      </div>
                      <p className="text-xs text-stone-500">
                        {new Date(b.event.startsAt).toLocaleDateString("en-US", dateOpts(b.kind, clubTz, {
                          weekday: "long", month: "long", day: "numeric",
                        }))}
                        {" · "}
                        {new Date(b.event.startsAt).toLocaleTimeString("en-US", timeOpts(b.kind, clubTz))}
                        {" – "}
                        {new Date(b.event.endsAt).toLocaleTimeString("en-US", timeOpts(b.kind, clubTz))}
                        {b.coach ? ` · Coach ${b.coach}` : ""}
                      </p>
                      {b.kind === "event" && refundLine(b, clubTz) && (
                        <p className="text-xs text-stone-500 mt-0.5">{refundLine(b, clubTz)}</p>
                      )}
                      {b.dayCanceled && (
                        <p className="text-xs text-red-700 mt-0.5">{b.cancelReason ? `${CANCELED_LABEL}: ${b.cancelReason}` : "The club canceled this class day."}</p>
                      )}
                    </div>
                  </div>
                  {bookingIsActionable(b) && (
                    <div className="mt-3 pt-3 border-t border-stone-100 flex flex-wrap justify-end gap-2">
                      {actionsFor(b)}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {manage && (
        <div
          className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 p-4"
          {...backdropDismiss(() => setManage(null))}
        >
          <div className="bg-white rounded-2xl w-full max-w-sm p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-stone-900 mb-0.5">Manage booking</h3>
            <p className="text-xs text-stone-500 mb-4">{manage.name}</p>
            {manageMode === "menu" ? (
              <div className="space-y-2">
                <button
                  onClick={() => setManageMode("change")}
                  className="w-full text-left px-3 py-2.5 rounded-lg border border-stone-200 text-sm text-stone-800 hover:bg-stone-50"
                >
                  Request a time change
                </button>
                <button
                  onClick={() => setManageMode("cancel")}
                  className="w-full text-left px-3 py-2.5 rounded-lg border border-red-200 text-sm text-red-700 hover:bg-red-50"
                >
                  Cancel this booking
                </button>
                <button onClick={() => setManage(null)} className="w-full px-3 py-2 text-sm text-stone-500">
                  Close
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block text-xs font-medium text-stone-700">
                  {manageMode === "cancel" ? "Reason for cancelling (optional)" : "What change do you need?"}
                </label>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={3}
                  placeholder={manageMode === "cancel" ? "Let your coach know why…" : "e.g. Can we move to Thursday evening?"}
                  className="w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-stone-900"
                />
                {manageMode === "cancel" && manage.kind === "event" && (
                  planError
                    ? <p role="alert" className="text-[13px] text-red-700">{planError}</p>
                    : <p className="text-[13px] text-stone-900 bg-stone-50 border border-stone-200 rounded-lg px-3 py-2">{cancelPlan ? cancelPlan.text : "Checking your refund…"}</p>
                )}
                {cancelError && <p role="alert" className="text-[13px] text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{cancelError}</p>}
                {manageMode === "cancel" && manage.kind !== "event" && (
                  <p className="text-[12px] text-stone-500">
                    Already paid (card or package credit)? Refunds aren&apos;t automatic — canceling
                    sends a refund request and your club will follow up.
                  </p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => (manage.kind === "private" ? setManageMode("menu") : setManage(null))}
                    className="flex-1 px-3 py-2 border border-stone-300 rounded-lg text-sm text-stone-700 hover:bg-stone-50"
                  >
                    Back
                  </button>
                  <button
                    disabled={busy || (manageMode === "cancel" && manage.kind === "event" && (!cancelPlan || cancelPlan.blocked))}
                    onClick={submitManage}
                    className={`flex-1 px-3 py-2 rounded-lg text-sm font-medium text-white disabled:opacity-50 ${
                      manageMode === "cancel" ? "bg-red-600 hover:bg-red-700" : "bg-stone-900 hover:bg-stone-700"
                    }`}
                  >
                    {busy ? "Sending…" : manageMode === "cancel" ? "Cancel booking" : "Send request"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {toast && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 bg-stone-900 text-white text-sm px-4 py-2 rounded-lg z-50 shadow-lg">
          {toast}
        </div>
      )}
    </>
  );
}
