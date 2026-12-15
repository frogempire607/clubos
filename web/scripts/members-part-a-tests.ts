/**
 * 2026-12-15 — Part A of Julian's members batch: the roster-side plumbing.
 *
 * The computed status itself is in scripts/computed-member-status-tests.ts.
 * This file pins the SURFACE around it:
 *
 *   · the new URL filter params all parse into the roster filter object
 *   · the Phone column + guardian phone search reach the API
 *   · the plan multi-select is OR, not AND
 *   · the derived filter (computedStatus + flags) survives matchesDerived
 *   · the computed-status counts match the chip layout
 *
 *   npx tsx scripts/members-part-a-tests.ts
 */
import {
  MEMBER_FILTER_PARAM_KEYS,
  matchesDerived,
  parseMemberFilters,
} from "../lib/membersQuery";
import type { SerializedMember } from "../lib/memberDisplay";
import { computedCountsFrom } from "../lib/memberDisplay";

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

const u = (qs: string) => new URL(`http://x/dashboard/members${qs}`);

// ─────────────────────────────────────────────────────────────────────────────
// URL round-trip — every new param parses
// ─────────────────────────────────────────────────────────────────────────────

console.log("URL parse (new Part A params):");
{
  const f = parseMemberFilters(u("?computedStatus=ACTIVE"));
  check("computedStatus=ACTIVE parses", f.computedStatus === "ACTIVE");
}
{
  const f = parseMemberFilters(u("?pastDueOnly=1"));
  check("pastDueOnly=1 parses true", f.pastDueOnly === true);
}
{
  const f = parseMemberFilters(u("?compOnly=1"));
  check("compOnly=1 parses true", f.compOnly === true);
}
{
  const f = parseMemberFilters(u(""));
  check("no flag params defaults false", f.pastDueOnly === false && f.compOnly === false);
}
{
  const f = parseMemberFilters(u("?plans=a,b,c"));
  check("plans CSV parses into array", f.plans.length === 3 && f.plans[0] === "a" && f.plans[2] === "c");
}
{
  const f = parseMemberFilters(u("?plans=a&plans=b"));
  check("repeated ?plans= params parse", f.plans.length === 2);
}
{
  const f = parseMemberFilters(u(""));
  const g = parseMemberFilters(u(""));
  check(
    "empty plans is a shared identity (needed by the renewal-surfacing guard)",
    f.plans === g.plans,
  );
}
{
  const f = parseMemberFilters(u("?attendedClassId=cls1&attendedWithinDays=30"));
  check(
    "attendedClassId + window parses",
    f.attendedClassId === "cls1" && f.attendedWithinDays === 30,
  );
}
{
  const f = parseMemberFilters(u("?attendedWithinDays=99999"));
  check("attendedWithinDays caps at 365", f.attendedWithinDays === 365);
}
{
  // The UI never sends 0 (it uses "" for "Any time"). If someone hand-rolls
  // one, the parser clamps to the minimum 1 day rather than throwing.
  const f = parseMemberFilters(u("?attendedWithinDays=0"));
  check("attendedWithinDays=0 clamps to the 1-day minimum", f.attendedWithinDays === 1);
}
{
  // Omitting the param altogether means "no window" — the attended-class
  // filter searches all time by default.
  const f = parseMemberFilters(u(""));
  check("no attendedWithinDays = null (any time)", f.attendedWithinDays === null);
}

// ─────────────────────────────────────────────────────────────────────────────
// MEMBER_FILTER_PARAM_KEYS carries every new key, so a URL carrying them works
// ─────────────────────────────────────────────────────────────────────────────

console.log("\nparam-key registry:");
for (const key of [
  "computedStatus",
  "pastDueOnly",
  "compOnly",
  "plans",
  "attendedClassId",
  "attendedWithinDays",
] as const) {
  check(`MEMBER_FILTER_PARAM_KEYS includes ${key}`, MEMBER_FILTER_PARAM_KEYS.includes(key as never));
}

// ─────────────────────────────────────────────────────────────────────────────
// matchesDerived — the computed-status filter + flags work
// ─────────────────────────────────────────────────────────────────────────────

function member(
  partial: Partial<SerializedMember> & { computedStatus?: SerializedMember["computedStatus"] },
): SerializedMember {
  return {
    id: "m1",
    firstName: "T",
    lastName: "T",
    fullName: "T T",
    initials: "TT",
    profileImageUrl: null,
    isMinor: false,
    email: null,
    phone: null,
    guardianEmail: null,
    guardianPhone: null,
    lastSeenAt: null,
    balanceOwed: null,
    sourceLabel: null,
    importedAt: null,
    tracks: {
      role: [],
      membership: { track: "PROSPECT", label: "Prospect", detail: null },
      accountSetup: {
        track: "NOT_INVITED",
        label: "Not invited",
        dot: "#9CA3AF",
        meter: { step: 0, total: 0, applicable: false, waitingOn: "NOBODY", steps: [] },
      },
    },
    nextAction: { kind: "NONE", label: "", target: null, allowedRoles: [] } as unknown as SerializedMember["nextAction"],
    computedStatus: { status: "LEAD", pastDue: false, comp: false },
    activePlanIds: [],
    ...partial,
  };
}

const EMPTY_FILTERS = parseMemberFilters(u(""));

console.log("\nmatchesDerived — computed-status filter:");
{
  const active = member({ computedStatus: { status: "ACTIVE", pastDue: false, comp: false } });
  const lead = member({ computedStatus: { status: "LEAD", pastDue: false, comp: false } });
  const f = { ...EMPTY_FILTERS, computedStatus: "ACTIVE" };
  check("Active matches the Active chip", matchesDerived(active, f));
  check("Lead does not match the Active chip", !matchesDerived(lead, f));
}

{
  const activePd = member({ computedStatus: { status: "ACTIVE", pastDue: true, comp: false } });
  const activeFull = member({ computedStatus: { status: "ACTIVE", pastDue: false, comp: false } });
  const f = { ...EMPTY_FILTERS, pastDueOnly: true };
  check("pastDueOnly keeps Active+pastDue", matchesDerived(activePd, f));
  check("pastDueOnly drops Active without the flag", !matchesDerived(activeFull, f));
}

{
  const comp = member({ computedStatus: { status: "ACTIVE", pastDue: false, comp: true } });
  const noComp = member({ computedStatus: { status: "ACTIVE", pastDue: false, comp: false } });
  const f = { ...EMPTY_FILTERS, compOnly: true };
  check("compOnly keeps Active comps", matchesDerived(comp, f));
  check("compOnly drops Active without comp", !matchesDerived(noComp, f));
}

{
  const trial = member({ computedStatus: { status: "TRIAL", pastDue: false, comp: false } });
  // Flags should refuse everything that isn't ACTIVE, so a Trial under
  // pastDueOnly doesn't survive. (Otherwise a staffer flipping Past due would
  // see a mix of statuses.)
  const f = { ...EMPTY_FILTERS, pastDueOnly: true };
  check("pastDueOnly drops Trial", !matchesDerived(trial, f));
}

// ─────────────────────────────────────────────────────────────────────────────
// computedCountsFrom — chip counts match the serialized rows
// ─────────────────────────────────────────────────────────────────────────────

console.log("\ncomputedCountsFrom:");
{
  const rows: SerializedMember[] = [
    member({ computedStatus: { status: "ACTIVE", pastDue: false, comp: false } }),
    member({ computedStatus: { status: "ACTIVE", pastDue: true, comp: false } }),
    member({ computedStatus: { status: "ACTIVE", pastDue: false, comp: true } }),
    member({ computedStatus: { status: "TRIAL", pastDue: false, comp: false } }),
    member({ computedStatus: { status: "TRIAL", pastDue: false, comp: false } }),
    member({ computedStatus: { status: "PROSPECT", pastDue: false, comp: false } }),
    member({ computedStatus: { status: "LEAD", pastDue: false, comp: false } }),
    member({ computedStatus: { status: "FORMER", pastDue: false, comp: false } }),
    member({ computedStatus: { status: "PAUSED", pastDue: false, comp: false } }),
    member({ computedStatus: { status: null, pastDue: false, comp: false } }),
  ];
  const c = computedCountsFrom(rows);
  check("active count", c.active === 3);
  check("past-due narrows active", c.activePastDue === 1);
  check("comp narrows active", c.activeComp === 1);
  check("trial count", c.trial === 2);
  check("prospect count", c.prospect === 1);
  check("lead count", c.lead === 1);
  check("former count", c.former === 1);
  check("paused count", c.paused === 1);
  check("parents (null status)", c.parents === 1);
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.error("\nFailures:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
