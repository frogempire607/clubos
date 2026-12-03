// "Who gets this" — the recipient pick behind the New email page.
//
// A pick is a small JSON description of a group ("everyone registered for
// the spring tournament who hasn't paid"), not a list of people. It is
// stored on the draft (Announcement.audienceFilters.pick) and resolved
// again at send time, so a family that registers after the draft was
// written still gets the email, and a family that cancels does not.
//
// This file is PURE — no prisma, no IO — so every rule that decides who
// receives an email is testable without a database
// (scripts/email-recipient-pick-tests.ts). lib/emailRecipientPickServer.ts
// fetches the rows and calls in here.
//
// Rules that hold for every pick:
//   • unsubscribe always applies (MARKETING / ALL opt-outs);
//   • one email per address unless the sender chose a per-member mode;
//   • cancelled / declined event registrations are never included —
//     the event rows arrive already marked `removed` and are dropped here;
//   • a guest with no member profile is reached at the address they
//     registered with;
//   • every skipped person is reported with a reason the sender can read.

import type { RecipientResolution } from "@/lib/emailRecipients";

export const EVENT_STATUSES = ["all", "paid", "unpaid"] as const;
export type EventStatusPick = (typeof EVENT_STATUSES)[number];

export const CLASS_BASES = ["regulars", "recent"] as const;
export type ClassBasis = (typeof CLASS_BASES)[number];

export const PLAN_STANDINGS = ["active", "ending_soon", "past_due"] as const;
export type PlanStanding = (typeof PLAN_STANDINGS)[number];

export const EVERYONE_GROUPS = ["members", "parents", "staff"] as const;
export type EveryoneGroup = (typeof EVERYONE_GROUPS)[number];

export type RecipientPick =
  | { kind: "event"; eventId: string; status: EventStatusPick }
  | { kind: "class"; classId: string; basis: ClassBasis; days: number }
  | { kind: "membership"; membershipIds: string[]; standings: PlanStanding[] }
  | { kind: "audience"; audienceId: string }
  | { kind: "everyone"; group: EveryoneGroup }
  | { kind: "people"; memberIds: string[] };

export type PickKind = RecipientPick["kind"];

/** How far back "regular attendees" looks. */
export const REGULARS_WINDOW_DAYS = 60;
/** "Ending soon" = the membership's end date falls within this many days. */
export const ENDING_SOON_DAYS = 30;
export const MAX_PEOPLE = 5000;

const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;

/**
 * Validate a pick off the wire or out of storage. Returns null for anything
 * malformed — callers treat null as "nobody", never as "everyone".
 */
export function parseRecipientPick(raw: unknown): RecipientPick | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  switch (r.kind) {
    case "event": {
      if (!isId(r.eventId)) return null;
      // Absent → everyone registered. A status that is present but unknown
      // is refused rather than widened to "all".
      if (r.status === undefined || r.status === null) return { kind: "event", eventId: r.eventId, status: "all" };
      if (!(EVENT_STATUSES as readonly string[]).includes(r.status as string)) return null;
      return { kind: "event", eventId: r.eventId, status: r.status as EventStatusPick };
    }
    case "class": {
      if (!isId(r.classId)) return null;
      const basis = (CLASS_BASES as readonly string[]).includes(r.basis as string) ? (r.basis as ClassBasis) : "regulars";
      const d = Math.round(Number(r.days));
      const days = Number.isFinite(d) && d >= 1 && d <= 365 ? d : 30;
      return { kind: "class", classId: r.classId, basis, days };
    }
    case "membership": {
      const ids = Array.isArray(r.membershipIds) ? Array.from(new Set(r.membershipIds.filter(isId))) : [];
      if (ids.length === 0) return null;
      // No standings given → active. Given but none valid → refused (an
      // explicit choice is never swapped for a different one).
      if (r.standings === undefined || r.standings === null) return { kind: "membership", membershipIds: ids.sort(), standings: ["active"] };
      if (!Array.isArray(r.standings)) return null;
      const st = Array.from(new Set(r.standings.filter((s): s is PlanStanding => (PLAN_STANDINGS as readonly string[]).includes(s as string))));
      return st.length ? { kind: "membership", membershipIds: ids.sort(), standings: st } : null;
    }
    case "audience":
      return isId(r.audienceId) ? { kind: "audience", audienceId: r.audienceId } : null;
    case "everyone":
      return (EVERYONE_GROUPS as readonly string[]).includes(r.group as string)
        ? { kind: "everyone", group: r.group as EveryoneGroup }
        : null;
    case "people": {
      const ids = Array.isArray(r.memberIds) ? Array.from(new Set(r.memberIds.filter(isId))) : [];
      // Too many is refused, not trimmed — a trimmed list would send to
      // fewer people than the page said it would.
      if (ids.length === 0 || ids.length > MAX_PEOPLE) return null;
      return { kind: "people", memberIds: ids.sort() };
    }
    default:
      return null;
  }
}

// ── Stored shape ────────────────────────────────────────────────────────
//
// The pick lives inside Announcement.audienceFilters (JSON) next to the
// AudienceFilter fields every older reader understands. `rules: []` and an
// empty `alwaysIncludeMemberIds` mean an older reader that does not know
// about `pick` resolves to NOBODY — fail closed, never the whole club.

export interface StoredPickAudience {
  match: "ALL";
  rules: never[];
  alwaysIncludeMemberIds: string[];
  pick: RecipientPick;
  /** What the sender saw on screen when they saved — display only. */
  pickLabel?: string;
  pickCount?: number;
}

export function storedPickAudience(pick: RecipientPick, display?: { label?: string; count?: number }): StoredPickAudience {
  return {
    match: "ALL",
    rules: [],
    alwaysIncludeMemberIds: [],
    pick,
    ...(display?.label ? { pickLabel: display.label } : {}),
    ...(typeof display?.count === "number" ? { pickCount: display.count } : {}),
  };
}

/** The pick inside a stored audience filter, or null when it holds none. */
export function readStoredPick(raw: unknown): RecipientPick | null {
  if (!raw || typeof raw !== "object") return null;
  return parseRecipientPick((raw as Record<string, unknown>).pick);
}

export function readStoredPickDisplay(raw: unknown): { label: string | null; count: number | null } {
  if (!raw || typeof raw !== "object") return { label: null, count: null };
  const r = raw as Record<string, unknown>;
  return {
    label: typeof r.pickLabel === "string" ? r.pickLabel : null,
    count: typeof r.pickCount === "number" ? r.pickCount : null,
  };
}

// ── Labels ──────────────────────────────────────────────────────────────

export const EVENT_STATUS_LABEL: Record<EventStatusPick, string> = {
  all: "Everyone registered",
  paid: "Paid only",
  unpaid: "Not paid yet",
};
export const CLASS_BASIS_LABEL: Record<ClassBasis, string> = {
  regulars: "Enrolled and regular attendees",
  recent: "Came in recently",
};
export const PLAN_STANDING_LABEL: Record<PlanStanding, string> = {
  active: "Active",
  ending_soon: "Ending soon",
  past_due: "Past due",
};
export const EVERYONE_LABEL: Record<EveryoneGroup, string> = {
  members: "All active members",
  parents: "All parents and guardians",
  staff: "All staff",
};

/** One line describing the pick. `names` supplies event/class/plan/audience names. */
export function describePick(pick: RecipientPick, names: { event?: string; class?: string; plans?: string[]; audience?: string } = {}): string {
  switch (pick.kind) {
    case "event":
      return `${names.event ?? "Event"} · ${EVENT_STATUS_LABEL[pick.status]}`;
    case "class":
      return pick.basis === "recent"
        ? `${names.class ?? "Class"} · Came in the last ${pick.days} day${pick.days === 1 ? "" : "s"}`
        : `${names.class ?? "Class"} · ${CLASS_BASIS_LABEL.regulars}`;
    case "membership": {
      const plans = names.plans?.length ? names.plans.join(", ") : `${pick.membershipIds.length} plan${pick.membershipIds.length === 1 ? "" : "s"}`;
      return `${plans} · ${pick.standings.map((s) => PLAN_STANDING_LABEL[s]).join(", ")}`;
    }
    case "audience":
      return `Audience · ${names.audience ?? "Saved audience"}`;
    case "everyone":
      return EVERYONE_LABEL[pick.group];
    case "people":
      return `${pick.memberIds.length} ${pick.memberIds.length === 1 ? "person" : "people"} picked`;
  }
}

// ── Expansion helpers (pure halves of the server queries) ──────────────

const DAY = 86_400_000;

/** Event attendee rows the pick keeps. Removed rows (cancelled, declined) never. */
export function eventRowsForStatus<T extends { removed: boolean; status: string }>(rows: T[], status: EventStatusPick): T[] {
  return rows.filter((r) => {
    if (r.removed) return false;
    const settled = r.status === "PAID" || r.status === "COVERED";
    if (status === "paid") return settled;
    if (status === "unpaid") return !settled;
    return true;
  });
}

const ATTENDED = new Set(["PRESENT", "LATE", "TRIAL", "DROP_IN"]);

/**
 * Members a class pick reaches, from that class's attendance/booking rows.
 *   regulars — booked on an upcoming session, or attended in the last
 *              REGULARS_WINDOW_DAYS (a booking IS an AttendanceRecord here).
 *   recent   — actually came in (not ABSENT) in the last `days` days.
 * Cancelled sessions count for neither.
 */
export function classPickMemberIds(
  records: Array<{ memberId: string; status: string; sessionDate: Date; sessionCanceled: boolean }>,
  basis: ClassBasis,
  days: number,
  now: Date,
): string[] {
  const out = new Set<string>();
  const nowMs = now.getTime();
  const windowStart = nowMs - (basis === "recent" ? days : REGULARS_WINDOW_DAYS) * DAY;
  for (const r of records) {
    if (r.sessionCanceled) continue;
    const t = r.sessionDate.getTime();
    if (basis === "regulars") {
      if (t >= nowMs && r.status !== "ABSENT") out.add(r.memberId);
      else if (t >= windowStart && t < nowMs && ATTENDED.has(r.status)) out.add(r.memberId);
    } else if (t >= windowStart && t <= nowMs && ATTENDED.has(r.status)) {
      out.add(r.memberId);
    }
  }
  return Array.from(out);
}

/**
 * Members a membership pick reaches, from subscription rows. Reads the
 * SUBSCRIPTION (status, endDate) — never Member.membershipId, which goes
 * stale when a membership ends or moves.
 */
export function membershipPickMemberIds(
  subs: Array<{ memberId: string; membershipId: string; status: string; endDate: Date | null }>,
  membershipIds: string[],
  standings: PlanStanding[],
  now: Date,
): string[] {
  const plans = new Set(membershipIds);
  const want = new Set(standings);
  const cutoff = now.getTime() + ENDING_SOON_DAYS * DAY;
  const out = new Set<string>();
  for (const s of subs) {
    if (!plans.has(s.membershipId)) continue;
    const st = s.status.toLowerCase();
    const live = st === "active" || st === "past_due" || st === "trialing";
    if (want.has("active") && (st === "active" || st === "trialing")) out.add(s.memberId);
    if (want.has("past_due") && st === "past_due") out.add(s.memberId);
    if (
      want.has("ending_soon") && live && s.endDate &&
      s.endDate.getTime() >= now.getTime() && s.endDate.getTime() <= cutoff
    ) out.add(s.memberId);
  }
  return Array.from(out);
}

// ── Final recipient list ────────────────────────────────────────────────

/** Someone reached directly at an address (an event guest, a staff member). */
export interface ExtraContact {
  email: string | null;
  name: string;
  memberId: string | null;
  userId: string | null;
  kind: "guest" | "staff" | "registrant";
}

export interface FinalRecipient {
  email: string;
  name: string;
  /** Member the row is FOR — drives personalization and history. */
  memberId: string | null;
  userId: string | null;
  kind: "member" | "guest" | "staff" | "registrant";
  dedupeKey: string;
}

export type FinalSkipReason = "UNSUBSCRIBED" | "NO_EMAIL" | "DUPLICATE" | "INVALID";

export interface FinalSkipped {
  name: string;
  email: string | null;
  reason: FinalSkipReason;
}

export interface FinalResolution {
  send: FinalRecipient[];
  skipped: FinalSkipped[];
  counts: { send: number; unsubscribed: number; noEmail: number; duplicate: number; invalid: number };
}

export const SKIP_REASON_LABEL: Record<FinalSkipReason, string> = {
  UNSUBSCRIBED: "Unsubscribed",
  NO_EMAIL: "No email on file",
  DUPLICATE: "Same address as someone else on the list",
  INVALID: "Email address looks wrong",
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Merge member rows (already resolved by lib/emailRecipients) with direct
 * contacts into the list that will actually send.
 *
 * `onePerAddress` folds every row to one per email address — the default
 * for this page. A per-member mode carried over from an older draft keeps
 * its own (address, member) keys, but a guest or staff row is still folded
 * against every address already on the list.
 */
export function finalizeRecipients(args: {
  members: RecipientResolution | null;
  extras: ExtraContact[];
  optOutSet: Set<string>;
  onePerAddress: boolean;
}): FinalResolution {
  const send: FinalRecipient[] = [];
  const skipped: FinalSkipped[] = [];
  const counts = { send: 0, unsubscribed: 0, noEmail: 0, duplicate: 0, invalid: 0 };
  const seenAddress = new Set<string>();
  const seenKey = new Set<string>();

  const skip = (name: string, email: string | null, reason: FinalSkipReason) => {
    skipped.push({ name, email, reason });
    if (reason === "UNSUBSCRIBED") counts.unsubscribed++;
    else if (reason === "NO_EMAIL") counts.noEmail++;
    else if (reason === "DUPLICATE") counts.duplicate++;
    else counts.invalid++;
  };

  if (args.members) {
    for (const s of args.members.skipped) {
      const name = `${s.memberFirstName} ${s.memberLastName}`.trim();
      const reason: FinalSkipReason =
        s.reason === "OPTED_OUT" ? "UNSUBSCRIBED"
        : s.reason === "NO_EMAIL" ? "NO_EMAIL"
        : s.reason === "INVALID_ADDRESS" ? "INVALID"
        : "DUPLICATE";
      skip(name, s.attemptedEmail, reason);
    }
    for (const r of args.members.send) {
      const name = r.recipientDisplayName ?? `${r.memberFirstName} ${r.memberLastName}`.trim();
      const key = args.onePerAddress ? r.recipientEmail : r.dedupeKey;
      if (seenKey.has(key)) {
        skip(`${r.memberFirstName} ${r.memberLastName}`.trim(), r.recipientEmail, "DUPLICATE");
        continue;
      }
      seenKey.add(key);
      seenAddress.add(r.recipientEmail);
      send.push({ email: r.recipientEmail, name, memberId: r.recipientMemberId, userId: r.recipientUserId, kind: "member", dedupeKey: key });
    }
  }

  for (const c of args.extras) {
    const email = (c.email ?? "").trim().toLowerCase();
    if (!email) { skip(c.name, null, "NO_EMAIL"); continue; }
    if (!EMAIL_RE.test(email)) { skip(c.name, email, "INVALID"); continue; }
    if (args.optOutSet.has(email)) { skip(c.name, email, "UNSUBSCRIBED"); continue; }
    if (seenAddress.has(email)) { skip(c.name, email, "DUPLICATE"); continue; }
    seenAddress.add(email);
    seenKey.add(email);
    send.push({ email, name: c.name, memberId: c.memberId, userId: c.userId, kind: c.kind, dedupeKey: email });
  }

  counts.send = send.length;
  return { send, skipped, counts };
}

/** Personalization values for a row with no member behind it (a guest, staff). */
export function contactPersonalization(name: string, clubName: string): Record<string, string> {
  const first = name.trim().split(/\s+/)[0] ?? "";
  return {
    member_first_name: first,
    athlete_first_name: first,
    guardian_first_name: first,
    club_name: clubName,
  };
}

// ── Coach-restricted senders ───────────────────────────────────────────

/**
 * A staff sender without messages.audience_all_club may only address
 * people tied to classes / events they coach (lib/coachAudience). The
 * club-wide groups are refused outright rather than silently trimmed to
 * "the part of everyone you coach", which would make the label lie.
 */
export function pickAllowedForRestrictedSender(pick: RecipientPick): { ok: true } | { ok: false; error: string } {
  if (pick.kind === "everyone") {
    return { ok: false, error: "Emailing the whole club needs the \"Send to any member\" permission. Ask an owner to turn it on in Settings → Staff." };
  }
  return { ok: true };
}

/** Trim a restricted sender's members and guests to their own coaching audience. */
export function restrictToCoachAudience(
  memberIds: string[],
  extras: ExtraContact[],
  allowed: Set<string> | null,
  coachesThisEvent: boolean,
): { memberIds: string[]; extras: ExtraContact[]; dropped: number } {
  if (allowed === null) return { memberIds, extras, dropped: 0 };
  const keptMembers = memberIds.filter((id) => allowed.has(id));
  const keptExtras = extras.filter((c) => (c.memberId ? allowed.has(c.memberId) : coachesThisEvent));
  return {
    memberIds: keptMembers,
    extras: keptExtras,
    dropped: memberIds.length - keptMembers.length + (extras.length - keptExtras.length),
  };
}

// ── Shortcuts into the page ────────────────────────────────────────────

/** sessionStorage key a Members-list selection is handed over under. */
export const SELECTION_STORAGE_PREFIX = "aox-email-pick:";

/** The New email URL for a shortcut. */
export function newEmailHref(pick:
  | { kind: "event"; eventId: string; status?: EventStatusPick }
  | { kind: "class"; classId: string }
  | { kind: "membership"; membershipId: string }
  | { kind: "audience"; audienceId: string }
  | { kind: "selection"; key: string },
): string {
  const base = "/dashboard/communication/email/new";
  switch (pick.kind) {
    case "event":
      return `${base}?event=${encodeURIComponent(pick.eventId)}${pick.status && pick.status !== "all" ? `&status=${pick.status}` : ""}`;
    case "class":
      return `${base}?class=${encodeURIComponent(pick.classId)}`;
    case "membership":
      return `${base}?plan=${encodeURIComponent(pick.membershipId)}`;
    case "audience":
      return `${base}?audience=${encodeURIComponent(pick.audienceId)}`;
    case "selection":
      return `${base}?selection=${encodeURIComponent(pick.key)}`;
  }
}

/**
 * The pick a shortcut URL asks for. `readSelection` returns the member ids
 * a Members-list selection stored under its key (sessionStorage in the
 * browser); a missing or empty selection yields null rather than an empty
 * "people" pick.
 */
export function pickFromSearchParams(
  params: { get(name: string): string | null },
  readSelection: (key: string) => string[] | null = () => null,
): RecipientPick | null {
  const event = params.get("event");
  if (event) {
    const status = params.get("status");
    return parseRecipientPick({ kind: "event", eventId: event, status: status ?? "all" });
  }
  const cls = params.get("class");
  if (cls) return parseRecipientPick({ kind: "class", classId: cls, basis: "regulars", days: 30 });
  const plan = params.get("plan");
  if (plan) return parseRecipientPick({ kind: "membership", membershipIds: [plan], standings: ["active"] });
  const audience = params.get("audience");
  if (audience) return parseRecipientPick({ kind: "audience", audienceId: audience });
  const sel = params.get("selection");
  if (sel) {
    const ids = readSelection(sel);
    return ids && ids.length ? parseRecipientPick({ kind: "people", memberIds: ids }) : null;
  }
  return null;
}

/**
 * The New email page reads its URL once, when it opens, so it is keyed on
 * the URL it was entered with. Given where it was (`at`, `gen`) and the URL
 * now, return where it is: a new `gen` means "open fresh". The one change
 * that keeps the open page is the ?draft=<id> it wrote itself after its
 * first autosave (`selfDraft`).
 */
export function newEmailEntry(
  prev: { at: string; gen: number },
  qs: string,
  draftParam: string | null,
  selfDraft: string | null,
): { at: string; gen: number } {
  if (qs === prev.at) return prev;
  const self = !!draftParam && draftParam === selfDraft;
  return { at: qs, gen: self ? prev.gen : prev.gen + 1 };
}
