// Server half of the recipient pick (lib/emailRecipientPick.ts holds the
// rules). Fetches exactly the rows a pick needs, hands them to the pure
// helpers, then runs the member rows through lib/emailRecipients — the
// same household / guardian routing every other bulk email uses — and the
// direct contacts (event guests, staff) through finalizeRecipients.
//
// Used by the live count on the New email page, "View list", the send
// route, and lib/announcementDispatch at send time. One function, so the
// number on the button is the number that sends.

import { prisma } from "@/lib/prisma";
import { evaluateAudience, parseAudienceFilter } from "@/lib/audienceFilters";
import { computeStatusForMembers } from "@/lib/computedStatusCounts";
import { resolveRecipients, type HouseholdMode } from "@/lib/emailRecipients";
import { computeCoachAudienceMemberIds } from "@/lib/coachAudience";
import { loadEventAttendees } from "@/lib/eventAttendeesServer";
import {
  classPickMemberIds,
  describePick,
  eventRowsForStatus,
  finalizeRecipients,
  membershipPickMemberIds,
  pickAllowedForRestrictedSender,
  readStoredPick,
  restrictToCoachAudience,
  type ExtraContact,
  type FinalResolution,
  type RecipientPick,
} from "@/lib/emailRecipientPick";

export interface SenderContext {
  role?: string;
  userId: string;
  clubId: string;
  permissions?: Record<string, unknown> | null;
}

export interface PickResolution extends FinalResolution {
  ok: true;
  label: string;
  /** People left out because the sender may only email their own athletes. */
  droppedByAudience: number;
  /** Member ids the pick reached before address routing (for saving as an audience). */
  memberIds: string[];
}

export type PickResult = PickResolution | { ok: false; status: number; error: string };

/** The sender as they are NOW — used at send time, when there is no session. */
export async function loadSenderContext(userId: string | null, clubId: string): Promise<SenderContext> {
  if (!userId) {
    // No recorded sender: fail closed — treat as a staff member with no
    // club-wide reach rather than as an owner.
    return { role: "STAFF", userId: "", clubId, permissions: {} };
  }
  const u = await prisma.user.findFirst({
    where: { id: userId, clubId, deletedAt: null },
    select: { role: true, staffProfile: { select: { permissions: true } } },
  });
  if (!u) return { role: "STAFF", userId, clubId, permissions: {} };
  return { role: u.role, userId, clubId, permissions: (u.staffProfile?.permissions ?? null) as Record<string, unknown> | null };
}

interface Expanded {
  memberIds: string[];
  extras: ExtraContact[];
  mode: HouseholdMode;
  onePerAddress: boolean;
  label: string;
  coachesThisEvent: boolean;
}

async function expandPick(clubId: string, pick: RecipientPick, mode: HouseholdMode, sender: SenderContext, depth = 0): Promise<Expanded | { error: string; status: number }> {
  const now = new Date();
  const onePerAddress = mode === "HOUSEHOLD";
  switch (pick.kind) {
    case "event": {
      const payload = await loadEventAttendees(clubId, pick.eventId);
      if (!payload) return { error: "That event no longer exists.", status: 404 };
      const rows = eventRowsForStatus(payload.ledger.rows, pick.status);
      const coaching = sender.role === "OWNER" || !sender.userId
        ? false
        : (await prisma.eventStaffAssignment.count({ where: { eventId: pick.eventId, userId: sender.userId } })) > 0;
      return {
        memberIds: [],
        extras: rows.map((r) => ({ email: r.email, name: r.name, memberId: r.memberId, userId: null, kind: r.memberId ? "registrant" : "guest" })),
        mode,
        onePerAddress: true,
        label: describePick(pick, { event: payload.event.name }),
        coachesThisEvent: coaching,
      };
    }
    case "class": {
      const cls = await prisma.recurringClass.findFirst({ where: { id: pick.classId, clubId }, select: { name: true } });
      if (!cls) return { error: "That class no longer exists.", status: 404 };
      const records = await prisma.attendanceRecord.findMany({
        where: { clubId, classSession: { classId: pick.classId }, member: { deletedAt: null } },
        select: { memberId: true, status: true, classSession: { select: { date: true, canceled: true } } },
      });
      const memberIds = classPickMemberIds(
        records.filter((r) => r.classSession).map((r) => ({
          memberId: r.memberId, status: r.status, sessionDate: r.classSession!.date, sessionCanceled: r.classSession!.canceled,
        })),
        pick.basis, pick.days, now,
      );
      return { memberIds, extras: [], mode, onePerAddress, label: describePick(pick, { class: cls.name }), coachesThisEvent: false };
    }
    case "membership": {
      const plans = await prisma.membership.findMany({ where: { id: { in: pick.membershipIds }, clubId }, select: { id: true, name: true } });
      const subs = await prisma.memberSubscription.findMany({
        where: { membershipId: { in: plans.map((p) => p.id) }, member: { clubId, deletedAt: null } },
        select: { memberId: true, membershipId: true, status: true, endDate: true },
      });
      return {
        memberIds: membershipPickMemberIds(subs, plans.map((p) => p.id), pick.standings, now),
        extras: [], mode, onePerAddress,
        label: describePick(pick, { plans: plans.map((p) => p.name) }),
        coachesThisEvent: false,
      };
    }
    case "audience": {
      const aud = await prisma.marketingAudience.findFirst({ where: { id: pick.audienceId, clubId, archivedAt: null } });
      if (!aud) return { error: "That audience no longer exists.", status: 404 };
      // An audience saved from this page stores the pick itself, so it stays
      // live (new registrants join it) — resolve it, one level deep only.
      const inner = readStoredPick(aud.filters);
      if (inner && depth === 0 && inner.kind !== "audience") {
        const res = await expandPick(clubId, inner, mode, sender, depth + 1);
        if ("error" in res) return res;
        return { ...res, label: describePick(pick, { audience: aud.name }) };
      }
      const memberIds = aud.isDynamic
        ? await evaluateAudience(clubId, parseAudienceFilter(aud.filters))
        : Array.isArray(aud.frozenMemberIds) ? (aud.frozenMemberIds as unknown[]).filter((v): v is string => typeof v === "string") : [];
      return { memberIds, extras: [], mode, onePerAddress, label: describePick(pick, { audience: aud.name }), coachesThisEvent: false };
    }
    case "everyone": {
      const label = describePick(pick);
      if (pick.group === "staff") {
        const users = await prisma.user.findMany({
          where: { clubId, deletedAt: null, role: { in: ["OWNER", "STAFF"] } },
          select: { id: true, email: true, firstName: true, lastName: true },
          orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
        });
        return {
          memberIds: [],
          extras: users.map((u) => ({ email: u.email, name: [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email, memberId: null, userId: u.id, kind: "staff" as const })),
          mode, onePerAddress: true, label, coachesThisEvent: false,
        };
      }
      // 2026-12-16 — "Active members" now means the roster's Active chip
      // (computed status). A cheap SQL narrower (active/past_due sub OR
      // PAUSED label) brings in the candidate set, then a post-filter by
      // computed status finishes. The old `status: "ACTIVE"` label-match
      // disagreed with the Members list on ~15% of Frog Empire rows.
      const candidates = await prisma.member.findMany({
        where: {
          clubId,
          deletedAt: null,
          isHistoricalOnly: false,
          ...(pick.group === "parents" ? { isMinor: true } : {}),
          OR: [
            { subscriptions: { some: { status: { in: ["active", "past_due"] } } } },
            { status: "PAUSED" },
          ],
        },
        select: { id: true },
      });
      const statusByMember = await computeStatusForMembers(
        clubId,
        candidates.map((c) => c.id),
      );
      const activeIds = candidates
        .filter((c) => statusByMember.get(c.id)?.status === "ACTIVE")
        .map((c) => c.id);
      return {
        memberIds: activeIds,
        extras: [],
        // Every guardian of every active minor, then one email per address.
        mode: pick.group === "parents" ? "ALL_GUARDIANS" : mode,
        onePerAddress: pick.group === "parents" ? true : onePerAddress,
        label, coachesThisEvent: false,
      };
    }
    case "people": {
      const rows = await prisma.member.findMany({
        where: { clubId, deletedAt: null, id: { in: pick.memberIds } },
        select: { id: true },
      });
      return { memberIds: rows.map((r) => r.id), extras: [], mode, onePerAddress, label: describePick(pick), coachesThisEvent: false };
    }
  }
}

/** Resolve a pick to the exact list that would send right now. */
export async function resolvePick(args: {
  clubId: string;
  pick: RecipientPick;
  mode?: HouseholdMode;
  sender: SenderContext;
}): Promise<PickResult> {
  const { clubId, pick, sender } = args;
  const mode = args.mode ?? "HOUSEHOLD";

  const allowedSet = await computeCoachAudienceMemberIds(sender);
  if (allowedSet !== null) {
    const gate = pickAllowedForRestrictedSender(pick);
    if (!gate.ok) return { ok: false, status: 403, error: gate.error };
  }

  const expanded = await expandPick(clubId, pick, mode, sender);
  if ("error" in expanded) return { ok: false, status: expanded.status, error: expanded.error };

  const restricted = restrictToCoachAudience(expanded.memberIds, expanded.extras, allowedSet, expanded.coachesThisEvent);

  const members = restricted.memberIds.length
    ? await resolveRecipients({ clubId, memberIds: restricted.memberIds, mode: expanded.mode, respectMarketingOptOut: true })
    : null;

  const optOuts = restricted.extras.length
    ? await prisma.emailOptOut.findMany({ where: { clubId, scope: { in: ["MARKETING", "ALL"] } }, select: { email: true } })
    : [];
  const final = finalizeRecipients({
    members,
    extras: restricted.extras,
    optOutSet: new Set(optOuts.map((o) => o.email.trim().toLowerCase())),
    onePerAddress: expanded.onePerAddress,
  });

  const memberIds = Array.from(new Set([
    ...restricted.memberIds,
    ...restricted.extras.map((c) => c.memberId).filter((v): v is string => !!v),
  ]));

  return { ok: true, ...final, label: expanded.label, droppedByAudience: restricted.dropped, memberIds };
}
