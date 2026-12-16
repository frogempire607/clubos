/**
 * 2026-12-15 — the computed member status (Part A of Julian's members batch).
 *
 * Every rule Julian wrote in the owner-approved spec has a test here. The spec:
 *
 *   ACTIVE   = holds a current membership of any price, including $0 comps.
 *              Past-due is still Active (with a Past due flag).
 *   TRIAL    = in a free trial right now with no membership. Not Active.
 *   PROSPECT = attended but never had a membership.
 *   LEAD     = never attended and never had a membership.
 *   FORMER   = had a membership that has ended.
 *   PAUSED   = owner-set, sticky.
 *   null     = parent/guardian without their own membership.
 *
 *   npx tsx scripts/computed-member-status-tests.ts
 */
import {
  computeMemberStatus,
  tallyComputedStatus,
} from "../lib/computedMemberStatus";
import type { MemberTrackInput } from "../lib/memberTracks";

let pass = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    pass++;
    console.log(`  ✓ ${label}`);
    return;
  }
  failures.push(detail ? `${label} — ${detail}` : label);
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}

const NOW = new Date("2026-12-15T12:00:00.000Z");
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function base(partial: Partial<MemberTrackInput> = {}): MemberTrackInput {
  return {
    id: "m1",
    firstName: "Test",
    lastName: "Member",
    status: "PROSPECT",
    isMinor: false,
    ...partial,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// ACTIVE — the money is in and the owner can see it that way
// ─────────────────────────────────────────────────────────────────────────────

{
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "active", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check(
    "a paid Stripe membership reads Active with no flags",
    r.status === "ACTIVE" && !r.pastDue && !r.comp,
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      subscriptions: [{ status: "active", price: 100, billingType: "MANUAL" }],
    }),
    NOW,
  );
  check(
    "a MANUAL cash membership is Active — manual rows are exempt from the money-proof rule",
    r.status === "ACTIVE" && !r.pastDue && !r.comp,
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "active", price: 0, billingType: "RECURRING", deliberateFree: true },
      ],
    }),
    NOW,
  );
  check(
    "a $0 comp (deliberate) is Active with the Comp flag on",
    r.status === "ACTIVE" && r.comp && !r.pastDue,
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "past_due", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check(
    "a past-due Stripe membership is Active with the Past due flag on",
    r.status === "ACTIVE" && r.pastDue && !r.comp,
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "active", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
        { status: "past_due", price: 50, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check(
    "two live memberships: one past-due flips the flag, status stays Active",
    r.status === "ACTIVE" && r.pastDue,
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "active", price: 0, billingType: "RECURRING", deliberateFree: false },
      ],
    }),
    NOW,
  );
  check(
    "an active $0 row that is NOT deliberately free is not a current membership (Lead)",
    r.status === "LEAD",
    JSON.stringify(r),
  );
}

{
  // A trial subscription in Stripe creates an active row at full price while
  // charging nothing — this is the Levi Schanzenbach case from countsAsMembership.
  // Without a SUCCEEDED payment, the owner should not see Active.
  const r = computeMemberStatus(
    base({
      subscriptions: [
        {
          status: "active",
          price: 175,
          billingType: "RECURRING",
          hasSucceededPayment: false,
        },
      ],
      trialEndsAt: d("2026-12-25"),
    }),
    NOW,
  );
  check(
    "a Stripe trial (active row, no payment yet) reads Trial, not Active",
    r.status === "TRIAL",
    JSON.stringify(r),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TRIAL — in a trial right now with no membership
// ─────────────────────────────────────────────────────────────────────────────

{
  const r = computeMemberStatus(
    base({ trialEndsAt: d("2026-12-20") }),
    NOW,
  );
  check(
    "trial window open, no subscription: Trial",
    r.status === "TRIAL" && !r.pastDue && !r.comp,
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({ trialEndsAt: d("2026-11-01") }),
    NOW,
  );
  check(
    "trial window closed, no subscription, no attendance: Prospect (they trialled)",
    r.status === "PROSPECT",
    JSON.stringify(r),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PROSPECT — attended but never had a membership
// ─────────────────────────────────────────────────────────────────────────────

{
  const r = computeMemberStatus(base({ hasAttendance: true }), NOW);
  check("attended, never had a membership: Prospect", r.status === "PROSPECT", JSON.stringify(r));
}

{
  const r = computeMemberStatus(
    base({
      hasAttendance: false,
      trialEndsAt: d("2026-11-01"),
    }),
    NOW,
  );
  check(
    "no attendance record but a past trial window counts as attended: Prospect",
    r.status === "PROSPECT",
    JSON.stringify(r),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// LEAD — never attended, never had a membership
// ─────────────────────────────────────────────────────────────────────────────

{
  const r = computeMemberStatus(base({}), NOW);
  check("empty record: Lead", r.status === "LEAD", JSON.stringify(r));
}

{
  const r = computeMemberStatus(
    base({
      subscriptions: [{ status: "pending", price: 150 }],
    }),
    NOW,
  );
  check(
    "an abandoned pending sub (never charged) is NOT a membership: Lead if never attended",
    r.status === "LEAD",
    JSON.stringify(r),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// FORMER — had a membership that ended
// ─────────────────────────────────────────────────────────────────────────────

{
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "canceled", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check("a canceled subscription history: Former", r.status === "FORMER", JSON.stringify(r));
}

{
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "expired", price: 150, billingType: "MANUAL" },
      ],
    }),
    NOW,
  );
  check("an expired MANUAL subscription: Former", r.status === "FORMER", JSON.stringify(r));
}

{
  const r = computeMemberStatus(
    base({
      legacyMembershipName: "Old Plan",
      legacyMembershipPrice: 100,
      migrationCompletedAt: d("2026-07-01"),
    }),
    NOW,
  );
  check(
    "a migration-completed legacy membership with no live sub: Former",
    r.status === "FORMER",
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      legacyMembershipName: "Old Plan",
      legacyMembershipPrice: 100,
      // Migration NOT yet completed — legacy is still a claim, not history.
    }),
    NOW,
  );
  check(
    "a legacy row with no migrationCompletedAt: Lead (we don't count unbilled claims as history)",
    r.status === "LEAD",
    JSON.stringify(r),
  );
}

{
  // The Chase Robertson case from CLAUDE.md: a member who ended a membership,
  // then bought a new one. The computed status reads from subscriptions, so
  // the new active subscription wins.
  const r = computeMemberStatus(
    base({
      subscriptions: [
        { status: "canceled", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
        { status: "active", price: 200, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check(
    "ended membership + new active membership: Active (subscriptions are the fact)",
    r.status === "ACTIVE",
    JSON.stringify(r),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// PAUSED — owner-set, sticky
// ─────────────────────────────────────────────────────────────────────────────

{
  const r = computeMemberStatus(base({ status: "PAUSED" }), NOW);
  check("Member.status PAUSED: Paused, no flags", r.status === "PAUSED" && !r.pastDue && !r.comp);
}

{
  const r = computeMemberStatus(
    base({
      status: "PAUSED",
      subscriptions: [
        { status: "active", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check(
    "PAUSED wins over an active subscription (owner-controlled, sticky)",
    r.status === "PAUSED",
    JSON.stringify(r),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// null — parent/guardian without their own membership
// ─────────────────────────────────────────────────────────────────────────────

{
  const r = computeMemberStatus(
    base({
      guardianOfCount: 2,
      // No subs, no attendance — pure parent record.
    }),
    NOW,
  );
  check(
    "a parent of 2 with no own engagement: null (found via Parents filter, no chip)",
    r.status === null,
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      guardianOfCount: 1,
      subscriptions: [
        { status: "canceled", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check(
    "a parent who was once a member themselves: Former (their own lifecycle wins)",
    r.status === "FORMER",
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      guardianOfCount: 1,
      hasAttendance: true,
    }),
    NOW,
  );
  check(
    "a parent who has their own attendance: Prospect (trialed with the kids)",
    r.status === "PROSPECT",
    JSON.stringify(r),
  );
}

{
  const r = computeMemberStatus(
    base({
      guardianOfCount: 1,
      subscriptions: [
        { status: "active", price: 150, billingType: "RECURRING", hasSucceededPayment: true },
      ],
    }),
    NOW,
  );
  check(
    "a parent who is currently a member: Active (their own lifecycle wins)",
    r.status === "ACTIVE",
    JSON.stringify(r),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// tallyComputedStatus — the count shape the roster chips and the report use
// ─────────────────────────────────────────────────────────────────────────────

{
  const results = [
    { status: "ACTIVE", pastDue: false, comp: false },
    { status: "ACTIVE", pastDue: true, comp: false },
    { status: "ACTIVE", pastDue: false, comp: true },
    { status: "TRIAL", pastDue: false, comp: false },
    { status: "PROSPECT", pastDue: false, comp: false },
    { status: "LEAD", pastDue: false, comp: false },
    { status: "FORMER", pastDue: false, comp: false },
    { status: "PAUSED", pastDue: false, comp: false },
    { status: null, pastDue: false, comp: false },
  ] as const;
  const c = tallyComputedStatus(results);
  check(
    "tallyComputedStatus — one of each + two flag narrows",
    c.active === 3 &&
      c.activePastDue === 1 &&
      c.activeComp === 1 &&
      c.trial === 1 &&
      c.prospect === 1 &&
      c.lead === 1 &&
      c.former === 1 &&
      c.paused === 1 &&
      c.parents === 1,
    JSON.stringify(c),
  );
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.error("\nFailures:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
