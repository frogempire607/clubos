/**
 * The audience preview never answers 500 for a half-built status rule.
 *
 *   npx tsx scripts/audience-status-filter-tests.ts
 *
 * Production, 2026-11-17 23:53 UTC: POST /api/marketing-audiences/preview →
 * 500, "Invalid value for argument `in`. Expected MemberStatus." The builder
 * had sent `membershipStatus in [""]` — a rule added but not yet filled in.
 * Found by the crash audit (docs/CRASH-AUDIT-2026-11-18.md). No database: the
 * status rule is compiled to a query filter without running it.
 *
 * 2026-12-16 — the `membershipStatus` rule now means the computed-status
 * chip (Members roster). ruleToWhere returns one of:
 *   · null                              — rule contributes no narrower
 *     (empty/bogus value, same no-op behavior as a blank rule).
 *   · { status: "PAUSED" }               — PAUSED alone is a cheap match.
 *   · { subscriptions: { some: … } }     — ACTIVE alone is cheap too.
 *   · {}                                 — "match every candidate, let the
 *                                          post-filter decide" when the
 *                                          picked set needs full scanning
 *                                          (Trial/Prospect/Lead/Former).
 */
import { ruleToWhere, parseAudienceFilter } from "../lib/audienceFilters";

let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
}

async function where(value: unknown, op = "in") {
  const filter = parseAudienceFilter({ rules: [{ field: "membershipStatus", op, value }] });
  const rule = filter.rules[0] ?? { field: "membershipStatus", op, value };
  return await ruleToWhere("club_x", rule as never, new Date());
}

async function main() {
  console.log("\nmembership status rule → query filter");

  // The 2026-11-17 production case: an empty rule compiles to no narrower
  // (null). evaluateAudience skips nulls, so the filter is a no-op — nothing
  // crashes, nothing is accidentally everyone.
  check("the production case — [\"\"] — compiles to a no-op narrower", (await where([""])) === null);
  check('a bare "" does the same', (await where("")) === null);
  check("null value → null narrower", (await where(null)) === null);
  check("something that is not a status matches NOBODY (never everybody)", (await where(["NOT_A_STATUS"])) === null);

  // ACTIVE alone: a cheap SQL narrower on sub status. The post-filter inside
  // evaluateAudience confirms the real computed status.
  const active = (await where(["ACTIVE"])) as { subscriptions?: unknown } | null;
  check("ACTIVE narrows to active/past_due subscriptions at the SQL level", !!active?.subscriptions);

  // PAUSED alone: Member.status is stored, so the SQL narrower is exact.
  const paused = (await where(["PAUSED"])) as { status?: string } | null;
  check("PAUSED narrows to Member.status === PAUSED", paused?.status === "PAUSED");

  // TRIAL / PROSPECT / LEAD / FORMER need attendance + trial dates + sub
  // history together. No cheap narrower — the rule admits every candidate
  // and the post-filter decides.
  for (const s of ["TRIAL", "PROSPECT", "LEAD", "FORMER"] as const) {
    const w = await where([s]);
    check(`${s} admits every candidate (post-filter finishes)`, JSON.stringify(w) === "{}");
  }

  // Mixed picks: when ANY of the full-scan buckets are present, every
  // candidate must survive the SQL narrower so the post-filter can read
  // every row's computed status.
  const mixed = await where(["ACTIVE", "TRIAL"]);
  check("ACTIVE + TRIAL defers to full-scan (TRIAL has no SQL shortcut)", JSON.stringify(mixed) === "{}");

  // Legacy value — a saved audience still carrying the old INACTIVE enum.
  // No crash; parses to no-op (owners should re-pick FORMER or LEAD).
  const legacy = await where(["INACTIVE"]);
  check("legacy INACTIVE parses to no-op (owners re-pick FORMER)", legacy === null);

  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
