/**
 * Guard: membership-PLAN routes are gated on Memberships, and only on it.
 *
 *   npx tsx scripts/membership-permission-guard.ts
 *
 * Reads the source tree; no database. For every route under
 * app/api/memberships/ (except the exemptions below) it fails when:
 *   - the file checks `finances`, `events` or `members`, or
 *   - an exported POST/PATCH/PUT/DELETE never calls requireMembershipAccess(…).
 * GET handlers are not judged: the plan list is read by the class, event,
 * member and migration screens and stays on requireStaff.
 *
 * Why: until 2026-11-30 plan create/edit checked finances:edit, duplicate
 * checked members:edit and delete checked events:full, while the staff editor
 * said Events covered memberships. Sal (Events full) could open the plan form
 * and was refused on Save.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..");
const DIR = join(ROOT, "app", "api", "memberships");

/** Routes that answer a different question, each with the reason. */
export const EXEMPT: Record<string, string> = {
  "app/api/memberships/[id]/price-change/preview/route.ts": "moves EXISTING members to a new price — owner-only (requireOwner), stricter than any staff key",
  "app/api/memberships/[id]/price-change/apply/route.ts": "moves EXISTING members to a new price — owner-only (requireOwner), stricter than any staff key",
  "app/api/memberships/[id]/entitlement-context/route.ts": "read-only: which classes a plan's entitlement can name (classes:view)",
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (p.endsWith("route.ts")) out.push(p);
  }
  return out;
}

const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, (_m, p1) => p1);

export const OLD_KEY =
  /(require(Permission|PermissionLive)|has(Permission|PermissionLive))\s*\([^)]*["'](finances|events|members)["']/;

export function analyze(src: string): string[] {
  const code = stripComments(src);
  const problems: string[] = [];
  if (OLD_KEY.test(code)) problems.push("checks finances, events or members — plan routes use requireMembershipAccess(session, <action>)");
  const lines = code.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^export\s+(?:async\s+)?function\s+(POST|PATCH|PUT|DELETE)\b/.exec(lines[i]);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && !/^}/.test(lines[j])) j++;
    if (!/requireMembershipAccess\s*\(/.test(lines.slice(i, j + 1).join("\n"))) problems.push(`${m[1]} never calls requireMembershipAccess`);
  }
  return problems;
}

function selfTest(): string[] {
  const bad: string[] = [];
  const t = (name: string, src: string, expectProblem: boolean) => {
    if ((analyze(src).length > 0) !== expectProblem) bad.push(`self-test "${name}" expected ${expectProblem ? "a problem" : "clean"}`);
  };
  t("finances check is caught", `export async function POST() {\n  requirePermission(session, "finances", "edit");\n  await requireMembershipAccess(session, "create");\n}\n`, true);
  t("members check is caught", `export async function POST() {\n  requirePermission(session, "members", "edit");\n  await requireMembershipAccess(session, "duplicate");\n}\n`, true);
  t("events live check is caught", `export async function DELETE() {\n  await requirePermissionLive(session, "events", "full");\n  await requireMembershipAccess(session, "delete");\n}\n`, true);
  t("unguarded mutating handler is caught", `export async function PATCH() {\n  return 1;\n}\n`, true);
  t("GET on requireStaff is not judged", `export async function GET() {\n  requireStaff(session);\n}\n`, false);
  t("plan-gated handler is clean", `export async function PATCH() {\n  await requireMembershipAccess(session, "edit");\n}\n`, false);
  t("a comment is ignored", `// was requirePermission(session, "finances", "edit")\nexport async function POST() {\n  await requireMembershipAccess(session, "create");\n}\n`, false);
  return bad;
}

const problems: string[] = [...selfTest()];
const files = walk(DIR).map((f) => relative(ROOT, f));
for (const f of Object.keys(EXEMPT)) if (!files.includes(f)) problems.push(`exemption for a route that no longer exists: ${f}`);
const judged = files.filter((f) => !EXEMPT[f]);
if (judged.length < 3) problems.push(`expected at least 3 plan route files, found ${judged.length}`);
for (const f of judged) for (const p of analyze(readFileSync(join(ROOT, f), "utf8"))) problems.push(`${f}: ${p}`);

if (problems.length) {
  console.error("MEMBERSHIP PERMISSION GUARD — FAILED");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`MEMBERSHIP PERMISSION GUARD — ${judged.length} plan route files gated on Memberships only (${Object.keys(EXEMPT).length} exempt, with reasons)`);
