/**
 * The canvas editor's schema and behaviour, in a simulated browser.
 *
 *   npx tsx scripts/email-editor-tests.ts
 *
 * Runs the SAME extension list the composer ships (lib/emailEditorExtensions)
 * in jsdom with @tiptap/core — no React, no network, no database.
 *
 * §1 every stored body loads into the editor and saves back unchanged
 * §2 markdown shortcuts: "- ", "* ", "1. ", "# ", "## ", "> "
 * §3 Tab / Shift+Tab indent list items, and nesting is saved
 * §4 moving a block (Alt+Shift+↑/↓), and undo / redo across moves and deletes
 * §5 pasting and dropping an image file
 * §6 an unknown block survives editing around it, moving and undo
 * §7 "/" menu detection and where a new block lands
 * §8 keyboard formatting: Cmd/Ctrl+B, I, U, K
 */
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body><div id='ed'></div></body></html>", { url: "https://athletix-os.com/", pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
for (const k of ["window", "document", "HTMLElement", "Node", "Element", "KeyboardEvent", "ClipboardEvent", "DragEvent", "MutationObserver", "getComputedStyle", "DOMParser", "Text", "Range"]) {
  g[k] = (dom.window as unknown as Record<string, unknown>)[k];
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0);
g.cancelAnimationFrame = (id: number) => clearTimeout(id);
// jsdom has no layout; ProseMirror asks for rectangles when scrolling.
(dom.window.Element.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
(dom.window.Range.prototype as unknown as { getClientRects: () => unknown[] }).getClientRects = () => [];
(dom.window.Range.prototype as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
(dom.window.document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;

let failed = 0;
function check(label: string, ok: boolean, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${label}${ok || !detail ? "" : `  — ${detail}`}`);
}

async function main() {
  // require(), not import(): tsx runs this file as CommonJS, and the
  // library under test loads Tiptap/ProseMirror through require. A dynamic
  // import() would load the ESM copies alongside — two ProseMirrors, and
  // their plugin keys and Selection classes no longer match.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const { Editor } = require("@tiptap/core") as typeof import("@tiptap/core");
  const { TextSelection, NodeSelection } = require("@tiptap/pm/state") as typeof import("@tiptap/pm/state");
  const { buildEmailExtensions, slashQuery, blockInsertRange, moveBlockTr } = require("../lib/emailEditorExtensions") as typeof import("../lib/emailEditorExtensions");
  const { docFromBlocks, blocksFromDoc, normalizeBlocksForCompare, N } = require("../lib/emailDoc") as typeof import("../lib/emailDoc");
  const { PROD_SHAPES, EDGE_SHAPES } = require("./fixtures/email-block-shapes") as typeof import("./fixtures/email-block-shapes");
  const { STOCK_TEMPLATES } = require("../lib/emailTemplates") as typeof import("../lib/emailTemplates");
  /* eslint-enable @typescript-eslint/no-require-imports */
  type Blocks = import("../lib/emailBlocks").EmailBlock[];

  const pasted: Array<{ files: File[]; pos: number | null }> = [];
  let linkAsked = 0;
  function make(blocks: unknown) {
    const host = document.createElement("div");
    document.body.appendChild(host);
    return new Editor({
      element: host,
      extensions: buildEmailExtensions({
        onImageFiles: (files, pos) => { pasted.push({ files, pos }); },
        onLinkShortcut: () => { linkAsked++; },
      }),
      content: docFromBlocks(blocks) as never,
    });
  }
  const save = (ed: InstanceType<typeof Editor>) => blocksFromDoc(ed.getJSON() as never);
  const same = (a: unknown, b: unknown) => JSON.stringify(normalizeBlocksForCompare(a)) === JSON.stringify(normalizeBlocksForCompare(b));
  // Type text the way a keyboard does, so input rules fire.
  function type(ed: InstanceType<typeof Editor>, text: string) {
    for (const ch of text) {
      const { from, to } = ed.state.selection;
      const handled = ed.view.someProp("handleTextInput", (f) => f(ed.view, from, to, ch, () => ed.state.tr.insertText(ch, from, to)));
      if (!handled) ed.view.dispatch(ed.state.tr.insertText(ch, from, to));
    }
  }
  // "Mod" is Cmd on a Mac and Ctrl elsewhere — ProseMirror decides from
  // navigator.platform, so the test presses whichever one it will listen for.
  const isMac = /Mac|iP(hone|[oa]d)/.test(navigator.platform ?? "");
  function key(ed: InstanceType<typeof Editor>, k: string, mods: { alt?: boolean; shift?: boolean; mod?: boolean } = {}) {
    const ev = new dom.window.KeyboardEvent("keydown", {
      key: k, altKey: !!mods.alt, shiftKey: !!mods.shift, metaKey: !!mods.mod && isMac, ctrlKey: !!mods.mod && !isMac, bubbles: true, cancelable: true,
    });
    return ed.view.someProp("handleKeyDown", (f) => f(ed.view, ev as unknown as KeyboardEvent)) ?? false;
  }
  const blank = () => make([]);
  const topTypes = (ed: InstanceType<typeof Editor>) => (ed.getJSON().content ?? []).map((n) => n.type).join(",");

  console.log("\n§1 every stored body loads and saves back unchanged");
  for (const s of [...PROD_SHAPES, ...EDGE_SHAPES, ...STOCK_TEMPLATES.map((t) => ({ name: `stock: ${t.kind}`, blocks: t.blocks }))]) {
    const ed = make(s.blocks);
    check(s.name, same(save(ed), s.blocks), JSON.stringify(save(ed)).slice(0, 200));
    ed.destroy();
  }

  console.log("\n§2 markdown shortcuts");
  for (const [typed, expect] of [["- ", N.bulletList], ["* ", N.bulletList], ["1. ", N.orderedList], ["# ", N.heading], ["## ", N.heading], ["> ", N.blockquote]] as const) {
    const ed = blank();
    ed.commands.focus("start");
    type(ed, `${typed}Item`);
    const first = ed.getJSON().content?.[0];
    check(`"${typed}" starts ${expect}`, first?.type === expect, JSON.stringify(first));
    ed.destroy();
  }
  {
    const ed = blank();
    type(ed, "## Schedule");
    const b = save(ed)[0] as { type: string; level?: number; text?: string };
    check('"## " saves as a level-2 heading block', b.type === "heading" && b.level === 2 && b.text === "Schedule");
    ed.destroy();
  }
  {
    const ed = blank();
    type(ed, "### Small");
    check('"### " is a level-3 heading', (save(ed)[0] as { level?: number }).level === 3);
    ed.destroy();
  }
  {
    const ed = blank();
    type(ed, "- one");
    ed.commands.enter();
    type(ed, "two");
    const b = save(ed)[0] as { type: string; items: Array<Array<{ text: string }>> };
    check("Enter in a list makes a new item", b.type === "list" && b.items.length === 2 && b.items[1][0].text === "two");
    ed.commands.enter();
    ed.commands.enter();
    type(ed, "after");
    const saved = save(ed);
    check("Enter on an empty item leaves the list for a paragraph", saved.length === 2 && saved[1].type === "paragraph");
    ed.destroy();
  }
  {
    const ed = blank();
    type(ed, "Hello");
    ed.commands.enter();
    type(ed, "World");
    const s = save(ed);
    check("Enter makes a new paragraph", s.length === 2 && s.every((b) => b.type === "paragraph"));
    ed.destroy();
  }

  console.log("\n§3 Tab / Shift+Tab indent list items");
  {
    const ed = blank();
    type(ed, "- a");
    ed.commands.enter();
    type(ed, "b");
    key(ed, "Tab");
    let b = save(ed)[0] as { items: unknown[]; indents?: number[] };
    check("Tab indents the item", JSON.stringify(b.indents) === "[0,1]", JSON.stringify(b));
    ed.commands.enter();
    type(ed, "c");
    b = save(ed)[0] as { items: unknown[]; indents?: number[] };
    check("a new item stays at that depth", JSON.stringify(b.indents) === "[0,1,1]", JSON.stringify(b));
    key(ed, "Tab", { shift: true });
    b = save(ed)[0] as { items: unknown[]; indents?: number[] };
    check("Shift+Tab outdents it", JSON.stringify(b.indents) === "[0,1,0]", JSON.stringify(b));
    const reopened = make(save(ed));
    check("a nested list reopens nested", same(save(reopened), save(ed)));
    ed.destroy(); reopened.destroy();
  }

  console.log("\n§4 moving a block, and undo / redo");
  const three: Blocks = [
    { type: "paragraph", runs: [{ kind: "text", text: "A" }] },
    { type: "list", style: "bulleted", items: [[{ kind: "text", text: "B" }]] },
    { type: "button", text: "C", href: "https://example.com" },
  ];
  {
    const ed = make(three);
    ed.commands.setTextSelection(2); // inside "A"
    check("Alt+Shift+↓ is handled", key(ed, "ArrowDown", { alt: true, shift: true }) === true);
    check("the paragraph moved below the list", topTypes(ed) === `${N.bulletList},${N.paragraph},${N.button}`);
    check("the cursor moved with it", ed.state.selection.$from.parent.textContent === "A");
    key(ed, "ArrowDown", { alt: true, shift: true });
    check("…and below the button", topTypes(ed) === `${N.bulletList},${N.button},${N.paragraph}`);
    check("at the bottom it stops", key(ed, "ArrowDown", { alt: true, shift: true }) === false && topTypes(ed) === `${N.bulletList},${N.button},${N.paragraph}`);
    key(ed, "ArrowUp", { alt: true, shift: true });
    check("Alt+Shift+↑ moves it back up", topTypes(ed) === `${N.bulletList},${N.paragraph},${N.button}`);
    ed.commands.undo();
    check("undo reverses the last move", topTypes(ed) === `${N.bulletList},${N.button},${N.paragraph}`);
    ed.commands.undo();
    ed.commands.undo();
    check("undo all the way restores the original order", same(save(ed), three));
    ed.commands.redo();
    check("redo replays a move", topTypes(ed) === `${N.bulletList},${N.paragraph},${N.button}`);
    ed.destroy();
  }
  {
    const ed = make(three);
    // A selected atom (the button) moves as a node selection.
    const btnPos = ed.state.doc.content.size - ed.state.doc.lastChild!.nodeSize;
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, btnPos)));
    ed.commands.moveBlock(-1);
    check("a selected button moves up and stays selected",
      topTypes(ed) === `${N.paragraph},${N.button},${N.bulletList}` && ed.state.selection instanceof NodeSelection);
    ed.commands.deleteBlockAt(ed.state.selection.from);
    check("deleting it removes it", topTypes(ed) === `${N.paragraph},${N.bulletList}`);
    ed.commands.undo();
    check("undo brings the deleted button back", topTypes(ed) === `${N.paragraph},${N.button},${N.bulletList}`);
    check("moveBlockTr is null at the top edge", (() => {
      ed.commands.setTextSelection(2);
      return moveBlockTr(ed.state, -1) === null;
    })());
    ed.destroy();
  }
  {
    // Drag-and-drop is ProseMirror's own move of a node selection: same
    // transaction shape as above, checked here as delete + insert.
    const ed = make(three);
    const first = ed.state.doc.firstChild!;
    const tr = ed.state.tr.delete(0, first.nodeSize);
    tr.insert(tr.doc.content.size, first);
    ed.view.dispatch(tr);
    check("a dragged block lands where it is dropped", topTypes(ed) === `${N.bulletList},${N.button},${N.paragraph}`);
    ed.commands.undo();
    check("…and undo puts it back", same(save(ed), three));
    ed.destroy();
  }

  console.log("\n§5 pasting and dropping an image");
  {
    const ed = blank();
    pasted.length = 0;
    const png = new dom.window.File(["x"], "team.png", { type: "image/png" }) as unknown as File;
    const txt = new dom.window.File(["x"], "notes.txt", { type: "text/plain" }) as unknown as File;
    const paste = (files: File[]) => {
      const ev = new dom.window.Event("paste") as unknown as ClipboardEvent;
      Object.defineProperty(ev, "clipboardData", { value: { files, getData: () => "", types: ["Files"] } });
      return ed.view.someProp("handlePaste", (f) => f(ed.view, ev, ed.state.doc.slice(0, 0)));
    };
    check("pasting an image file is taken by the editor", paste([png]) === true);
    check("…and handed to the uploader with the file", pasted.length === 1 && pasted[0].files[0].name === "team.png" && pasted[0].pos === null);
    check("pasting a non-image file is left alone", !paste([txt]) && pasted.length === 1);
    const drop = new dom.window.Event("drop") as unknown as DragEvent;
    Object.defineProperty(drop, "dataTransfer", { value: { files: [png], getData: () => "" } });
    Object.defineProperty(drop, "clientX", { value: 0 });
    Object.defineProperty(drop, "clientY", { value: 0 });
    const dropped = ed.view.someProp("handleDrop", (f) => f(ed.view, drop, ed.state.doc.slice(0, 0), false));
    check("dropping an image file is taken by the editor", dropped === true && pasted.length === 2);
    // What the composer does once the upload returns a signed URL:
    const r = blockInsertRange(ed.state, ed.state.selection.from);
    ed.chain().insertContentAt(r, { type: N.image, attrs: { src: "https://example.com/i.png", alt: "" } }).run();
    const s = save(ed);
    check("the uploaded image replaces the empty line it was pasted on",
      s.length === 1 && s[0].type === "image" && (s[0] as { src: string }).src === "https://example.com/i.png");
    ed.destroy();
  }

  console.log("\n§6 an unknown block survives");
  {
    const odd = { type: "twoColumn", left: [{ type: "paragraph", runs: [{ kind: "text", text: "L" }] }], right: [], extra: { nested: [1, 2] } };
    const blocks = [{ type: "paragraph", runs: [{ kind: "text", text: "Intro" }] }, odd, { type: "paragraph", runs: [{ kind: "text", text: "End" }] }];
    const ed = make(blocks);
    check("it opens as a locked block", topTypes(ed) === `${N.paragraph},${N.locked},${N.paragraph}`);
    ed.commands.setTextSelection(ed.state.doc.content.size - 1);
    type(ed, "!");
    let s = save(ed) as unknown[];
    check("editing around it keeps it verbatim", JSON.stringify(s[1]) === JSON.stringify(odd));
    ed.commands.setTextSelection(ed.state.doc.content.size - 1);
    ed.commands.moveBlock(-1);
    s = save(ed) as unknown[];
    check("it can be moved (the paragraph below moved above it)", JSON.stringify(s[2]) === JSON.stringify(odd));
    const lockedPos = ed.state.doc.child(0).nodeSize + ed.state.doc.child(1).nodeSize;
    ed.view.dispatch(ed.state.tr.setSelection(NodeSelection.create(ed.state.doc, lockedPos)));
    ed.commands.deleteBlockAt(lockedPos);
    check("it can be deleted", !(save(ed) as Array<{ type: string }>).some((b) => b.type === "twoColumn"));
    ed.commands.undo();
    check("undo brings it back verbatim", JSON.stringify((save(ed) as unknown[])[2]) === JSON.stringify(odd));
    // Copy/paste of the locked block within the editor keeps its payload.
    const html = ed.getHTML();
    check("its payload travels in copied HTML", html.includes('data-email-node="emailLocked"') && html.includes("twoColumn"));
    ed.destroy();
  }

  console.log("\n§7 the \"/\" menu and where blocks land");
  {
    const ed = blank();
    type(ed, "/");
    check('"/" on an empty line opens the menu', JSON.stringify(slashQuery(ed.state)) === JSON.stringify({ query: "", from: 1, to: 2 }));
    type(ed, "but");
    check("typing filters it", slashQuery(ed.state)?.query === "but");
    const q = slashQuery(ed.state)!;
    ed.commands.deleteRange({ from: q.from, to: q.to });
    ed.commands.insertContentAt(blockInsertRange(ed.state, q.from), { type: N.button, attrs: { text: "Register", href: "https://example.com" } });
    const s = save(ed);
    check("choosing Button replaces the /query line with a button", s.length === 1 && s[0].type === "button" && (s[0] as { text: string }).text === "Register");
    ed.destroy();
    const ed2 = blank();
    type(ed2, "a /b");
    check('"/" in the middle of a sentence does not open it', slashQuery(ed2.state) === null);
    ed2.destroy();
    const ed3 = make([{ type: "paragraph", runs: [{ kind: "text", text: "Keep me" }] }]);
    const at = blockInsertRange(ed3.state, 3);
    check("a block inserted from a non-empty line goes after it", at.from === at.to && at.from === ed3.state.doc.firstChild!.nodeSize);
    ed3.destroy();
  }

  console.log("\n§8 keyboard formatting");
  {
    const ed = make([{ type: "paragraph", runs: [{ kind: "text", text: "word" }] }]);
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, 5)));
    key(ed, "b", { mod: true });
    key(ed, "i", { mod: true });
    key(ed, "u", { mod: true });
    const run = (save(ed)[0] as { runs: Array<Record<string, unknown>> }).runs[0];
    check("Cmd+B, Cmd+I, Cmd+U format the selection", run.bold === true && run.italic === true && run.underline === true, JSON.stringify(run));
    linkAsked = 0;
    check("Cmd+K asks for a link", key(ed, "k", { mod: true }) === true && linkAsked === 1);
    ed.chain().setLink({ href: "https://example.com" }).run();
    const linked = (save(ed)[0] as { runs: Array<Record<string, unknown>> }).runs[0];
    check("…and the link is saved on the run", linked.kind === "link" && linked.href === "https://example.com");
    ed.chain().setMark("textColor", { color: "#DC2626" }).run();
    check("a palette colour is saved on the run", (save(ed)[0] as { runs: Array<Record<string, unknown>> }).runs[0].color === "#DC2626");
    ed.destroy();
  }
  {
    const ed = make([{ type: "heading", level: 1, text: "Title" }]);
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, 1, 6)));
    key(ed, "b", { mod: true });
    check("a heading cannot be bolded (the stored heading has no marks to keep it)",
      JSON.stringify(save(ed)) === JSON.stringify([{ type: "heading", level: 1, text: "Title" }]));
    ed.destroy();
  }

  console.log(`\n${failed ? "✗" : "✓"} email-editor-tests: ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
