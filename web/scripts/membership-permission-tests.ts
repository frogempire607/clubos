/**
 * Memberships permission (2026-11-30) — every membership-plan route, every
 * level, the fallback for profiles saved before the key existed, the screen's
 * table, and the routes that deliberately stay where they were.
 *
 *   npx tsx scripts/membership-permission-tests.ts
 *
 * Same harness as scripts/store-permission-tests.ts: real handlers, fabricated
 * session, `@/lib/prisma` stubbed. 401/403 = the guard stopped the call;
 * anything else = it let it through. `membership.findFirst` returns an active
 * plan so the PATCH archive check (does `active` change?) can be exercised.
 */
import Module from "node:module";

type Perms = Record<string, unknown>;
type Sess = { user: { id: string; role: string; clubId: string; permissions: Perms | null } } | null;

let CURRENT: Sess = null;
let LIVE_PERMS: Perms | null = null;

const prismaStub: unknown = new Proxy(
  {},
  {
    get(_t, model: string) {
      if (model === "user") {
        return {
          findUnique: async () =>
            CURRENT
              ? { role: CURRENT.user.role, clubId: CURRENT.user.clubId, deletedAt: null, staffProfile: { permissions: LIVE_PERMS } }
              : null,
        };
      }
      if (model === "then" || model === "$disconnect") return undefined;
      return new Proxy(
        {},
        {
          get(_t2, op: string) {
            if (model === "membership" && op === "findFirst") {
              return async () => ({ id: "ms1", clubId: "club_1", name: "Monthly", active: true, options: [], purchaseAccess: "ANYONE", deletedAt: null });
            }
            return async () => {
              throw new Error(`query on prisma.${model}.${op} — past the guard`);
            };
          },
        },
      );
    },
  },
);

const origLoad = (Module as unknown as { _load: (...a: unknown[]) => unknown })._load;
(Module as unknown as { _load: unknown })._load = function (this: unknown, request: string, ...rest: unknown[]) {
  if (request === "next-auth") return { getServerSession: async () => CURRENT, default: {} };
  if (request === "@/lib/prisma" || request.endsWith("/lib/prisma")) return { prisma: prismaStub, default: prismaStub };
  if (request === "@/lib/auth" || request.endsWith("/lib/auth")) return { authOptions: {} };
  return (origLoad as (...a: unknown[]) => unknown).call(this, request, ...rest);
} as never;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { resolvePermissions, canAccessPath, PERMISSION_CATALOG, DEFAULT_PERMISSIONS } = require("../lib/permissions") as typeof import("../lib/permissions");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { canMembership, MEMBERSHIP_ACTION_LEVEL } = require("../lib/membershipPermissions") as typeof import("../lib/membershipPermissions");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { accessDraftFromStaff, accessPayload } = require("../components/staff/access/accessModel") as typeof import("../components/staff/access/accessModel");

let pass = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { pass++; return; }
  failures.push(detail ? `${label} — ${detail}` : label);
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}
function section(t: string) { console.log(`\n${t}`); }

type Verb = "GET" | "POST" | "PATCH" | "DELETE";
type Outcome = { status: number | null; blocked: boolean; body?: Record<string, unknown> };

async function call(modulePath: string, verb: Verb, session: Sess, livePerms: Perms | null, body: unknown = {}, params: Record<string, string> = {}): Promise<Outcome> {
  CURRENT = session;
  LIVE_PERMS = livePerms;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require(modulePath) as Record<string, (r: Request, c?: unknown) => Promise<Response>>;
  const handler = mod[verb];
  if (!handler) throw new Error(`${modulePath} has no ${verb}`);
  const req = new Request("http://localhost/api/test", {
    method: verb,
    headers: { "Content-Type": "application/json" },
    ...(verb === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  const realLog = console.log, realError = console.error, realWarn = console.warn;
  console.log = console.error = console.warn = () => {};
  try {
    const res = await handler(req, { params: Promise.resolve(params) });
    const b = res.status === 403 ? ((await res.json().catch(() => ({}))) as Record<string, unknown>) : undefined;
    return { status: res.status, blocked: res.status === 401 || res.status === 403, body: b };
  } catch {
    return { status: null, blocked: false };
  } finally {
    console.log = realLog; console.error = realError; console.warn = realWarn;
  }
}
const why = (o: Outcome) => `got ${o.status ?? "past the guard"}`;

let seq = 0;
const staff = (perms: Perms): Sess => ({ user: { id: `u_ms_${++seq}`, role: "STAFF", clubId: "club_1", permissions: perms } });
const owner = (): Sess => ({ user: { id: `u_owner_${++seq}`, role: "OWNER", clubId: "club_1", permissions: null } });
const member = (): Sess => ({ user: { id: `u_member_${++seq}`, role: "MEMBER", clubId: "club_1", permissions: null } });

const R = (p: string) => require.resolve(`../app/api/${p}/route.ts`);
const LIST = R("memberships");
const ONE = R("memberships/[id]");
const DUP = R("memberships/[id]/duplicate");
const PRICE_PREVIEW = R("memberships/[id]/price-change/preview");
const PRICE_APPLY = R("memberships/[id]/price-change/apply");

// Sal as production stores him: no memberships key.
const SAL = {
  members: "full", events: "full", attendance: "full", classes: "full", documents: "full",
  messages: "full", staff: "full", schedule: "edit", reports: "view", finances: "view", billing: "full",
};
// finances/events/members grant nothing: `memberships` alone decides.
const BASE = { members: "none", attendance: "full", classes: "view", events: "none", schedule: "view", messages: "send", documents: "view", finances: "none", billing: "none", reports: "none", staff: "none" };
const withMs = (memberships: string, extra: Perms = {}) => ({ ...BASE, ...extra, memberships });

const LEVELS = ["none", "view", "edit", "full"] as const;
const RANK: Record<string, number> = { none: 0, view: 1, edit: 2, full: 3 };

const ROUTES: [string, string, Verb, unknown, Record<string, string>, keyof typeof MEMBERSHIP_ACTION_LEVEL][] = [
  ["POST /api/memberships (create)", LIST, "POST", {}, {}, "create"],
  ["PATCH /api/memberships/[id] (edit)", ONE, "PATCH", { name: "Monthly 2" }, { id: "ms1" }, "edit"],
  ["PATCH /api/memberships/[id] active:false (archive)", ONE, "PATCH", { active: false }, { id: "ms1" }, "archive"],
  ["POST /api/memberships/[id]/duplicate", DUP, "POST", {}, { id: "ms1" }, "duplicate"],
  ["DELETE /api/memberships/[id]", ONE, "DELETE", undefined, { id: "ms1" }, "delete"],
];

async function main() {
  console.log("\nMEMBERSHIPS — routes, levels, fallback, screen");

  section("each plan route × each memberships level (finances/events/members grant nothing)");
  for (const [label, mod, verb, body, params, action] of ROUTES) {
    const need = RANK[MEMBERSHIP_ACTION_LEVEL[action]];
    for (const lvl of LEVELS) {
      const perms = withMs(lvl);
      const o = await call(mod, verb, staff(perms), perms, body, params);
      const ok = RANK[lvl] >= need;
      check(`${label} with memberships:${lvl} → ${ok ? "allowed" : "403"}`, ok ? !o.blocked : o.status === 403, why(o));
      if (!ok && o.status === 403) check(`${label} memberships:${lvl} refusal names Memberships`, String(o.body?.error ?? "").includes("Memberships"), JSON.stringify(o.body));
    }
  }

  section("the old keys no longer stand in");
  {
    const perms = { ...BASE, finances: "full", events: "full", members: "full", memberships: "none" };
    check("memberships:none + finances:full: create → 403", (await call(LIST, "POST", staff(perms), perms)).status === 403);
    check("memberships:none + finances:full: edit → 403", (await call(ONE, "PATCH", staff(perms), perms, { name: "x" }, { id: "ms1" })).status === 403);
    check("memberships:none + members:full: duplicate → 403", (await call(DUP, "POST", staff(perms), perms, {}, { id: "ms1" })).status === 403);
    check("memberships:none + events:full: delete → 403", (await call(ONE, "DELETE", staff(perms), perms, undefined, { id: "ms1" })).status === 403);
  }

  section("an OWNER is never blocked; members and signed-out callers are");
  for (const [label, mod, verb, body, params] of ROUTES) {
    check(`OWNER: ${label}`, !(await call(mod, verb, owner(), null, body, params)).blocked);
    check(`MEMBER: ${label} → 403`, (await call(mod, verb, member(), null, body, params)).status === 403);
    check(`no session: ${label} → 401`, (await call(mod, verb, null, null, body, params)).status === 401);
  }

  section("read live");
  check("token says full, database says none → 403", (await call(LIST, "POST", staff(withMs("full")), withMs("none"))).status === 403);
  check("token says none, database says edit → allowed", !(await call(LIST, "POST", staff(withMs("none")), withMs("edit"))).blocked);

  section("routes that deliberately did NOT move");
  {
    const none = withMs("none");
    check("GET plan list stays open to any staff (class/event/member screens read it)", !(await call(LIST, "GET", staff(none), none)).blocked);
    check("…but not to a MEMBER", (await call(LIST, "GET", member(), null)).status === 403);
    const full = withMs("full", { billing: "full", finances: "full" });
    check("price-change preview stays owner-only (memberships:full + billing:full → 403)", (await call(PRICE_PREVIEW, "POST", staff(full), full, {}, { id: "ms1" })).status === 403);
    check("price-change apply stays owner-only (memberships:full + billing:full → 403)", (await call(PRICE_APPLY, "POST", staff(full), full, {}, { id: "ms1" })).status === 403);
    check("price-change preview still lets the OWNER through", !(await call(PRICE_PREVIEW, "POST", owner(), null, {}, { id: "ms1" })).blocked);
  }

  section("Sal (Events full, Finances view, no memberships key) → memberships:edit");
  check("Sal resolves to memberships:edit", resolvePermissions(SAL).memberships === "edit");
  check("Sal can create a plan", !(await call(LIST, "POST", staff(SAL), SAL)).blocked);
  check("Sal can edit a plan", !(await call(ONE, "PATCH", staff(SAL), SAL, { name: "x" }, { id: "ms1" })).blocked);
  check("Sal can duplicate a plan", !(await call(DUP, "POST", staff(SAL), SAL, {}, { id: "ms1" })).blocked);
  check("Sal can't delete a plan until the owner sets memberships:full", (await call(ONE, "DELETE", staff(SAL), SAL, undefined, { id: "ms1" })).status === 403);
  check("Sal can't deactivate a plan until the owner sets memberships:full", (await call(ONE, "PATCH", staff(SAL), SAL, { active: false }, { id: "ms1" })).status === 403);
  check("a PATCH that sends active unchanged is not archiving", !(await call(ONE, "PATCH", staff(SAL), SAL, { active: true, name: "x" }, { id: "ms1" })).blocked);

  section("fallback: every finances × events combination, no memberships key saved");
  const expected = (f: string, e: string) =>
    f === "full" || f === "edit" ? "full" : e === "full" ? "edit" : f === "view" || e !== "none" ? "view" : "none";
  for (const f of LEVELS) for (const e of LEVELS) {
    const r = resolvePermissions({ finances: f, events: e });
    check(`finances:${f} events:${e} → memberships:${expected(f, e)}`, r.memberships === expected(f, e), `got ${r.memberships}`);
    check(`…and store agrees (one rule for both)`, r.store === r.memberships);
  }
  check("members level plays no part in the fallback", resolvePermissions({ members: "full", events: "view", finances: "none" }).memberships === "view");
  check("explicit memberships always wins", resolvePermissions({ finances: "full", memberships: "none" }).memberships === "none");
  check("explicit memberships does not touch store", resolvePermissions({ finances: "full", memberships: "none" }).store === "full");
  check("a junk value falls back to the derived level", resolvePermissions({ events: "full", memberships: "boss" }).memberships === "edit");
  check("new invites carry memberships:view", DEFAULT_PERMISSIONS.memberships === "view");

  section("current production staff shapes");
  check("events:full fin:view members:full (Sal, Justin, Vincent) → edit", resolvePermissions({ members: "full", events: "full", finances: "view" }).memberships === "edit");
  check("events:view fin:none members:edit (Isaiah, Josh, Kate) → view", resolvePermissions({ members: "edit", events: "view", finances: "none" }).memberships === "view");
  check("events:view fin:none members:view (Adrian, Elijah, Matt) → view", resolvePermissions({ members: "view", events: "view", finances: "none" }).memberships === "view");

  section("staff editor");
  const row = PERMISSION_CATALOG.find((c) => c.key === "memberships");
  check("catalog has Memberships", row?.label === "Memberships");
  check("…with none/view/edit/full", JSON.stringify(row?.levels) === JSON.stringify(["none", "view", "edit", "full"]));
  check("Events no longer says it covers memberships or products", !/membership|product/i.test(PERMISSION_CATALOG.find((c) => c.key === "events")!.description));
  {
    const draft = accessDraftFromStaff({ permissions: resolvePermissions(SAL), messagesSubScopes: null, billingSubScopes: null });
    check("Sal's row is pre-filled with his effective level (edit)", draft.levels.memberships === "edit");
    const payload = accessPayload(draft);
    check("saving stores memberships explicitly", payload.memberships === "edit");
    check("…and it resolves back to the same level", resolvePermissions(payload).memberships === "edit");
  }

  section("canMembership (screen) and nav");
  for (const lvl of LEVELS) for (const a of Object.keys(MEMBERSHIP_ACTION_LEVEL) as (keyof typeof MEMBERSHIP_ACTION_LEVEL)[]) {
    const expect = RANK[lvl] >= RANK[MEMBERSHIP_ACTION_LEVEL[a]];
    check(`canMembership memberships:${lvl} ${a} = ${expect}`, canMembership("STAFF", withMs(lvl), a) === expect);
  }
  check("OWNER can do everything", (Object.keys(MEMBERSHIP_ACTION_LEVEL) as (keyof typeof MEMBERSHIP_ACTION_LEVEL)[]).every((a) => canMembership("OWNER", null, a)));
  check("MEMBER can do nothing", !canMembership("MEMBER", withMs("full"), "list"));
  check("nav: /dashboard/memberships hidden at memberships:none", !canAccessPath("STAFF", withMs("none", { events: "full" }), "/dashboard/memberships"));
  check("nav: /dashboard/memberships open at memberships:view with events:none", canAccessPath("STAFF", withMs("view"), "/dashboard/memberships"));
  check("nav: old /dashboard/purchase-options/memberships follows memberships", canAccessPath("STAFF", withMs("view"), "/dashboard/purchase-options/memberships") && !canAccessPath("STAFF", withMs("none", { events: "full" }), "/dashboard/purchase-options/memberships"));
  check("nav: privates still follow events", canAccessPath("STAFF", withMs("none", { events: "view" }), "/dashboard/privates"));

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) {
    console.error("\nFailures:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
