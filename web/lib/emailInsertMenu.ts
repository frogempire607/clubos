// The insert menu — the same list behind "/" at the start of a line and the
// "+" in the left margin. Pure: what each item inserts is a ProseMirror
// JSON node, so tests insert exactly what the menu inserts.

import { ATOM_DEFAULTS } from "@/lib/emailEditorExtensions";
import { N, type DocNode } from "@/lib/emailDoc";

export interface InsertItem {
  id: string;
  label: string;
  hint: string;
  keywords: string[];
  /** The node to insert; null for "field", which opens the field list. */
  node: DocNode | null;
  /** Where the cursor goes inside the inserted node (offset from its start); null selects the block. */
  caret: number | null;
}

const p = (): DocNode => ({ type: N.paragraph });
const li = (): DocNode => ({ type: N.listItem, content: [p()] });

export const INSERT_ITEMS: InsertItem[] = [
  { id: "h1", label: "Heading", hint: "Large title", keywords: ["heading", "title", "h1", "#"], node: { type: N.heading, attrs: { level: 1 } }, caret: 1 },
  { id: "h2", label: "Subheading", hint: "Medium title", keywords: ["subheading", "heading", "h2", "##"], node: { type: N.heading, attrs: { level: 2 } }, caret: 1 },
  { id: "h3", label: "Small heading", hint: "Section title", keywords: ["small", "heading", "h3", "###"], node: { type: N.heading, attrs: { level: 3 } }, caret: 1 },
  { id: "bullet", label: "Bulleted list", hint: "• Simple list", keywords: ["bullet", "list", "unordered", "-"], node: { type: N.bulletList, content: [li()] }, caret: 3 },
  { id: "numbered", label: "Numbered list", hint: "1. Steps in order", keywords: ["numbered", "ordered", "list", "1."], node: { type: N.orderedList, content: [li()] }, caret: 3 },
  { id: "quote", label: "Quote", hint: "Set a passage apart", keywords: ["quote", "blockquote", "callout"], node: { type: N.blockquote, content: [p()] }, caret: 2 },
  { id: "image", label: "Image", hint: "Upload a photo", keywords: ["image", "photo", "picture", "img"], node: { type: N.image, attrs: { ...ATOM_DEFAULTS[N.image] } }, caret: null },
  { id: "button", label: "Button", hint: "A link people tap", keywords: ["button", "cta", "link"], node: { type: N.button, attrs: { ...ATOM_DEFAULTS[N.button], text: "Register now" } }, caret: null },
  { id: "divider", label: "Divider", hint: "A thin line", keywords: ["divider", "line", "rule", "hr", "separator"], node: { type: N.divider }, caret: null },
  { id: "spacer", label: "Space", hint: "Blank vertical space", keywords: ["spacer", "space", "gap"], node: { type: N.spacer, attrs: { ...ATOM_DEFAULTS[N.spacer] } }, caret: null },
  { id: "contact", label: "Contact details", hint: "From club settings", keywords: ["contact", "address", "phone", "email", "footer"], node: { type: N.contact, attrs: { fields: [...ATOM_DEFAULTS[N.contact].fields] } }, caret: null },
  { id: "logo", label: "Club logo", hint: "Your logo", keywords: ["logo", "brand"], node: { type: N.logo, attrs: { ...ATOM_DEFAULTS[N.logo], width: 160 } }, caret: null },
  { id: "field", label: "Personal field", hint: "First name, club name…", keywords: ["field", "token", "personal", "name", "merge", "variable"], node: null, caret: null },
];

/** Items matching what was typed after "/" — label or keyword prefix, in menu order. */
export function filterInsertItems(query: string): InsertItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return INSERT_ITEMS;
  return INSERT_ITEMS.filter((it) =>
    it.label.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) ||
    it.label.toLowerCase().startsWith(q) ||
    it.keywords.some((k) => k.startsWith(q)),
  );
}
