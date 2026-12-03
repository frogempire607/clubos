// EmailBlock[] ⇄ editor document (Tiptap / ProseMirror JSON).
//
// The canvas editor edits ONE continuous document. What we store, send and
// render is still the typed EmailBlock[] (lib/emailBlocks.ts) — the renderer,
// the drafts, the templates and every email already sent depend on it. This
// file is the only bridge between the two, and it is pure: no Tiptap import,
// no DOM, so it runs in the browser, on the server and in tests alike.
//
// The contract (scripts/email-doc-tests.ts):
//   blocksFromDoc(docFromBlocks(b)) deep-equals b for every block the editor
//   can represent — every block type, every optional key present or absent.
//   The one normalisation: a run flag stored as `false` comes back absent
//   (they render identically; the old composer never wrote `false`).
//
// Anything the editor cannot represent is NOT dropped and NOT "fixed": it
// becomes an `emailLocked` node that carries the original block verbatim and
// writes it back verbatim. It can be moved and deleted; it cannot be edited.

import type {
  EmailAlign,
  EmailBlock,
  InlineRun,
} from "@/lib/emailBlocks";

// ── Document JSON (the subset of ProseMirror JSON we produce and read) ──────

export interface DocMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface DocNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocNode[];
  marks?: DocMark[];
  text?: string;
}

// Node / mark names — shared with lib/emailEditorExtensions.ts so the two
// can never drift apart.
export const N = {
  doc: "doc",
  paragraph: "paragraph",
  heading: "heading",
  text: "text",
  hardBreak: "hardBreak",
  bulletList: "bulletList",
  orderedList: "orderedList",
  listItem: "listItem",
  blockquote: "blockquote",
  divider: "horizontalRule",
  button: "emailButton",
  image: "emailImage",
  spacer: "emailSpacer",
  contact: "emailContact",
  logo: "emailLogo",
  locked: "emailLocked",
} as const;
export const M = {
  bold: "bold",
  italic: "italic",
  underline: "underline",
  link: "link",
  color: "textColor",
} as const;

// ── What the editor can represent ───────────────────────────────────────────

const ALIGNS = new Set(["left", "center", "right"]);
const BUTTON_COLORS = new Set(["brand", "charcoal", "lime", "orange"]);
const CONTACT_FIELDS = new Set(["name", "email", "phone", "address", "website"]);
const HEX = /^#[0-9a-fA-F]{6}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);

function onlyKeys(o: Obj, allowed: string[]): boolean {
  return Object.keys(o).every((k) => allowed.includes(k));
}
function optAlign(o: Obj): boolean {
  return !("align" in o) || (typeof o.align === "string" && ALIGNS.has(o.align));
}
function isRun(r: unknown): r is InlineRun {
  if (!isObj(r)) return false;
  if (typeof r.text !== "string") return false;
  for (const f of ["bold", "italic", "underline"]) {
    if (f in r && typeof r[f] !== "boolean") return false;
  }
  if ("color" in r && !(typeof r.color === "string" && HEX.test(r.color))) return false;
  if (r.kind === "text") return onlyKeys(r, ["kind", "text", "bold", "italic", "underline", "color"]);
  if (r.kind === "link") {
    return typeof r.href === "string" && onlyKeys(r, ["kind", "text", "href", "bold", "italic", "underline", "color"]);
  }
  return false;
}
const isRuns = (v: unknown): v is InlineRun[] => Array.isArray(v) && v.every(isRun);

function validIndents(indents: unknown, length: number): boolean {
  if (!Array.isArray(indents) || indents.length !== length) return false;
  let prev = -1;
  for (const d of indents) {
    if (!Number.isInteger(d) || d < 0 || d > prev + 1) return false;
    prev = d;
  }
  return true;
}

/** True when the editor can show and edit this block without losing anything. */
export function isRepresentable(b: unknown): b is EmailBlock {
  if (!isObj(b)) return false;
  switch (b.type) {
    case "heading":
      return onlyKeys(b, ["type", "level", "text", "align"]) && [1, 2, 3].includes(b.level as number) &&
        typeof b.text === "string" && optAlign(b);
    case "paragraph":
    case "quote":
      return onlyKeys(b, ["type", "runs", "align"]) && isRuns(b.runs) && optAlign(b);
    case "list":
      return onlyKeys(b, ["type", "style", "items", "indents"]) &&
        (b.style === "bulleted" || b.style === "numbered") &&
        Array.isArray(b.items) && b.items.length > 0 && b.items.every(isRuns) &&
        (!("indents" in b) || validIndents(b.indents, (b.items as unknown[]).length));
    case "button":
      return onlyKeys(b, ["type", "text", "href", "align", "color"]) && typeof b.text === "string" &&
        typeof b.href === "string" && optAlign(b) &&
        (!("color" in b) || (typeof b.color === "string" && BUTTON_COLORS.has(b.color)));
    case "image":
      return onlyKeys(b, ["type", "src", "alt", "width", "align", "href"]) && typeof b.src === "string" &&
        typeof b.alt === "string" && (!("width" in b) || isNum(b.width)) && optAlign(b) &&
        (!("href" in b) || typeof b.href === "string");
    case "divider":
      return onlyKeys(b, ["type"]);
    case "spacer":
      return onlyKeys(b, ["type", "height"]) && (!("height" in b) || isNum(b.height));
    case "contact":
      return onlyKeys(b, ["type", "fields"]) && Array.isArray(b.fields) &&
        b.fields.every((f) => typeof f === "string" && CONTACT_FIELDS.has(f));
    case "logo":
      return onlyKeys(b, ["type", "align", "width", "height"]) && optAlign(b) &&
        (!("width" in b) || isNum(b.width)) && (!("height" in b) || isNum(b.height));
    default:
      return false;
  }
}

// ── Blocks → document ───────────────────────────────────────────────────────

function runMarks(r: InlineRun): DocMark[] | undefined {
  const marks: DocMark[] = [];
  if (r.bold) marks.push({ type: M.bold });
  if (r.italic) marks.push({ type: M.italic });
  if (r.underline) marks.push({ type: M.underline });
  if (r.kind === "link") marks.push({ type: M.link, attrs: { href: r.href } });
  if (r.color) marks.push({ type: M.color, attrs: { color: r.color } });
  return marks.length ? marks : undefined;
}

/** Inline runs → text + hardBreak nodes. "\n" in a run is a line break. */
export function runsToInline(runs: InlineRun[]): DocNode[] {
  const out: DocNode[] = [];
  for (const r of runs) {
    const marks = runMarks(r);
    const parts = r.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) out.push(marks ? { type: N.hardBreak, marks } : { type: N.hardBreak });
      if (part) out.push(marks ? { type: N.text, text: part, marks } : { type: N.text, text: part });
    });
  }
  return out;
}

const alignAttr = (a: EmailAlign | undefined) => ({ textAlign: a ?? null });
const withContent = (node: DocNode, content: DocNode[]) => (content.length ? { ...node, content } : node);

function paragraphNode(runs: InlineRun[], align?: EmailAlign): DocNode {
  return withContent({ type: N.paragraph, attrs: alignAttr(align) }, runsToInline(runs));
}

function listNode(style: "bulleted" | "numbered", items: InlineRun[][], indents?: number[]): DocNode {
  const type = style === "numbered" ? N.orderedList : N.bulletList;
  const depths = items.map((_, i) => indents?.[i] ?? 0);
  // Build the nesting: a deeper run of items is a list inside the previous item.
  function build(start: number, depth: number): [DocNode, number] {
    const lis: DocNode[] = [];
    let i = start;
    while (i < items.length && depths[i] >= depth) {
      if (depths[i] === depth || lis.length === 0) {
        lis.push({ type: N.listItem, content: [paragraphNode(items[i])] });
        i++;
      } else {
        const [sub, next] = build(i, depth + 1);
        lis[lis.length - 1].content!.push(sub);
        i = next;
      }
    }
    return [{ type, content: lis }, i];
  }
  return build(0, 0)[0];
}

const nullable = (v: unknown) => (v === undefined ? null : v);

export function blockToNode(b: EmailBlock): DocNode {
  if (!isRepresentable(b)) return { type: N.locked, attrs: { block: JSON.parse(JSON.stringify(b ?? null)) } };
  switch (b.type) {
    case "heading":
      return withContent({ type: N.heading, attrs: { level: b.level, ...alignAttr(b.align) } },
        b.text ? [{ type: N.text, text: b.text }] : []);
    case "paragraph":
      return paragraphNode(b.runs, b.align);
    case "quote":
      return { type: N.blockquote, attrs: alignAttr(b.align), content: [paragraphNode(b.runs)] };
    case "list":
      return listNode(b.style, b.items, b.indents);
    case "button":
      return { type: N.button, attrs: { text: b.text, href: b.href, align: nullable(b.align), color: nullable(b.color) } };
    case "image":
      return { type: N.image, attrs: { src: b.src, alt: b.alt, width: nullable(b.width), align: nullable(b.align), href: nullable(b.href) } };
    case "divider":
      return { type: N.divider };
    case "spacer":
      return { type: N.spacer, attrs: { height: nullable(b.height) } };
    case "contact":
      return { type: N.contact, attrs: { fields: [...b.fields] } };
    case "logo":
      return { type: N.logo, attrs: { align: nullable(b.align), width: nullable(b.width), height: nullable(b.height) } };
  }
}

export function docFromBlocks(blocks: unknown): DocNode {
  const list = Array.isArray(blocks) ? (blocks as EmailBlock[]) : [];
  const content = list.map(blockToNode);
  return { type: N.doc, content: content.length ? content : [{ type: N.paragraph, attrs: { textAlign: null } }] };
}

// ── Document → blocks ───────────────────────────────────────────────────────

function sameStyle(a: InlineRun, b: InlineRun): boolean {
  return a.kind === b.kind && a.bold === b.bold && a.italic === b.italic && a.underline === b.underline &&
    a.color === b.color && (a.kind !== "link" || (b.kind === "link" && a.href === b.href));
}

/** Merge neighbours with identical formatting; drop empty runs. */
export function consolidateRuns(runs: InlineRun[]): InlineRun[] {
  const out: InlineRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = out[out.length - 1];
    if (last && sameStyle(last, r)) last.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

function runFrom(text: string, marks: DocMark[] | undefined): InlineRun {
  const has = (t: string) => marks?.find((m) => m.type === t);
  const link = has(M.link);
  const color = has(M.color)?.attrs?.color;
  const run: InlineRun = link
    ? { kind: "link", text, href: String(link.attrs?.href ?? "") }
    : { kind: "text", text };
  if (has(M.bold)) run.bold = true;
  if (has(M.italic)) run.italic = true;
  if (has(M.underline)) run.underline = true;
  if (typeof color === "string" && HEX.test(color)) run.color = color;
  return run;
}

/** Inline content of one textblock → runs (unconsolidated). */
function inlineToRuns(nodes: DocNode[] | undefined): InlineRun[] {
  const runs: InlineRun[] = [];
  for (const n of nodes ?? []) {
    if (n.type === N.text && n.text) runs.push(runFrom(n.text, n.marks));
    else if (n.type === N.hardBreak) runs.push(runFrom("\n", n.marks));
    else if (n.content) runs.push(...inlineToRuns(n.content)); // never expected; keep the text
  }
  return runs;
}

/** Several paragraphs flattened into one run list, joined by line breaks. */
function paragraphsToRuns(nodes: DocNode[]): InlineRun[] {
  const runs: InlineRun[] = [];
  nodes.forEach((p, i) => {
    if (i > 0) runs.push({ kind: "text", text: "\n" });
    runs.push(...inlineToRuns(p.content));
  });
  return consolidateRuns(runs);
}

function textOf(n: DocNode): string {
  if (n.type === N.text) return n.text ?? "";
  if (n.type === N.hardBreak) return "\n";
  return (n.content ?? []).map(textOf).join("");
}

function readAlign(attrs: Record<string, unknown> | undefined): EmailAlign | undefined {
  const a = attrs?.textAlign ?? attrs?.align;
  return typeof a === "string" && ALIGNS.has(a) ? (a as EmailAlign) : undefined;
}

function put<T extends object>(obj: T, key: string, v: unknown): T {
  if (v !== null && v !== undefined) (obj as Record<string, unknown>)[key] = v;
  return obj;
}

function listFromNode(node: DocNode): EmailBlock {
  const style = node.type === N.orderedList ? "numbered" : "bulleted";
  const items: InlineRun[][] = [];
  const indents: number[] = [];
  const walk = (list: DocNode, depth: number) => {
    for (const li of list.content ?? []) {
      const paras = (li.content ?? []).filter((c) => c.type !== N.bulletList && c.type !== N.orderedList);
      items.push(paragraphsToRuns(paras));
      indents.push(depth);
      for (const c of li.content ?? []) {
        if (c.type === N.bulletList || c.type === N.orderedList) walk(c, depth + 1);
      }
    }
  };
  walk(node, 0);
  const block: EmailBlock = { type: "list", style, items };
  if (indents.some((d) => d > 0)) block.indents = indents;
  return block;
}

export function nodeToBlock(node: DocNode): EmailBlock {
  const a = node.attrs ?? {};
  switch (node.type) {
    case N.heading: {
      const level = [1, 2, 3].includes(a.level as number) ? (a.level as 1 | 2 | 3) : 2;
      return put({ type: "heading", level, text: textOf(node) } as EmailBlock, "align", readAlign(a));
    }
    case N.paragraph:
      return put({ type: "paragraph", runs: consolidateRuns(inlineToRuns(node.content)) } as EmailBlock, "align", readAlign(a));
    case N.blockquote:
      return put({ type: "quote", runs: paragraphsToRuns((node.content ?? []).filter((c) => c.type === N.paragraph)) } as EmailBlock,
        "align", readAlign(a));
    case N.bulletList:
    case N.orderedList:
      return listFromNode(node);
    case N.button: {
      const b = { type: "button", text: String(a.text ?? ""), href: String(a.href ?? "") } as EmailBlock;
      put(b, "align", a.align);
      return put(b, "color", a.color);
    }
    case N.image: {
      const b = { type: "image", src: String(a.src ?? ""), alt: String(a.alt ?? "") } as EmailBlock;
      put(b, "width", a.width);
      put(b, "align", a.align);
      return put(b, "href", a.href);
    }
    case N.divider:
      return { type: "divider" };
    case N.spacer:
      return put({ type: "spacer" } as EmailBlock, "height", a.height);
    case N.contact:
      return { type: "contact", fields: Array.isArray(a.fields) ? ([...a.fields] as never) : [] };
    case N.logo: {
      const b = { type: "logo" } as EmailBlock;
      put(b, "align", a.align);
      put(b, "width", a.width);
      return put(b, "height", a.height);
    }
    case N.locked:
      return JSON.parse(JSON.stringify(a.block ?? null)) as EmailBlock;
    default:
      // A node type the schema should never produce. Keep its words.
      return { type: "paragraph", runs: [{ kind: "text", text: textOf(node) }].filter((r) => r.text) as InlineRun[] };
  }
}

/** The editor's document → stored blocks. A lone empty paragraph is an empty body. */
export function blocksFromDoc(doc: DocNode | null | undefined): EmailBlock[] {
  const content = doc?.content ?? [];
  if (
    content.length === 1 && content[0].type === N.paragraph &&
    !(content[0].content?.length) && !readAlign(content[0].attrs)
  ) return [];
  return content.map(nodeToBlock);
}

/**
 * Comparable form of a block list: `false` run flags dropped (the one shape
 * difference a round trip may make) and object keys sorted (key order in
 * stored JSON is incidental — Postgres jsonb reorders it anyway).
 */
export function normalizeBlocksForCompare(blocks: unknown): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObj(v)) return v;
    const out: Obj = {};
    for (const k of Object.keys(v).sort()) {
      if ((v.kind === "text" || v.kind === "link") && ["bold", "italic", "underline"].includes(k) && v[k] === false) continue;
      out[k] = walk(v[k]);
    }
    return out;
  };
  return walk(JSON.parse(JSON.stringify(blocks ?? null)));
}
