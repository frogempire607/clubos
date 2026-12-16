// 2026-12-15 — the computed member status (Julian, Part A of this batch).
//
// ── Why it exists ────────────────────────────────────────────────────────────
// Member.status is a stored label that lags. On 2026-09-13 three PROSPECT rows
// held active paid subscriptions, so their families were being billed while the
// roster called them Prospects. The membership track in lib/memberTracks.ts
// fixes that for the UI, but it has three problems for the owner's own
// language:
//
//   1. It collapses "paying" and "in a free trial right now" into one ACTIVE
//      pill. The owner reads a trial as its own state because the next action
//      is "sell them a membership", not "renew theirs".
//   2. It treats past_due as if money were current. For the owner, past_due is
//      a flag ON an active member — the subscription is live, their card just
//      stopped working — not a separate status chip.
//   3. It has no "deliberate $0 comp" signal; the roster can't say "Active
//      (comp)" without reading each subscription.
//
// This file is the owner-language answer. It is PURE — no Prisma, no I/O,
// fully unit-tested — and it coexists with lib/memberTracks.ts. The existing
// track labels are still used by the app's internal plumbing (the "Pending ·
// not charged" imported-member state, the setup track, etc.); this one is what
// the roster chips, the counts, the audiences and the dashboard READ.
//
// ── The rules (owner-approved 2026-12-15) ────────────────────────────────────
//   ACTIVE   = holds a current membership of any price, INCLUDING $0 comps.
//              Past-due is still Active (with a flag).
//              Comps are still Active (with a flag).
//   TRIAL    = in a free trial RIGHT NOW with no membership. Not Active.
//   PROSPECT = attended (trial, drop-in or class) but never had a membership.
//   LEAD     = never attended and never had a membership.
//   FORMER   = had a membership that has ended.
//   PAUSED   = owner-set (sticky). Preserved from Member.status.
//   null     = parent/guardian without their own membership — they are found
//              with the Parents filter, not as a status.
//
// ── Flags ────────────────────────────────────────────────────────────────────
// Past due and Comp ($0) are not statuses: they are flags that narrow ACTIVE.
// A member can be Active + Past due, or Active + Comp. The chip UI uses them
// as secondary filters.

import {
  countsAsMembership,
  toDate,
  type DateLike,
  type MemberTrackInput,
} from "@/lib/memberTracks";

/** Subscription status strings that keep a membership "live" for computed status. */
export const COMPUTED_ACTIVE_SUB_STATUSES = ["active", "past_due"] as const;

/**
 * Subscription statuses that unambiguously mean "they had one and it ended".
 *
 * An "active" status is deliberately NOT here: a row that is active now AND
 * fails the money-proof rule (e.g. a $0 "Continued membership" placeholder
 * from the 2026-07-13 CLAUDE.md incident) is not a real membership this club
 * ever billed. Counting it as past history would mint fake Former members
 * out of placeholder data. A real active membership is captured by the
 * ACTIVE branch above — we only consult `everHeldOwnMembership` when there
 * is NO current membership.
 */
export const COMPUTED_EVER_HELD_STATUSES = [
  "past_due",
  "canceled",
  "expired",
  "paused",
] as const;

export const COMPUTED_STATUS = {
  ACTIVE: "ACTIVE",
  TRIAL: "TRIAL",
  PROSPECT: "PROSPECT",
  LEAD: "LEAD",
  FORMER: "FORMER",
  PAUSED: "PAUSED",
} as const;

export type ComputedStatus = (typeof COMPUTED_STATUS)[keyof typeof COMPUTED_STATUS];

export type ComputedStatusResult = {
  /**
   * Null means "parent/guardian without their own membership — do not show a
   * status chip; they are found via the Parents filter." Every other person
   * has one of the six status values.
   */
  status: ComputedStatus | null;
  /** The active membership is behind on its last charge (Stripe past_due). */
  pastDue: boolean;
  /** The active membership is a deliberate $0 comp (owner-granted). */
  comp: boolean;
};

export const COMPUTED_STATUS_LABELS: Record<ComputedStatus, string> = {
  ACTIVE: "Active",
  TRIAL: "Trial",
  PROSPECT: "Prospect",
  LEAD: "Lead",
  FORMER: "Former",
  PAUSED: "Paused",
};

/** The filter chip row on the roster, in the owner's preferred order. */
export const COMPUTED_STATUS_CHIPS: ComputedStatus[] = [
  "ACTIVE",
  "TRIAL",
  "PROSPECT",
  "LEAD",
  "FORMER",
];

// ─────────────────────────────────────────────────────────────────────────────
// Helpers — small enough to inline, named so tests and grep can find them
// ─────────────────────────────────────────────────────────────────────────────

function isFuture(v: DateLike, now: Date): boolean {
  const d = toDate(v);
  return d !== null && d.getTime() > now.getTime();
}

function isPast(v: DateLike, now: Date): boolean {
  const d = toDate(v);
  return d !== null && d.getTime() <= now.getTime();
}

/**
 * A "current membership" for the owner: a subscription that is active or
 * past_due AND passes the lib/memberTracks.countsAsMembership money-proof
 * rule. MANUAL/offline rows and deliberate $0 comps count; a Stripe trial
 * that has never been paid does not (that's what TRIAL is for).
 *
 * past_due is included deliberately: the subscription has been paid in a
 * prior period (countsAsMembership requires a SUCCEEDED payment for priced
 * rows), the card merely stopped working for the LATEST charge. For the
 * owner, that person is still a member — they just need to be reminded.
 */
export function currentMembershipSubs(
  subs: ReadonlyArray<Parameters<typeof countsAsMembership>[0] & { status: string }>,
): typeof subs {
  return subs.filter(
    (s) =>
      (COMPUTED_ACTIVE_SUB_STATUSES as readonly string[]).includes(s.status) &&
      countsAsMembership(s),
  );
}

/**
 * Have they ever held a real membership (past or present)?
 *
 * "Pending" subscription rows don't count — they were created before Stripe
 * Checkout and may have been abandoned (stalledCheckout queue). A legacy
 * membership from an import counts (we believe the old system; that's what
 * the import was for), but only until the owner has approved the plan here —
 * before migrationCompletedAt, an imported row is still a claim, not a
 * membership this club has ever billed.
 */
export function everHeldOwnMembership(m: MemberTrackInput): boolean {
  const subs = m.subscriptions ?? [];
  if (
    subs.some((s) =>
      (COMPUTED_EVER_HELD_STATUSES as readonly string[]).includes(s.status),
    )
  ) {
    return true;
  }
  // An imported legacy membership that has already been approved into this
  // club's billing is real history.
  if (
    (m.legacyMembershipName || m.legacyMembershipPrice != null) &&
    toDate(m.migrationCompletedAt)
  ) {
    return true;
  }
  return false;
}

/**
 * Has this person been in the room? Attendance (any kind) or a trial window
 * that has elapsed. An in-progress trial is accounted for separately as
 * TRIAL — being in a trial right now is the owner's cue to sell.
 */
export function hasAttended(m: MemberTrackInput, now: Date = new Date()): boolean {
  if (m.hasAttendance) return true;
  // A past (or current) trial window is proof they trialled.
  if (toDate(m.trialEndsAt)) {
    // A future-only trial that was JUST set and has never elapsed counts as
    // being in a trial right now (TRIAL state), not as prior attendance.
    // trialEndsAt alone doesn't tell us when the trial started, so for the
    // "has ever trialled" question we accept any set value.
    return true;
  }
  return false;
}

/**
 * True when this person is a guardian/parent of at least one other member and
 * has no OWN member engagement — no subscriptions (past or present) and no
 * attendance of their own. These people show up under the Parents filter;
 * they do not get a status chip.
 *
 * A parent WITH their own subscription history (even ended) gets a normal
 * computed status; the fact that they also parent doesn't erase their own
 * member lifecycle.
 */
export function isParentOnly(m: MemberTrackInput): boolean {
  if ((m.guardianOfCount ?? 0) <= 0) return false;
  const subs = m.subscriptions ?? [];
  if (subs.length > 0) return false;
  if (m.hasAttendance) return false;
  if (toDate(m.trialEndsAt)) return false;
  if (m.legacyMembershipName || m.legacyMembershipPrice != null) return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// The resolver
// ─────────────────────────────────────────────────────────────────────────────

export function computeMemberStatus(
  m: MemberTrackInput,
  now: Date = new Date(),
): ComputedStatusResult {
  // Owner-sticky. A paused member stays paused regardless of what's in Stripe.
  if (m.status === "PAUSED") {
    return { status: "PAUSED", pastDue: false, comp: false };
  }

  // Parent-only: no own member engagement, exists in the roster as a guardian.
  // They are findable under the Parents filter; the status chip is null.
  if (isParentOnly(m)) {
    return { status: null, pastDue: false, comp: false };
  }

  const subs = m.subscriptions ?? [];
  const current = currentMembershipSubs(subs);

  if (current.length > 0) {
    // Active (any price, including $0 comps). Flags narrow the chip.
    const pastDue = current.some((s) => s.status === "past_due");
    const comp = current.some(
      (s) => Number(s.price ?? 0) === 0 && s.deliberateFree === true,
    );
    return { status: "ACTIVE", pastDue, comp };
  }

  // No current membership. Are they in a trial right now?
  //
  // A trial is "right now" if trialEndsAt is in the future — the window is
  // open. Note that Member.status may still be PROSPECT in that case: this
  // resolver reads subscription facts, not the stored label.
  if (isFuture(m.trialEndsAt, now)) {
    return { status: "TRIAL", pastDue: false, comp: false };
  }

  // No current membership, not in a trial right now. Did they ever hold one?
  if (everHeldOwnMembership(m)) {
    return { status: "FORMER", pastDue: false, comp: false };
  }

  // Never held one. Did they ever ATTEND — a trial that ended, a drop-in, a
  // class visit? That's a Prospect. Otherwise a Lead.
  //
  // An expired trial counts as attendance for this purpose, which matches
  // Julian's definition: "attended a practice or done a free trial but never
  // became a member."
  if (m.hasAttendance || isPast(m.trialEndsAt, now)) {
    return { status: "PROSPECT", pastDue: false, comp: false };
  }

  return { status: "LEAD", pastDue: false, comp: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// Group counts for the roster chips + reports.
// ─────────────────────────────────────────────────────────────────────────────

export type ComputedStatusCounts = {
  active: number;
  trial: number;
  prospect: number;
  lead: number;
  former: number;
  paused: number;
  parents: number;
  // Narrows under Active: both are flags, not statuses.
  activePastDue: number;
  activeComp: number;
};

export function emptyStatusCounts(): ComputedStatusCounts {
  return {
    active: 0,
    trial: 0,
    prospect: 0,
    lead: 0,
    former: 0,
    paused: 0,
    parents: 0,
    activePastDue: 0,
    activeComp: 0,
  };
}

export function tallyComputedStatus(
  results: ReadonlyArray<ComputedStatusResult>,
): ComputedStatusCounts {
  const c = emptyStatusCounts();
  for (const r of results) {
    switch (r.status) {
      case "ACTIVE":
        c.active++;
        if (r.pastDue) c.activePastDue++;
        if (r.comp) c.activeComp++;
        break;
      case "TRIAL":
        c.trial++;
        break;
      case "PROSPECT":
        c.prospect++;
        break;
      case "LEAD":
        c.lead++;
        break;
      case "FORMER":
        c.former++;
        break;
      case "PAUSED":
        c.paused++;
        break;
      case null:
        c.parents++;
        break;
    }
  }
  return c;
}
