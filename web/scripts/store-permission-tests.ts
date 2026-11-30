/**
 * Store & products permission (2026-11-30) — every staff product route, every
 * level, the fallback for profiles saved before the key existed, and the
 * screens' table.
 *
 *   npx tsx scripts/store-permission-tests.ts
 *
 * Same harness as scripts/permission-boundary-guard's sibling
 * scripts/permission-behaviour-tests.ts: the real route handlers, a fabricated
 * session, `@/lib/prisma` stubbed. 401/403 means the guard stopped the call;
 * anything else (a 400 from the empty body, the stub throwing past the guard)
 * means it let it through. No database, no network, no Stripe.
 *
 * The stub answers ONE query besides the live permission lookup:
 * `product.findFirst` returns an active product, so the PATCH archive check
 * (which needs to know whether `active` would change) can be exercised.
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
            if (model === "product" && op === "findFirst") {
              return async () => ({ id: "p1", clubId: "club_1", name: "Shirt", price: 20, active: true, showLocation: "MEMBER_PORTAL", visibility: "MEMBERS_AND_PUBLIC", publicSlug: null, settings: {}, inventory: null, trackInventory: false, deletedAt: null, productType: "GEAR", description: null });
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
const { resolvePermissions, deriveStoreLevel, canAccessPath, PERMISSION_CATALOG, DEFAULT_PERMISSIONS } = require("../lib/permissions") as typeof import("../lib/permissions");
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { canStore, STORE_ACTION_LEVEL } = require("../lib/storePermissions") as typeof import("../lib/storePermissions");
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
  const req = new Request("http://localhost/api/test?from=2026-11-01T00:00:00Z&to=2026-11-08T00:00:00Z", {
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
const staff = (perms: Perms): Sess => ({ user: { id: `u_store_${++seq}`, role: "STAFF", clubId: "club_1", permissions: perms } });
const owner = (): Sess => ({ user: { id: `u_owner_${++seq}`, role: "OWNER", clubId: "club_1", permissions: null } });
const member = (): Sess => ({ user: { id: `u_member_${++seq}`, role: "MEMBER", clubId: "club_1", permissions: null } });

const R = (p: string) => require.resolve(`../app/api/${p}/route.ts`);
const PRODUCTS = R("products");
const PRODUCT_ID = R("products/[id]");
const SELL = R("products/[id]/sell");
const STOCK = R("products/[id]/stock");
const INVENTORY = R("products/inventory");
const BOOKINGS = R("products/bookings");
const BOOKING_ID = R("products/bookings/[id]");

// Sal, exactly as production stores him (read 2026-11-30): no `store` key.
const SAL = {
  members: "full", events: "full", attendance: "full", classes: "full", documents: "full",
  messages: "full", staff: "full", schedule: "edit", reports: "view", finances: "view", billing: "full",
};
// A base where finances and events grant nothing, so `store` alone decides.
const BASE = { members: "view", attendance: "full", classes: "view", events: "none", schedule: "view", messages: "send", documents: "view", finances: "none", billing: "none", reports: "none", staff: "none" };
const withStore = (store: string, extra: Perms = {}) => ({ ...BASE, ...extra, store });

const LEVELS = ["none", "view", "edit", "full"] as const;
const RANK: Record<string, number> = { none: 0, view: 1, edit: 2, full: 3 };

// Every staff product route: [label, module, verb, body, params, store action]
const ROUTES: [string, string, Verb, unknown, Record<string, string>, keyof typeof STORE_ACTION_LEVEL][] = [
  ["GET /api/products (list)", PRODUCTS, "GET", undefined, {}, "list"],
  ["POST /api/products (create)", PRODUCTS, "POST", {}, {}, "create"],
  ["PATCH /api/products/[id] (edit)", PRODUCT_ID, "PATCH", { name: "Shirt 2" }, { id: "p1" }, "edit"],
  ["PATCH /api/products/[id] active:false (archive)", PRODUCT_ID, "PATCH", { active: false }, { id: "p1" }, "archive"],
  ["DELETE /api/products/[id] (delete)", PRODUCT_ID, "DELETE", undefined, { id: "p1" }, "delete"],
  ["POST /api/products/[id]/sell", SELL, "POST", { manualSale: true }, { id: "p1" }, "sell"],
  ["PATCH /api/products/[id]/stock", STOCK, "PATCH", { delta: 1 }, { id: "p1" }, "stock"],
  ["GET /api/products/inventory", INVENTORY, "GET", undefined, {}, "inventory"],
  ["GET /api/products/bookings", BOOKINGS, "GET", undefined, {}, "bookings_list"],
  ["POST /api/products/bookings (add)", BOOKINGS, "POST", {}, {}, "booking_add"],
  ["POST /api/products/bookings/[id] approve", BOOKING_ID, "POST", { action: "approve" }, { id: "b1" }, "booking_manage"],
  ["POST /api/products/bookings/[id] cancel, no refund", BOOKING_ID, "POST", { action: "cancel" }, { id: "b1" }, "booking_manage"],
];

async function main() {
  console.log("\nSTORE & PRODUCTS — routes, levels, fallback, screens");

  // ── 1. Each route with each level ────────────────────────────────────────
  section("each route × each store level (finances and events grant nothing)");
  for (const [label, mod, verb, body, params, action] of ROUTES) {
    const need = RANK[STORE_ACTION_LEVEL[action]];
    for (const lvl of LEVELS) {
      const perms = withStore(lvl);
      const o = await call(mod, verb, staff(perms), perms, body, params);
      const expectAllowed = RANK[lvl] >= need;
      check(`${label} with store:${lvl} → ${expectAllowed ? "allowed" : "403"}`, expectAllowed ? !o.blocked : o.status === 403, why(o));
      if (!expectAllowed && o.status === 403) {
        check(`${label} store:${lvl} refusal names Store & products`, String(o.body?.error ?? "").includes("Store & products"), JSON.stringify(o.body));
      }
    }
  }

  // ── 2. Refunds also need billing ─────────────────────────────────────────
  section("a card refund needs store:full AND billing:full");
  const refund = { action: "cancel", refund: true };
  const decline = { action: "decline", refund: true };
  for (const [store, billing, ok] of [
    ["edit", "full", false], ["full", "none", false], ["full", "view", false], ["full", "full", true], ["view", "full", false],
  ] as const) {
    const perms = withStore(store, { billing });
    for (const [name, body] of [["cancel", refund], ["decline", decline]] as const) {
      const o = await call(BOOKING_ID, "POST", staff(perms), perms, body, { id: "b1" });
      check(`${name}+refund with store:${store} billing:${billing} → ${ok ? "allowed" : "403"}`, ok ? !o.blocked : o.status === 403, why(o));
    }
  }
  {
    const perms = withStore("full", { finances: "full" });
    const o = await call(BOOKING_ID, "POST", staff(perms), perms, refund, { id: "b1" });
    check("finances:full no longer stands in for billing on a refund → 403", o.status === 403, why(o));
  }

  // ── 3. Owners are never blocked ──────────────────────────────────────────
  section("an OWNER is never blocked");
  for (const [label, mod, verb, body, params] of ROUTES) {
    const o = await call(mod, verb, owner(), null, body, params);
    check(`OWNER: ${label}`, !o.blocked, why(o));
  }
  check("OWNER: refund", !(await call(BOOKING_ID, "POST", owner(), null, refund, { id: "b1" })).blocked);

  // Members and signed-out callers.
  section("members and signed-out callers");
  for (const [label, mod, verb, body, params] of ROUTES) {
    check(`MEMBER: ${label} → 403`, (await call(mod, verb, member(), null, body, params)).status === 403);
    check(`no session: ${label} → 401`, (await call(mod, verb, null, null, body, params)).status === 401);
  }

  // ── 4. store:none can't create, sell or change stock ─────────────────────
  section("store:none can't create, sell or change stock — even with finances:full and events:full");
  {
    const perms = { ...SAL, finances: "full", events: "full", store: "none" };
    check("store:none + finances:full: create → 403", (await call(PRODUCTS, "POST", staff(perms), perms)).status === 403);
    check("store:none + finances:full: sell → 403", (await call(SELL, "POST", staff(perms), perms, { manualSale: true }, { id: "p1" })).status === 403);
    check("store:none + finances:full: stock → 403", (await call(STOCK, "PATCH", staff(perms), perms, { delta: 1 }, { id: "p1" })).status === 403);
    check("store:none: list → 403", (await call(PRODUCTS, "GET", staff(perms), perms)).status === 403);
  }

  // ── 5. Live: a change applies without a re-login ─────────────────────────
  section("store is read live");
  {
    const token = withStore("full"), live = withStore("none");
    check("token says store:full, database says none → 403", (await call(PRODUCTS, "POST", staff(token), live)).status === 403);
    check("token says none, database says edit → allowed", !(await call(PRODUCTS, "POST", staff(live), withStore("edit"))).blocked);
  }

  // ── 6. Sal, exactly ──────────────────────────────────────────────────────
  section("Sal (Events full, Finances view, no store key) → store:edit");
  check("Sal resolves to store:edit", resolvePermissions(SAL).store === "edit");
  check("Sal can save a new product", !(await call(PRODUCTS, "POST", staff(SAL), SAL)).blocked);
  check("Sal can edit a product", !(await call(PRODUCT_ID, "PATCH", staff(SAL), SAL, { name: "x" }, { id: "p1" })).blocked);
  check("Sal can sell", !(await call(SELL, "POST", staff(SAL), SAL, { manualSale: true }, { id: "p1" })).blocked);
  check("Sal can change stock", !(await call(STOCK, "PATCH", staff(SAL), SAL, { delta: 1 }, { id: "p1" })).blocked);
  check("Sal can still see inventory (finances:view used to grant it)", !(await call(INVENTORY, "GET", staff(SAL), SAL)).blocked);
  check("Sal keeps booking approve (Events full allowed it before)", !(await call(BOOKING_ID, "POST", staff(SAL), SAL, { action: "approve" }, { id: "b1" })).blocked);
  check("Sal keeps + Add booking", !(await call(BOOKINGS, "POST", staff(SAL), SAL)).blocked);
  check("Sal can't delete a product until the owner sets store:full", (await call(PRODUCT_ID, "DELETE", staff(SAL), SAL, undefined, { id: "p1" })).status === 403);
  check("Sal can't archive a product until the owner sets store:full", (await call(PRODUCT_ID, "PATCH", staff(SAL), SAL, { active: false }, { id: "p1" })).status === 403);
  check("Sal can't refund (store:edit)", (await call(BOOKING_ID, "POST", staff(SAL), SAL, refund, { id: "b1" })).status === 403);
  check("a PATCH that sends active unchanged is not archiving", !(await call(PRODUCT_ID, "PATCH", staff(SAL), SAL, { active: true, name: "x" }, { id: "p1" })).blocked);

  // ── 7. The fallback for every finances × events combination ──────────────
  section("fallback: every finances × events combination, no store key saved");
  const FIN = ["none", "view", "edit", "full"] as const;
  const EVT = ["none", "view", "edit", "full"] as const;
  const expected = (f: string, e: string) =>
    f === "full" || f === "edit" ? "full" : e === "full" ? "edit" : f === "view" || e !== "none" ? "view" : "none";
  for (const f of FIN) for (const e of EVT) {
    const got = resolvePermissions({ finances: f, events: e }).store;
    check(`finances:${f} events:${e} → store:${expected(f, e)}`, got === expected(f, e), `got ${got}`);
    check(`deriveStoreLevel agrees for finances:${f} events:${e}`, deriveStoreLevel({ finances: f, events: e }) === expected(f, e));
  }
  check("events:edit (not full) → store:view", resolvePermissions({ finances: "none", events: "edit" }).store === "view");
  check("missing events and finances read as the defaults (events:view) → store:view", resolvePermissions({}).store === "view");
  check("null permissions → store:view (defaults)", resolvePermissions(null).store === "view");
  check("an explicit store always wins over the fallback", resolvePermissions({ finances: "full", store: "none" }).store === "none");
  check("an explicit store:full on a finances:none profile is kept", resolvePermissions({ finances: "none", events: "none", store: "full" }).store === "full");
  check("a junk store value falls back to the derived level", resolvePermissions({ events: "full", store: "boss" }).store === "edit");
  check("DEFAULT_PERMISSIONS (new invites) carry store:view, same as derived", DEFAULT_PERMISSIONS.store === "view" && deriveStoreLevel(DEFAULT_PERMISSIONS) === "view");

  // Production staff as read 2026-11-30 (names omitted — levels only).
  section("current production staff shapes");
  check("events:full fin:view billing:full (×3: Sal, Justin, Vincent) → edit", resolvePermissions({ events: "full", finances: "view", billing: "full" }).store === "edit");
  check("events:view fin:none (×6 coaches) → view", resolvePermissions({ events: "view", finances: "none", billing: "none" }).store === "view");
  check("events:view fin:none billing unset → view", resolvePermissions({ events: "view", finances: "none" }).store === "view");

  // ── 8. Editor ────────────────────────────────────────────────────────────
  section("staff editor");
  const row = PERMISSION_CATALOG.find((c) => c.key === "store");
  check("catalog has Store & products", row?.label === "Store & products");
  check("…with none/view/edit/full", JSON.stringify(row?.levels) === JSON.stringify(["none", "view", "edit", "full"]));
  check("…and the promised description", row?.description === "Add and edit products, stock, and sell at the front desk");
  check("Events no longer says it covers products", !/product/i.test(PERMISSION_CATALOG.find((c) => c.key === "events")!.description));
  check("Finances is unchanged (none/view/full)", JSON.stringify(PERMISSION_CATALOG.find((c) => c.key === "finances")!.levels) === JSON.stringify(["none", "view", "full"]));
  {
    const draft = accessDraftFromStaff({ permissions: resolvePermissions(SAL), messagesSubScopes: null, billingSubScopes: null });
    check("Sal's row is pre-filled with his effective level (edit)", draft.levels.store === "edit");
    const payload = accessPayload(draft);
    check("saving stores store explicitly", payload.store === "edit");
    check("…and the saved blob resolves to the same level", resolvePermissions(payload).store === "edit");
  }

  // ── 9. Screens and nav agree with the server ─────────────────────────────
  section("canStore (screens) and nav");
  for (const lvl of LEVELS) for (const action of Object.keys(STORE_ACTION_LEVEL) as (keyof typeof STORE_ACTION_LEVEL)[]) {
    const perms = withStore(lvl, { billing: "full" });
    const expect = RANK[lvl] >= RANK[STORE_ACTION_LEVEL[action]];
    check(`canStore store:${lvl} ${action} = ${expect}`, canStore("STAFF", perms, action) === expect);
  }
  check("canStore refund needs billing too", !canStore("STAFF", withStore("full"), "refund"));
  check("canStore: OWNER can do everything", (Object.keys(STORE_ACTION_LEVEL) as (keyof typeof STORE_ACTION_LEVEL)[]).every((a) => canStore("OWNER", null, a)));
  check("canStore: MEMBER can do nothing", !canStore("MEMBER", withStore("full"), "list"));
  check("nav: /dashboard/products hidden at store:none", !canAccessPath("STAFF", withStore("none"), "/dashboard/products"));
  check("nav: /dashboard/products/inventory open at store:view", canAccessPath("STAFF", withStore("view"), "/dashboard/products/inventory"));
  check("nav: products open with store:view even when events:none", canAccessPath("STAFF", withStore("view", { events: "none" }), "/dashboard/products/bookings"));
  check("nav: old /dashboard/purchase-options/products follows store too", canAccessPath("STAFF", withStore("view"), "/dashboard/purchase-options/products"));

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) {
    console.error("\nFailures:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
