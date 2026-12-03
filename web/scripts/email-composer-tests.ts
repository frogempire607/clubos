/**
 * The composer around the canvas editor.
 *
 *   npx tsx --tsconfig scripts/tsconfig.render.json scripts/email-composer-tests.ts
 *
 * §1 the image-setting notice: staff never see the setting's name; the
 *    owner gets the exact steps; the API's 503 says the same
 * §2 the link box accepts what people actually type
 * §3 the insert menu ("/" and "+"): filtering, and every item inserts a
 *    node the schema accepts and that saves as a valid stored block
 * §4 the composer renders: one continuous editor, no per-block up / down /
 *    trash controls, the stored body comes back unchanged, the preview asks
 *    the real renderer, and "Insert" opens the menu
 *
 * jsdom; fetch is stubbed — no network, no database.
 */
import { JSDOM } from "jsdom";
import { readFileSync } from "fs";
import { join } from "path";

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "https://athletix-os.com/", pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const k of ["window", "document", "HTMLElement", "Node", "Element", "KeyboardEvent", "MouseEvent", "Event", "ClipboardEvent", "DragEvent", "MutationObserver", "getComputedStyle", "DOMParser", "Text", "Range", "HTMLIFrameElement", "localStorage"]) {
  g[k] = (dom.window as unknown as Record<string, unknown>)[k];
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0);
g.cancelAnimationFrame = (id: number) => clearTimeout(id);
g.IS_REACT_ACT_ENVIRONMENT = true;
(dom.window.Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
(dom.window.Range.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
(dom.window.Range.prototype as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
(dom.window.document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

// Every request the composer makes is recorded and answered here.
const calls: Array<{ url: string; body: unknown }> = [];
let imageConfigured = true;
const fetchStub = async (input: unknown, init?: { body?: unknown }) => {
  const url = String(input);
  let body: unknown = null;
  try { body = init?.body ? JSON.parse(String(init.body)) : null; } catch { body = init?.body; }
  calls.push({ url, body });
  const json = (o: unknown, status = 200) => ({ ok: status < 300, status, json: async () => o });
  if (url.startsWith("/api/club/info")) return json({ logoUrl: null, contactEmail: "club@example.com" });
  if (url === "/api/emails/image-url") return json({ configured: imageConfigured, canConfigure: false, message: imageConfigured ? null : "Images need one setting turned on — ask the account owner.", steps: null });
  if (url === "/api/emails/preview") return json({ html: "<html><body><p>rendered by the real renderer</p></body></html>" });
  return json({ error: "unexpected" }, 404);
};
g.fetch = fetchStub;
(dom.window as unknown as { fetch: unknown }).fetch = fetchStub;

let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // One module system for the whole editor stack (see email-editor-tests.ts).
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { imageSetupStatus, IMAGE_SETUP_STAFF_MESSAGE } = require("../lib/emailImageSetup") as typeof import("../lib/emailImageSetup");
  const { normalizeHref } = require("../components/emails/EmailCanvasEditor") as typeof import("../components/emails/EmailCanvasEditor");
  const { INSERT_ITEMS, filterInsertItems } = require("../lib/emailInsertMenu") as typeof import("../lib/emailInsertMenu");
  const { buildEmailExtensions } = require("../lib/emailEditorExtensions") as typeof import("../lib/emailEditorExtensions");
  const { getSchema } = require("@tiptap/core") as typeof import("@tiptap/core");
  const { nodeToBlock } = require("../lib/emailDoc") as typeof import("../lib/emailDoc");
  const { validateEmailBlocks } = require("../lib/emailBlocks") as typeof import("../lib/emailBlocks");
  const React = require("react") as typeof import("react");
  const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");
  const { default: EmailComposer } = require("../components/EmailComposer") as typeof import("../components/EmailComposer");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const { act } = React;

  console.log("\n§1 the image-setting notice");
  const staff = imageSetupStatus(false, "STAFF");
  const owner = imageSetupStatus(false, "OWNER");
  const nameIn = (s: unknown) => JSON.stringify(s).includes("EMAIL_IMAGE_SECRET");
  check("staff get one plain sentence", staff.message === IMAGE_SETUP_STAFF_MESSAGE && staff.steps === null);
  check("staff never see the setting's name", !nameIn(staff));
  check("the owner gets the exact steps, setting name included", owner.canConfigure && !!owner.steps?.length && nameIn(owner));
  check("configured → no notice for anyone", imageSetupStatus(true, "STAFF").message === null && imageSetupStatus(true, "OWNER").steps === null);
  const route = readFileSync(join(__dirname, "..", "app", "api", "emails", "image-url", "route.ts"), "utf8");
  const quoted = route.split("\n").filter((l) => !/^\s*\/\//.test(l) && /["'`][^"'`]*EMAIL_IMAGE_SECRET/.test(l));
  check("the image-url route no longer puts the setting's name in a response", quoted.length === 0, quoted.join(" | "));
  check("…and answers from imageSetupStatus by role", /imageSetupStatus\(false, session\.user\.role\)/.test(route) && /export async function GET/.test(route));

  console.log("\n§2 the link box");
  const cases: Array<[string, string | null]> = [
    ["https://example.com/a?b=1", "https://example.com/a?b=1"],
    ["example.com", "https://example.com"],
    ["www.club.org/events", "https://www.club.org/events"],
    ["coach@example.com", "mailto:coach@example.com"],
    ["mailto:a@b.co", "mailto:a@b.co"],
    ["tel:+15551234", "tel:+15551234"],
    ["{{registration_link}}", "{{registration_link}}"],
    ["", null],
    ["not a link", null],
    ["javascript:alert(1)", null],
  ];
  for (const [input, want] of cases) check(`${JSON.stringify(input)} → ${JSON.stringify(want)}`, normalizeHref(input) === want, String(normalizeHref(input)));

  console.log("\n§3 the insert menu");
  check("an empty query lists everything", filterInsertItems("").length === INSERT_ITEMS.length);
  check("\"/image\" finds Image first", filterInsertItems("image")[0]?.id === "image");
  check("\"/but\" finds Button", filterInsertItems("but")[0]?.id === "button");
  check("\"/h\" finds the headings", ["h1", "h2", "h3"].every((id) => filterInsertItems("h").some((i) => i.id === id)));
  check("\"/name\" finds the personal field", filterInsertItems("name").some((i) => i.id === "field"));
  check("nonsense finds nothing", filterInsertItems("zzzq").length === 0);
  check("the spec's list is all there", ["h1", "bullet", "numbered", "image", "button", "divider", "spacer", "quote", "field"].every((id) => INSERT_ITEMS.some((i) => i.id === id)));
  const schema = getSchema(buildEmailExtensions());
  for (const it of INSERT_ITEMS.filter((i) => i.node)) {
    let ok = false; let detail = "";
    try {
      const node = schema.nodeFromJSON(it.node);
      node.check();
      const block = nodeToBlock(node.toJSON());
      // An empty heading or list is what the menu inserts; give it text the
      // way a person would, then it must be a valid stored block.
      const filled = JSON.parse(JSON.stringify(block).replace(/"runs":\[\]/g, '"runs":[{"kind":"text","text":"x"}]').replace(/"text":""/g, '"text":"x"'));
      const v = validateEmailBlocks([filled]);
      ok = v.ok;
      detail = v.ok ? "" : JSON.stringify(v.errors);
    } catch (e) { detail = String(e); }
    check(`${it.label} inserts a node the editor accepts and saves as a valid block`, ok, detail);
  }

  console.log("\n§4 the composer renders");
  const blocks = [
    { type: "heading", level: 1, text: "Hi {{member_first_name}}," },
    { type: "paragraph", runs: [{ kind: "text", text: "Practice is " }, { kind: "text", text: "canceled", bold: true }] },
    { type: "button", text: "Register", href: "https://example.com" },
    { type: "twoColumn", left: [], right: [] },
  ];
  const root = createRoot(dom.window.document.getElementById("root")!);
  const changes: unknown[] = [];
  await act(async () => {
    root.render(React.createElement(EmailComposer, {
      initialSubject: "Tonight",
      initialBlocks: blocks as never,
      onChange: (s: { blocks: unknown }) => { changes.push(s.blocks); },
    }));
  });
  await act(async () => { await tick(250); });
  const doc = dom.window.document;
  const buttons = () => Array.from(doc.querySelectorAll("button")) as unknown as HTMLButtonElement[];
  const editors = doc.querySelectorAll(".ProseMirror");
  check("one continuous editor", editors.length === 1, `found ${editors.length}`);
  const text = editors[0]?.textContent ?? "";
  check("the body's text is in it", text.includes("Hi {{member_first_name}},") && text.includes("canceled"));
  check("the bold run is bold", !!editors[0]?.querySelector("strong"));
  check("the button shows as a button", text.includes("Register"));
  check("the unknown block shows as kept-as-it-was", text.includes("Kept as it was (twoColumn)"));
  const labels = buttons().map((b) => b.getAttribute("aria-label") ?? "");
  check("no per-block Move up / Move down / Remove buttons", !labels.some((l) => /^(Move up|Move down|Remove block)$/.test(l)), labels.join(","));
  check("asked once whether images can be embedded", calls.filter((c) => c.url === "/api/emails/image-url").length === 1);
  const last = changes[changes.length - 1];
  check("nothing changed by just opening it", changes.length === 0 || JSON.stringify(last) === JSON.stringify(blocks), JSON.stringify(last));

  const phone = buttons().find((b) => b.textContent?.trim() === "Phone")!;
  await act(async () => { phone.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await act(async () => { await tick(650); });
  const previewCall = calls.find((c) => c.url === "/api/emails/preview");
  check("the Phone preview asks the real renderer with the current body", !!previewCall && JSON.stringify((previewCall.body as { blocks: unknown }).blocks) === JSON.stringify(blocks), JSON.stringify(previewCall?.body));
  const frame = doc.querySelector("iframe[title='Email preview']") as HTMLIFrameElement | null;
  check("…and shows its HTML at phone width", !!frame && /rendered by the real renderer/.test(frame.getAttribute("srcdoc") ?? "") && /375px/.test((frame.parentElement as HTMLElement).getAttribute("style") ?? ""));

  // Cmd/Ctrl+K in the editor opens the link box and is marked handled, so
  // the dashboard search (which also listens for ⌘K) leaves it alone.
  const isMac = /Mac|iP(hone|[oa]d)/.test(dom.window.navigator.platform ?? "");
  const pm = doc.querySelector(".ProseMirror") as unknown as HTMLElement;
  let searchJumped = false;
  const searchRule = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !e.defaultPrevented) searchJumped = true; };
  dom.window.addEventListener("keydown", searchRule as unknown as EventListener);
  const kEv = new dom.window.KeyboardEvent("keydown", { key: "k", metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true });
  await act(async () => { pm.dispatchEvent(kEv); });
  dom.window.removeEventListener("keydown", searchRule as unknown as EventListener);
  check("Cmd/Ctrl+K in the message opens the link box", !!doc.querySelector("input[aria-label='Link address']"));
  check("…and is marked handled, so the dashboard search doesn't take it", kEv.defaultPrevented && !searchJumped);
  const gs = readFileSync(join(__dirname, "..", "components", "GlobalSearch.tsx"), "utf8");
  check("the dashboard search skips a ⌘K that was already handled", /=== "k" && !e\.defaultPrevented/.test(gs));
  const cancel = buttons().find((b) => b.textContent?.trim() === "Cancel");
  if (cancel) await act(async () => { cancel.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });

  const insert = buttons().find((b) => b.textContent?.trim() === "Insert")!;
  await act(async () => { insert.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  const menu = doc.querySelector("[role='listbox'][aria-label='Insert']");
  check("\"Insert\" opens the block menu (no keyboard or hover needed)", !!menu && /Image/.test(menu.textContent ?? "") && /Button/.test(menu.textContent ?? ""));

  await act(async () => { root.unmount(); });

  // Opening a composer must not leave a "restored draft" behind, and a body
  // that starts with the logo must not open with the logo's panel showing
  // (both seen in the browser, 2026-12-03).
  dom.window.localStorage.clear();
  const root2 = createRoot(doc.getElementById("root")!);
  await act(async () => {
    root2.render(React.createElement(React.StrictMode, null, React.createElement(EmailComposer, { draftKey: "t-open" })));
  });
  await act(async () => { await tick(700); });
  check("just opening (StrictMode, double effects) saves no draft", dom.window.localStorage.getItem("aox:composer:t-open") === null);
  check("…and shows no Saved badge", !/Saved/.test(doc.body.textContent ?? ""));
  check("the opening logo is not selected (no settings panel)", !doc.querySelector("input[aria-label='Logo width']"));
  await act(async () => { root2.unmount(); });

  console.log(`\n${failed ? "✗" : "✓"} email-composer-tests: ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
