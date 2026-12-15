/**
 * 2026-12-15 — side-by-side counts of the OLD Member.status and the NEW
 * computed status (lib/computedMemberStatus.ts) for one club.
 *
 * REPORT ONLY. Reads the production DB, writes nothing. Shows the owner the
 * reclassification they're about to see before any UI change ships.
 *
 *   npx tsx scripts/member-status-counts.ts <clubSlug>
 *
 * The slug is required — there's no default — so a sleepy copy/paste can't
 * dump another club's counts to this terminal. Frog Empire is `frogempire607`
 * (or whichever slug the owner uses today; the error names available slugs).
 *
 * ── Why this script exists ──────────────────────────────────────────────────
 * Julian asked to see the new counts next to the old Member.status counts
 * before swapping the UI, so there is a before/after record and no number
 * moves without an explanation. Rough target (owner-approved 2026-12-15):
 *   Active   61 (55 paid + 6 comps)
 *   Prospect 97
 *   Lead     158
 *   Former   41
 */
import { prisma } from "../lib/prisma";
import {
  computeMemberStatus,
  tallyComputedStatus,
  type ComputedStatusResult,
} from "../lib/computedMemberStatus";
import { EXCLUDE_VOID } from "../lib/paymentSources";
import { GUARDIAN_LINK_STATUS } from "../lib/familyAccess";
import { MEMBER_TRACK_SELECT, toTrackInput } from "../lib/memberDisplay";
import { buildTrackContext } from "../lib/membersQuery";

async function main() {
const slug = process.argv[2];
if (!slug) {
  const options = await prisma.club.findMany({ select: { slug: true, name: true }, orderBy: { name: "asc" } });
  console.error("Usage: npx tsx scripts/member-status-counts.ts <clubSlug>");
  console.error("");
  console.error("Available slugs:");
  for (const c of options) console.error(`  ${c.slug}  (${c.name})`);
  process.exit(1);
}

const club = await prisma.club.findUnique({
  where: { slug },
  select: { id: true, name: true, slug: true },
});
if (!club) {
  console.error(`No club with slug "${slug}".`);
  process.exit(1);
}

console.log(`\n  Club: ${club.name}  (${club.slug})`);
console.log("  " + "─".repeat(72));

// ─────────────────────────────────────────────────────────────────────────────
// OLD: Member.status — as counted today
// ─────────────────────────────────────────────────────────────────────────────

const [statusCounts, archived, historical] = await Promise.all([
  prisma.member.groupBy({
    by: ["status"],
    where: { clubId: club.id, deletedAt: null, isHistoricalOnly: false },
    _count: { _all: true },
  }),
  prisma.member.count({ where: { clubId: club.id, deletedAt: { not: null } } }),
  prisma.member.count({ where: { clubId: club.id, deletedAt: null, isHistoricalOnly: true } }),
]);

const oldTotals: Record<string, number> = {};
let oldTotal = 0;
for (const row of statusCounts) {
  const n = row._count._all;
  oldTotals[row.status ?? "null"] = n;
  oldTotal += n;
}

console.log(`\n  OLD — the stored Member.status label  (${oldTotal} rows)`);
for (const key of Object.keys(oldTotals).sort()) {
  console.log(`    ${key.padEnd(10)} ${String(oldTotals[key]).padStart(5)}`);
}
console.log(`    ${"archived".padEnd(10)} ${String(archived).padStart(5)}   (deletedAt set, not in totals above)`);
console.log(`    ${"historical".padEnd(10)} ${String(historical).padStart(5)}   (isHistoricalOnly, not in totals above)`);

// ─────────────────────────────────────────────────────────────────────────────
// NEW: the computed status
// ─────────────────────────────────────────────────────────────────────────────

const members = await prisma.member.findMany({
  where: { clubId: club.id, deletedAt: null, isHistoricalOnly: false },
  select: MEMBER_TRACK_SELECT,
});

const ctx = await buildTrackContext(members.map((m) => m.id));
const now = new Date();

const results: ComputedStatusResult[] = members.map((m) =>
  computeMemberStatus(toTrackInput(m, ctx), now),
);
const counts = tallyComputedStatus(results);

const total =
  counts.active + counts.trial + counts.prospect + counts.lead + counts.former + counts.paused + counts.parents;

console.log(`\n  NEW — the owner-approved computed status  (${total} rows, must equal ${oldTotal})`);
console.log(`    ${"ACTIVE".padEnd(10)} ${String(counts.active).padStart(5)}`);
console.log(`      ${"past due".padEnd(8)} ${String(counts.activePastDue).padStart(5)}  (flag on Active)`);
console.log(`      ${"comp $0".padEnd(8)} ${String(counts.activeComp).padStart(5)}  (flag on Active)`);
console.log(`    ${"TRIAL".padEnd(10)} ${String(counts.trial).padStart(5)}`);
console.log(`    ${"PROSPECT".padEnd(10)} ${String(counts.prospect).padStart(5)}`);
console.log(`    ${"LEAD".padEnd(10)} ${String(counts.lead).padStart(5)}`);
console.log(`    ${"FORMER".padEnd(10)} ${String(counts.former).padStart(5)}`);
console.log(`    ${"PAUSED".padEnd(10)} ${String(counts.paused).padStart(5)}`);
console.log(`    ${"parents".padEnd(10)} ${String(counts.parents).padStart(5)}   (no own membership — hidden from chips, found via Parents filter)`);

if (total !== oldTotal) {
  console.error(
    `\n  ⚠ COUNT MISMATCH: computed ${total} vs stored ${oldTotal}. A member appears in one tally but not the other — check filters above.`,
  );
  process.exit(2);
}

// ─────────────────────────────────────────────────────────────────────────────
// Drift table — how members moved between buckets. One row per OLD label.
// ─────────────────────────────────────────────────────────────────────────────

const drift = new Map<string, Map<string, number>>();
members.forEach((m, i) => {
  const oldKey = m.status ?? "null";
  const r = results[i];
  const newKey = r.status === null ? "parents (null)" : r.status;
  if (!drift.has(oldKey)) drift.set(oldKey, new Map());
  const row = drift.get(oldKey)!;
  row.set(newKey, (row.get(newKey) ?? 0) + 1);
});

console.log(`\n  DRIFT — how the stored label maps to the computed status:`);
const COLS = ["ACTIVE", "TRIAL", "PROSPECT", "LEAD", "FORMER", "PAUSED", "parents (null)"];
const header = "    " + "OLD\\NEW".padEnd(12) + COLS.map((c) => c.padStart(10)).join("") + "    total";
console.log(header);
for (const [oldKey, row] of Array.from(drift.entries()).sort()) {
  let line = "    " + oldKey.padEnd(12);
  let sum = 0;
  for (const c of COLS) {
    const n = row.get(c) ?? 0;
    sum += n;
    line += String(n || "").padStart(10);
  }
  line += String(sum).padStart(9);
  console.log(line);
}

console.log(`\n  (nothing was written — this script is read-only)\n`);
process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
