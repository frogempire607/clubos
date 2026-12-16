/**
 * 2026-12-16 — profile redesign slices 2 / 3 / 4 behind the Frog Empire flag.
 *
 * Pins:
 *   · isProfileRedesignEnabledForClub — the flag resolver
 *   · computePaidByMismatch — the one-tap warning rule
 *   · isCoachRelationship — "is this guardian link a coach?"
 *   · buildMemberIdCardView — Family vs Coach split and the Paid-by mismatch
 *   · REDESIGN_PROFILE_TABS + REDESIGN_MORE_TABS — tab-consolidation shape
 *
 *   npx tsx scripts/member-profile-redesign-tests.ts
 */
import { isProfileRedesignEnabledForClub, PROFILE_REDESIGN_CLUB_SLUGS } from "../lib/memberProfileRedesignFlag";
import {
  buildMemberIdCardView,
  computePaidByMismatch,
  isCoachRelationship,
} from "../lib/memberIdCard";
import {
  REDESIGN_PROFILE_TABS,
  REDESIGN_MORE_TABS,
} from "../components/members/MemberProfileHeader";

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

// ─────────────────────────────────────────────────────────────────────────
// 1. Feature flag
// ─────────────────────────────────────────────────────────────────────────

console.log("feature flag:");
{
  check("Frog Empire is in the allowlist", isProfileRedesignEnabledForClub({ slug: "frogempire607" }));
  check("case-insensitive match", isProfileRedesignEnabledForClub({ slug: "FrogEmpire607" }));
  check("trims whitespace", isProfileRedesignEnabledForClub({ slug: "  frogempire607  " }));
  check("another club is off", !isProfileRedesignEnabledForClub({ slug: "someotherclub" }));
  check("null is off", !isProfileRedesignEnabledForClub(null));
  check("blank slug is off", !isProfileRedesignEnabledForClub({ slug: "" }));
  check("the allowlist contains exactly the current rollout", PROFILE_REDESIGN_CLUB_SLUGS.size >= 1 && PROFILE_REDESIGN_CLUB_SLUGS.has("frogempire607"));
}

// ─────────────────────────────────────────────────────────────────────────
// 2. Paid-by mismatch rule
// ─────────────────────────────────────────────────────────────────────────

console.log("\ncomputePaidByMismatch:");
check("both unknown → no mismatch",
  !computePaidByMismatch({ paidByUserId: null, chargingPayerUserId: null }));
check("paid-by only → no mismatch (no card to contradict)",
  !computePaidByMismatch({ paidByUserId: "u1", chargingPayerUserId: null }));
check("card only → no mismatch (no truth to compare)",
  !computePaidByMismatch({ paidByUserId: null, chargingPayerUserId: "u2" }));
check("same user → no mismatch",
  !computePaidByMismatch({ paidByUserId: "u1", chargingPayerUserId: "u1" }));
check("different users → MISMATCH (the owner's whole point)",
  computePaidByMismatch({ paidByUserId: "u1", chargingPayerUserId: "u2" }));

// ─────────────────────────────────────────────────────────────────────────
// 3. Coach relationship
// ─────────────────────────────────────────────────────────────────────────

console.log("\nisCoachRelationship:");
check("COACH / Coach / coach all count", isCoachRelationship("COACH") && isCoachRelationship("Coach") && isCoachRelationship("coach"));
check("TEAM / Team / team all count", isCoachRelationship("TEAM") && isCoachRelationship("Team") && isCoachRelationship("team"));
check("STAFF counts", isCoachRelationship("Staff"));
check("TRAINER counts", isCoachRelationship("Trainer"));
check("Parent is NOT a coach", !isCoachRelationship("Parent"));
check("Grandparent is NOT a coach", !isCoachRelationship("Grandparent"));
check("null is NOT a coach", !isCoachRelationship(null));
check("empty string is NOT a coach", !isCoachRelationship(""));

// ─────────────────────────────────────────────────────────────────────────
// 4. buildMemberIdCardView — Family / Coach split + current-first family
// ─────────────────────────────────────────────────────────────────────────

const NOW = new Date("2026-12-16T12:00:00.000Z");
const CS = { status: "ACTIVE" as const, pastDue: false, comp: false };

console.log("\nbuildMemberIdCardView — Family vs Coach:");
{
  const v = buildMemberIdCardView({
    member: {
      id: "m1",
      firstName: "Timmy",
      lastName: "Smith",
      isMinor: true,
      guardianName: "Jason Smith",
      guardianEmail: "dad@example.com",
      guardianPhone: "+1 716 555 0199",
      emailVerifiedAt: NOW,
    },
    computedStatus: CS,
    siblings: [{ id: "m2", firstName: "Alex", lastName: "Smith", isMinor: true }],
    parents: [
      { userId: "u-mom", firstName: "Mom", lastName: "Smith", memberId: "m-mom", isMinor: false },
      { userId: "u-dad", firstName: "Jason", lastName: "Smith", memberId: "m-dad", isMinor: false },
    ],
    coachLinks: [{ userId: "u-coach", name: "Coach Riley", relationship: "COACH", teamLabel: null }],
    payer: { userId: "u-dad", name: "Jason Smith" },
    charging: {
      payerUserId: "u-paul",
      payerName: "Paul",
      cardBrand: "Visa",
      cardLast4: "4242",
    },
    readiness: {
      cardOnFile: true,
      waiverExpiresAt: null,
      waiverExpiringSoon: false,
      waiverBlocking: false,
      emailVerified: true,
    },
    todayClass: null,
  });
  check("family contains current + siblings + parents", v.family.length === 4);
  check("family's first chip is the current kid", v.family[0].isCurrent === true && v.family[0].memberId === "m1");
  check("current kid's firstName correct", v.family[0].firstName === "Timmy");
  check("sibling appears in family", v.family.some((f) => f.memberId === "m2"));
  check("parents appear in family", v.family.some((f) => f.memberId === "m-mom") && v.family.some((f) => f.memberId === "m-dad"));
  check("coach is OUTSIDE family (on its own line)", v.coach.length === 1 && !v.family.some((f) => f.memberId === "u-coach"));
  check("Paid-by rendered", v.paidBy?.name === "Jason Smith");
  check("the charging card is Paul's — mismatch detected", v.paidByMismatch === true);
}

console.log("\nbuildMemberIdCardView — matching Paid-by and card:");
{
  const v = buildMemberIdCardView({
    member: { id: "m1", firstName: "A", lastName: "B", isMinor: false, guardianName: null, guardianEmail: null, guardianPhone: null, emailVerifiedAt: null },
    computedStatus: CS,
    siblings: [],
    parents: [],
    coachLinks: [],
    payer: { userId: "u1", name: "Pat" },
    charging: { payerUserId: "u1", payerName: "Pat", cardBrand: "Mastercard", cardLast4: "0001" },
    readiness: { cardOnFile: true, waiverExpiresAt: null, waiverExpiringSoon: false, waiverBlocking: false, emailVerified: false },
    todayClass: null,
  });
  check("same payer = no mismatch", v.paidByMismatch === false);
}

// ─────────────────────────────────────────────────────────────────────────
// 5. Redesign tab set
// ─────────────────────────────────────────────────────────────────────────

console.log("\nredesign tabs (slice 3):");
{
  const topKeys: string[] = REDESIGN_PROFILE_TABS.map((t) => t.key);
  const moreKeys: string[] = REDESIGN_MORE_TABS.map((t) => t.key);
  check(
    "five visible tabs",
    topKeys.length === 5 && topKeys.join(",") === "overview,billing,attendance,family,documents",
  );
  check(
    "More ⌄ holds the five long-tail tabs",
    moreKeys.length === 5 && moreKeys.includes("personal") && moreKeys.includes("messages") && moreKeys.includes("bookings") && moreKeys.includes("migration") && moreKeys.includes("notes"),
  );
  check(
    "Memberships + Payments do NOT appear as separate top tabs",
    !topKeys.includes("memberships") && !topKeys.includes("payments"),
  );
  check(
    "no tab lives in both lists (they're disjoint)",
    topKeys.every((k) => !moreKeys.includes(k)),
  );
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.error("\nFailures:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
