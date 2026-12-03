// The canvas editor's schema and behaviour, as Tiptap extensions.
//
// Kept apart from the React component so the SAME schema runs in tests
// (jsdom + @tiptap/core, no React) — markdown shortcuts, moving a block,
// pasting an image and the unknown-block round trip are tested against
// exactly what ships. The React component only adds node views on top
// (`nodeViews` below); it never changes what a node is.
//
// Node names come from lib/emailDoc.ts so the converter and the schema
// cannot drift.

import { Extension, Mark, Node, type AnyExtension, type NodeViewRenderer } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Heading from "@tiptap/extension-heading";
import Blockquote from "@tiptap/extension-blockquote";
import { ListItem } from "@tiptap/extension-list";
import TextAlign from "@tiptap/extension-text-align";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { M, N } from "@/lib/emailDoc";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    emailBlocks: {
      /** Move the top-level block holding the selection up (-1) or down (1). */
      moveBlock: (dir: -1 | 1) => ReturnType;
      /** Delete the top-level block starting at `pos` (its own undo step). */
      deleteBlockAt: (pos: number) => ReturnType;
      /** Copy the top-level block starting at `pos` to just below itself. */
      duplicateBlockAt: (pos: number) => ReturnType;
    };
  }
}

// ── Atom blocks (button, image, spacer, contact, logo, locked) ──────────────

type AttrDefaults = Record<string, unknown>;

function atomBlock(name: string, defaults: AttrDefaults, view?: NodeViewRenderer) {
  return Node.create({
    name,
    group: "block",
    atom: true,
    draggable: true,
    selectable: true,
    addAttributes() {
      return Object.fromEntries(
        Object.entries(defaults).map(([k, d]) => [k, { default: d, rendered: false }]),
      );
    },
    // Copy / paste inside the editor keeps the block: attrs travel as JSON.
    parseHTML() {
      return [{
        tag: `div[data-email-node="${name}"]`,
        getAttrs: (el) => {
          try { return JSON.parse((el as HTMLElement).getAttribute("data-attrs") || "{}"); } catch { return {}; }
        },
      }];
    },
    renderHTML({ node }) {
      return ["div", { "data-email-node": name, "data-attrs": JSON.stringify(node.attrs) }];
    },
    ...(view ? { addNodeView: () => view } : {}),
  });
}

export const ATOM_DEFAULTS = {
  [N.button]: { text: "Button", href: "https://", align: null, color: null },
  [N.image]: { src: "", alt: "", width: null, align: null, href: null },
  [N.spacer]: { height: null },
  [N.contact]: { fields: ["name", "email", "phone"] },
  [N.logo]: { align: null, width: null, height: null },
  [N.locked]: { block: null },
} as const;

// ── Text colour mark (palette only; validated again by the renderer) ────────

export const TEXT_COLORS: Array<{ label: string; value: string | null }> = [
  { label: "Default", value: null },
  { label: "Charcoal", value: "#1F1F23" },
  { label: "Grey", value: "#6B7280" },
  { label: "Violet", value: "#6D5DF6" },
  { label: "Orange", value: "#FF6A00" },
  { label: "Green", value: "#3F8F1F" },
  { label: "Red", value: "#DC2626" },
];

const TextColor = Mark.create({
  name: M.color,
  addAttributes() {
    return { color: { default: null } };
  },
  parseHTML() {
    return [{ tag: "span[data-text-color]", getAttrs: (el) => ({ color: (el as HTMLElement).getAttribute("data-text-color") }) }];
  },
  renderHTML({ mark }) {
    const c = /^#[0-9a-fA-F]{6}$/.test(String(mark.attrs.color)) ? String(mark.attrs.color) : "";
    return ["span", { "data-text-color": c, style: c ? `color:${c}` : "" }, 0];
  },
});

// ── Moving a block ──────────────────────────────────────────────────────────

/** Index of the top-level block that holds the selection. */
export function topLevelIndex(state: EditorState): number {
  return state.selection.$from.index(0);
}

/** Start position of the top-level child at `index`. */
export function topLevelPos(state: EditorState, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += state.doc.child(i).nodeSize;
  return pos;
}

/**
 * Swap the top-level block holding the selection with its neighbour. One
 * transaction, so one undo puts it back. Returns null at the edge.
 */
export function moveBlockTr(state: EditorState, dir: -1 | 1): Transaction | null {
  const { doc, selection } = state;
  const index = topLevelIndex(state);
  const target = index + dir;
  if (target < 0 || target >= doc.childCount) return null;
  const node = doc.child(index);
  const from = topLevelPos(state, index);
  const to = from + node.nodeSize;
  // closeHistory: each move is its own undo step, even when pressed in
  // quick succession (history otherwise merges edits within 500ms).
  const tr = closeHistory(state.tr.delete(from, to));
  const insertAt = dir < 0 ? from - doc.child(target).nodeSize : from + doc.child(target).nodeSize;
  tr.insert(insertAt, node);
  if (selection instanceof NodeSelection) {
    tr.setSelection(NodeSelection.create(tr.doc, insertAt));
  } else {
    const shift = insertAt - from;
    tr.setSelection(TextSelection.create(tr.doc, selection.from + shift, selection.to + shift));
  }
  return tr.scrollIntoView();
}

const BlockMove = Extension.create({
  name: "emailBlockMove",
  addCommands() {
    return {
      moveBlock: (dir) => ({ state, dispatch }) => {
        const tr = moveBlockTr(state, dir);
        if (!tr) return false;
        if (dispatch) dispatch(tr);
        return true;
      },
      deleteBlockAt: (pos) => ({ state, dispatch }) => {
        const node = state.doc.nodeAt(pos);
        if (!node || state.doc.resolve(pos).depth !== 0) return false;
        if (dispatch) dispatch(closeHistory(state.tr.delete(pos, pos + node.nodeSize)).scrollIntoView());
        return true;
      },
      duplicateBlockAt: (pos) => ({ state, dispatch }) => {
        const node = state.doc.nodeAt(pos);
        if (!node || state.doc.resolve(pos).depth !== 0) return false;
        if (dispatch) dispatch(closeHistory(state.tr.insert(pos + node.nodeSize, node.copy(node.content))).scrollIntoView());
        return true;
      },
    };
  },
  addKeyboardShortcuts() {
    return {
      "Alt-Shift-ArrowUp": () => this.editor.commands.moveBlock(-1),
      "Alt-Shift-ArrowDown": () => this.editor.commands.moveBlock(1),
    };
  },
});

// ── Where a new block goes ──────────────────────────────────────────────────

/**
 * The position to insert a block at, given a cursor position: after the
 * top-level block holding it — or replacing that block when it is an empty
 * paragraph (so "/image" on an empty line puts the image there).
 */
export function blockInsertRange(state: EditorState, pos: number): { from: number; to: number } {
  return blockInsertRangeIn(state.doc, pos);
}

/** blockInsertRange against a document — for use mid-transaction (tr.doc). */
export function blockInsertRangeIn(doc: PMNode, pos: number): { from: number; to: number } {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $p = doc.resolve(clamped);
  if ($p.depth === 0) return { from: clamped, to: clamped };
  const top = $p.node(1);
  const start = $p.before(1);
  const end = $p.after(1);
  if (top.type.name === N.paragraph && top.content.size === 0) return { from: start, to: end };
  return { from: end, to: end };
}

// ── Pasting / dropping image files ──────────────────────────────────────────

export const imageFilesOf = (list: FileList | File[] | null | undefined): File[] =>
  Array.from(list ?? []).filter((f) => /^image\//.test(f.type));

export interface ImageDropOptions {
  /** Called with image files pasted or dropped, and where (null = selection). */
  onImageFiles: ((files: File[], pos: number | null) => void) | null;
}

const ImageFiles = Extension.create<ImageDropOptions>({
  name: "emailImageFiles",
  addOptions() {
    return { onImageFiles: null };
  },
  addProseMirrorPlugins() {
    const opts = this.options;
    return [
      new Plugin({
        key: new PluginKey("emailImageFiles"),
        props: {
          handlePaste(_view, event) {
            const files = imageFilesOf(event.clipboardData?.files);
            if (!files.length || !opts.onImageFiles) return false;
            opts.onImageFiles(files, null);
            return true;
          },
          handleDrop(view, event, _slice, moved) {
            if (moved) return false;
            const files = imageFilesOf((event as DragEvent).dataTransfer?.files);
            if (!files.length || !opts.onImageFiles) return false;
            const at = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY });
            opts.onImageFiles(files, at ? at.pos : null);
            return true;
          },
        },
      }),
    ];
  },
});

// ── "/" at the start of a line, and Cmd/Ctrl+K ──────────────────────────────

/** "/query" typed at the start of an otherwise empty top-level paragraph. */
export function slashQuery(state: EditorState): { query: string; from: number; to: number } | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  if ($from.depth !== 1 || $from.parent.type.name !== N.paragraph) return null;
  const start = $from.start();
  const before = state.doc.textBetween(start, $from.pos, "\n", "\n");
  const m = /^\/([a-zA-Z0-9 ]{0,24})$/.exec(before);
  if (!m) return null;
  if ($from.pos !== $from.end()) return null; // nothing after the cursor
  return { query: m[1].trim().toLowerCase(), from: start, to: $from.pos };
}

export interface ShortcutOptions {
  onLinkShortcut: (() => void) | null;
}

const Shortcuts = Extension.create<ShortcutOptions>({
  name: "emailShortcuts",
  addOptions() {
    return { onLinkShortcut: null };
  },
  addKeyboardShortcuts() {
    return {
      "Mod-k": () => {
        if (!this.options.onLinkShortcut) return false;
        this.options.onLinkShortcut();
        return true;
      },
    };
  },
});

// ── The extension list ──────────────────────────────────────────────────────

export interface EmailExtensionOptions {
  onImageFiles?: ImageDropOptions["onImageFiles"];
  onLinkShortcut?: ShortcutOptions["onLinkShortcut"];
  /** React node views by node name — the browser editor only. */
  nodeViews?: Partial<Record<string, NodeViewRenderer>>;
}

export function buildEmailExtensions(opts: EmailExtensionOptions = {}): AnyExtension[] {
  const v = opts.nodeViews ?? {};
  return [
    StarterKit.configure({
      heading: false,
      blockquote: false,
      listItem: false,
      code: false,
      codeBlock: false,
      strike: false,
      // An editor-added empty paragraph at the end would become an empty
      // paragraph in the email. Gapcursor already lets the cursor sit after
      // a last button or image.
      trailingNode: false,
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: "https",
        HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
      },
    }),
    // Headings hold plain text: the stored heading block has no inline marks,
    // so the editor must not offer any (nothing to lose on save).
    Heading.extend({ content: "text*", marks: "" }).configure({ levels: [1, 2, 3] }),
    // A quote holds paragraphs only (no lists, images or buttons inside).
    Blockquote.extend({ content: "paragraph+" }),
    // A list item holds text and nested lists — never an image or a button.
    ListItem.extend({ content: "paragraph (paragraph | bulletList | orderedList)*" }),
    TextAlign.configure({ types: [N.heading, N.paragraph, N.blockquote], alignments: ["left", "center", "right"] }),
    TextColor,
    atomBlock(N.button, ATOM_DEFAULTS[N.button], v[N.button]),
    atomBlock(N.image, ATOM_DEFAULTS[N.image], v[N.image]),
    atomBlock(N.spacer, ATOM_DEFAULTS[N.spacer], v[N.spacer]),
    atomBlock(N.contact, ATOM_DEFAULTS[N.contact], v[N.contact]),
    atomBlock(N.logo, ATOM_DEFAULTS[N.logo], v[N.logo]),
    atomBlock(N.locked, ATOM_DEFAULTS[N.locked], v[N.locked]),
    BlockMove,
    ImageFiles.configure({ onImageFiles: opts.onImageFiles ?? null }),
    Shortcuts.configure({ onLinkShortcut: opts.onLinkShortcut ?? null }),
  ];
}
