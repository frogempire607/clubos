/**
 * Guard: staff product routes are gated on Store & products, and only on it.
 *
 *   npx tsx scripts/store-permission-guard.ts
 *
 * Reads the source tree; no database. Fails when any route under
 * app/api/products/ :
 *   - checks `finances` or `events` (requirePermission / requirePermissionLive /
 *     hasPermission / hasPermissionLive with either key), or
 *   - has an exported handler that never calls requireStoreAccess(…).
 *
 * Why: until 2026-11-30 these routes checked finances:edit, finances:view and
 * events:full while the staff editor told the owner that Events covered
 * products. A staff member with Events full (Sal) could open the product form
 * and was refused on Save. One key, one helper (lib/apiGuard.ts
 * requireStoreAccess), so the two can't drift apart again. A card refund's
 * billing check lives inside that helper (STORE_ALSO_NEEDS), not in a route.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..");
const PRODUCTS = join(ROOT, "app", "api", "products");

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

/** A permission check naming finances or events, in any of the house forms. */
export const OLD_KEY =
  /(require(Permission|PermissionLive)|has(Permission|PermissionLive))\s*\([^)]*["'](finances|events)["']|\bcan\(\s*["'](finances|events)["']/;

export function analyze(src: string): string[] {
  const code = stripComments(src);
  const problems: string[] = [];
  if (OLD_KEY.test(code)) problems.push("checks finances or events — product routes use requireStoreAccess(session, <action>)");
  // Each exported handler body (up to the next top-level closing brace).
  const lines = code.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^export\s+(?:async\s+)?function\s+(GET|POST|PATCH|PUT|DELETE)\b/.exec(lines[i]);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && !/^}/.test(lines[j])) j++;
    const body = lines.slice(i, j + 1).join("\n");
    if (!/requireStoreAccess\s*\(/.test(body)) problems.push(`${m[1]} never calls requireStoreAccess`);
  }
  return problems;
}

function selfTest(): string[] {
  const bad: string[] = [];
  const t = (name: string, src: string, expectProblems: boolean) => {
    const got = analyze(src).length > 0;
    if (got !== expectProblems) bad.push(`self-test "${name}" expected ${expectProblems ? "a problem" : "clean"}`);
  };
  t("finances check is caught", `export async function POST() {\n  const d = requirePermission(session, "finances", "edit");\n  await requireStoreAccess(session, "create");\n}\n`, true);
  t("events live check is caught", `export async function GET() {\n  const d = await requirePermissionLive(session, "events", "view");\n  await requireStoreAccess(session, "list");\n}\n`, true);
  t("hasPermission finances is caught", `export async function GET() {\n  if (hasPermission(perms, "finances", "view")) {}\n  await requireStoreAccess(session, "list");\n}\n`, true);
  t("unguarded handler is caught", `export async function DELETE() {\n  return 1;\n}\n`, true);
  t("store-gated handler is clean", `export async function POST() {\n  const d = await requireStoreAccess(session, "sell");\n}\n`, false);
  t("a comment mentioning finances is ignored", `// used to be requirePermission(session, "finances", "edit")\nexport async function POST() {\n  await requireStoreAccess(session, "sell");\n}\n`, false);
  return bad;
}

const problems: string[] = [...selfTest()];
const files = walk(PRODUCTS);
if (files.length < 7) problems.push(`expected at least 7 product route files, found ${files.length}`);
for (const f of files) {
  for (const p of analyze(readFileSync(f, "utf8"))) problems.push(`${relative(ROOT, f)}: ${p}`);
}

if (problems.length) {
  console.error("STORE PERMISSION GUARD — FAILED");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`STORE PERMISSION GUARD — ${files.length} product route files gated on Store & products only`);
