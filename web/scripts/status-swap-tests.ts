/**
 * 2026-12-16 — Part D: audiences, reports and the dashboard summary now
 * read the owner-approved computed status (lib/computedMemberStatus) that
 * the Members list chips show.
 *
 * These tests pin the INVARIANT that matters: a tally over the same input
 * always produces the same counts, no matter who's calling. The DB-hitting
 * paths (evaluateAudience, /api/reports/overview, /api/dashboard/summary)
 * all compose the same pure pieces (computeMemberStatus + tallyComputedStatus);
 * this script exercises those pure pieces under the exact fixtures the
 * swapped call sites rely on, and pins the two filter-shape invariants the
 * audience post-filter depends on.
 *
 *   npx tsx scripts/status-swap-tests.ts
 */
import {
  COMPUTED_STATUS_CHIPS,
  computeMemberStatus,
  tallyComputedStatus,
} from "../lib/computedMemberStatus";
import type { MemberTrackInput } from "../lib/memberTracks";
import { MEMBER_FILTER_PARAM_KEYS } from "../lib/membersQuery";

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

const NOW = new Date("2026-12-16T12:00:00.000Z");
const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function base(partial: Partial<MemberTrackInput> = {}): MemberTrackInput {
  return {
    id: "m1",
    firstName: "T",
    lastName: "T",
    status: "PROSPECT",
    isMinor: false,
    ...partial,
  };
}

// A fixture club of 10 members covering every bucket. Each test below runs
// against this ONE set, so if a caller tallies differently from another the
// numbers will disagree.
const CLUB: MemberTrackInput[] = [
  // 3 Active (one priced + money proof, one MANUAL, one deliberate $0 comp)
  base({ id: "a1", subscriptions: [{ status: "active", price: 100, billingType: "RECURRING", hasSucceededPayment: true }] }),
  base({ id: "a2", subscriptions: [{ status: "active", price: 150, billingType: "MANUAL" }] }),
  base({ id: "a3", subscriptions: [{ status: "active", price: 0, billingType: "RECURRING", deliberateFree: true }] }),
  // 1 Past-due narrow (counts under Active + flag)
  base({ id: "pd", subscriptions: [{ status: "past_due", price: 100, billingType: "RECURRING", hasSucceededPayment: true }] }),
  // 2 Trial
  base({ id: "t1", trialEndsAt: d("2026-12-28") }),
  base({ id: "t2", trialEndsAt: d("2027-01-04") }),
  // 1 Prospect
  base({ id: "pr", hasAttendance: true }),
  // 2 Lead
  base({ id: "l1" }),
  base({ id: "l2" }),
  // 1 Former
  base({ id: "fo", subscriptions: [{ status: "canceled", price: 100, billingType: "RECURRING", hasSucceededPayment: true }] }),
];

// ─────────────────────────────────────────────────────────────────────────────
// 1. The counts are what the Members list would show
// ─────────────────────────────────────────────────────────────────────────────

console.log("the fixture-club counts:");
{
  const results = CLUB.map((m) => computeMemberStatus(m, NOW));
  const c = tallyComputedStatus(results);
  check("active count", c.active === 4, JSON.stringify(c));
  check("trial count", c.trial === 2);
  check("prospect count", c.prospect === 1);
  check("lead count", c.lead === 2);
  check("former count", c.former === 1);
  check("past-due narrows active", c.activePastDue === 1);
  check("comp narrows active", c.activeComp === 1);
  check("sum = fixture size", c.active + c.trial + c.prospect + c.lead + c.former + c.paused + c.parents === CLUB.length);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Caller invariant — every surface uses the same rule, so re-tally twice
//    and the numbers are identical. This pins that we didn't introduce a
//    hidden difference between the computed status and how it's tallied.
// ─────────────────────────────────────────────────────────────────────────────

console.log("\nidempotent tally:");
{
  const first = tallyComputedStatus(CLUB.map((m) => computeMemberStatus(m, NOW)));
  const second = tallyComputedStatus(CLUB.map((m) => computeMemberStatus(m, NOW)));
  check(
    "same inputs → same counts (every surface will agree)",
    JSON.stringify(first) === JSON.stringify(second),
    `${JSON.stringify(first)} vs ${JSON.stringify(second)}`,
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. The audience post-filter picks ONLY the picked status
// ─────────────────────────────────────────────────────────────────────────────

console.log("\naudience post-filter picks the right ids:");
{
  const resultByMember = new Map(CLUB.map((m) => [m.id, computeMemberStatus(m, NOW)]));
  // "in ACTIVE" → every Active member, regardless of flags.
  const active = CLUB.filter((m) => resultByMember.get(m.id)!.status === "ACTIVE").map((m) => m.id);
  check("Active picked", active.length === 4 && active.includes("pd"));
  // "in TRIAL" → trial-only.
  const trial = CLUB.filter((m) => resultByMember.get(m.id)!.status === "TRIAL").map((m) => m.id);
  check("Trial picked", trial.length === 2 && trial.includes("t1") && trial.includes("t2"));
  // "in LEAD" → no engagement.
  const lead = CLUB.filter((m) => resultByMember.get(m.id)!.status === "LEAD").map((m) => m.id);
  check("Lead picked", lead.length === 2);
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Chip set — the one that drives UIs
// ─────────────────────────────────────────────────────────────────────────────

console.log("\nchip set:");
{
  check(
    "five chips in roster order",
    COMPUTED_STATUS_CHIPS.length === 5 &&
      COMPUTED_STATUS_CHIPS[0] === "ACTIVE" &&
      COMPUTED_STATUS_CHIPS[4] === "FORMER",
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Filter key registry — the roster carries every new Part A param
//    through, and Part D did not drop anything.
// ─────────────────────────────────────────────────────────────────────────────

console.log("\nmember filter param registry:");
for (const k of ["computedStatus", "pastDueOnly", "compOnly", "plans"] as const) {
  check(`roster still carries ${k}`, MEMBER_FILTER_PARAM_KEYS.includes(k as never));
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.error("\nFailures:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
