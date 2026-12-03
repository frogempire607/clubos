"use client";

// One continuous editing surface for an email body.
//
// Storage is still EmailBlock[] (lib/emailBlocks.ts) — the editor reads it
// through lib/emailDoc.ts and writes it back the same way, and the schema +
// behaviour (shortcuts, moving blocks, image paste) live in
// lib/emailEditorExtensions.ts where the tests exercise them. This file is
// the chrome around that: the selection toolbar, the "/" and "+" insert
// menu, the ⋮⋮ handle, the link box, and the block views.

import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState,
} from "react";
import { EditorContent, ReactNodeViewRenderer, useEditor, type Editor } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import {
  AlignCenter, AlignLeft, AlignRight, ArrowDown, ArrowUp, Bold, Copy, GripVertical, Italic,
  Link as LinkIcon, List, ListOrdered, Palette, Plus, Redo2, Trash2, Underline as UnderlineIcon, Undo2,
} from "lucide-react";
import type { EmailBlock } from "@/lib/emailBlocks";
import { blocksFromDoc, docFromBlocks, N } from "@/lib/emailDoc";
import {
  blockInsertRangeIn, buildEmailExtensions, imageFilesOf, slashQuery, TEXT_COLORS,
} from "@/lib/emailEditorExtensions";
import { filterInsertItems, type InsertItem } from "@/lib/emailInsertMenu";
import { groupedTokens, tokenSyntax, SOURCE_LABEL } from "@/lib/personalizationCatalog";
import { TokenPicker } from "@/components/emails/TokenPicker";
import { CanvasContext, ImagesNotConfiguredError, type CanvasContextValue } from "@/components/emails/canvas/context";
import { ImageSetupNotice } from "@/components/emails/canvas/ImageSetupNotice";
import {
  ButtonView, ContactView, ImageView, LockedView, LogoView, SpacerView,
} from "@/components/emails/canvas/nodeViews";

export interface EmailCanvasHandle {
  /** Replace the whole body (e.g. "Discard draft"). Not an undo step. */
  setBlocks: (blocks: EmailBlock[]) => void;
}

interface Props extends Omit<CanvasContextValue, "uploadImage"> {
  initialBlocks: EmailBlock[];
  onBlocksChange: (blocks: EmailBlock[]) => void;
  uploadImage: CanvasContextValue["uploadImage"];
}

const BUBBLE_OPTIONS = { placement: "top" as const, offset: 8 };

type Menu =
  | { mode: "slash"; from: number; to: number; query: string }
  | { mode: "plus"; at: number };

interface BlockBox { index: number; pos: number; top: number; height: number }

/** Accept what a person types into a link box; null when it can't be a link. */
export function normalizeHref(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (/^\{\{\s*[a-z_]+\s*\}\}$/i.test(v)) return v;
  if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `mailto:${v}`;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(v)) return `https://${v}`;
  return null;
}

const EmailCanvasEditor = forwardRef<EmailCanvasHandle, Props>(function EmailCanvasEditor(
  { initialBlocks, onBlocksChange, clubInfo, imageSetup, uploadImage },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuActive, setMenuActive] = useState(0);
  const [fieldList, setFieldList] = useState(false);
  const dismissedSlashAt = useRef<number | null>(null);
  const [hover, setHover] = useState<BlockBox | null>(null);
  const [blockMenu, setBlockMenu] = useState<BlockBox | null>(null);
  const [link, setLink] = useState<{ from: number; to: number; href: string; top: number; left: number } | null>(null);
  const [colorOpen, setColorOpen] = useState(false);
  const [notice, setNotice] = useState<{ kind: "setup" } | { kind: "error"; text: string } | { kind: "busy"; text: string } | null>(null);

  // The extensions are built once; their callbacks read the latest closures
  // through refs.
  const onImageFilesRef = useRef<(files: File[], pos: number | null) => void>(() => {});
  const openLinkRef = useRef<() => void>(() => {});
  const menuKeyRef = useRef<(e: KeyboardEvent) => boolean>(() => false);
  const onChangeRef = useRef(onBlocksChange);
  onChangeRef.current = onBlocksChange;

  const extensions = useMemo(() => buildEmailExtensions({
    onImageFiles: (files, pos) => onImageFilesRef.current(files, pos),
    onLinkShortcut: () => openLinkRef.current(),
    nodeViews: {
      [N.button]: ReactNodeViewRenderer(ButtonView),
      [N.image]: ReactNodeViewRenderer(ImageView),
      [N.spacer]: ReactNodeViewRenderer(SpacerView),
      [N.contact]: ReactNodeViewRenderer(ContactView),
      [N.logo]: ReactNodeViewRenderer(LogoView),
      [N.locked]: ReactNodeViewRenderer(LockedView),
    },
  }), []);

  const initialDoc = useMemo(() => docFromBlocks(initialBlocks), []); // eslint-disable-line react-hooks/exhaustive-deps

  const editor = useEditor({
    immediatelyRender: false,
    // The toolbar's active states and undo/redo availability read the
    // editor during render; an email body is small enough to re-render.
    shouldRerenderOnTransaction: true,
    extensions,
    content: initialDoc,
    editorProps: {
      attributes: {
        class: "email-canvas focus:outline-none",
        "aria-label": "Email message",
        role: "textbox",
        "aria-multiline": "true",
      },
      handleKeyDown: (_view, e) => menuKeyRef.current(e),
    },
    // Start with the cursor in the first text, not with the first block
    // selected: a body that opens with the logo would otherwise open with
    // the logo's settings panel showing.
    onCreate: ({ editor: ed }) => {
      const sel = Selection.findFrom(ed.state.doc.resolve(0), 1, true);
      if (sel) ed.view.dispatch(ed.state.tr.setSelection(sel).setMeta("addToHistory", false));
    },
    onUpdate: ({ editor: ed }) => onChangeRef.current(blocksFromDoc(ed.getJSON())),
  });

  useImperativeHandle(ref, () => ({
    setBlocks: (blocks) => {
      if (!editor) return;
      editor.commands.setContent(docFromBlocks(blocks), { emitUpdate: true });
    },
  }), [editor]);

  // ── Geometry helpers ─────────────────────────────────────────────────────

  const boxFor = useCallback((ed: Editor, index: number): BlockBox | null => {
    const wrap = wrapRef.current;
    if (!wrap || index < 0 || index >= ed.state.doc.childCount) return null;
    let pos = 0;
    for (let i = 0; i < index; i++) pos += ed.state.doc.child(i).nodeSize;
    const dom = ed.view.nodeDOM(pos) as HTMLElement | null;
    if (!dom || !dom.getBoundingClientRect) return null;
    const r = dom.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    return { index, pos, top: r.top - w.top, height: r.height };
  }, []);

  const boxAtY = useCallback((ed: Editor, clientY: number): BlockBox | null => {
    const wrap = wrapRef.current;
    if (!wrap) return null;
    const w = wrap.getBoundingClientRect();
    let best: BlockBox | null = null;
    let pos = 0;
    for (let i = 0; i < ed.state.doc.childCount; i++) {
      const dom = ed.view.nodeDOM(pos) as HTMLElement | null;
      if (dom?.getBoundingClientRect) {
        const r = dom.getBoundingClientRect();
        if (clientY >= r.top - 6 && clientY <= r.bottom + 6) {
          best = { index: i, pos, top: r.top - w.top, height: r.height };
          break;
        }
      }
      pos += ed.state.doc.child(i).nodeSize;
    }
    return best;
  }, []);

  const caretBox = useCallback((ed: Editor, pos: number) => {
    const wrap = wrapRef.current;
    if (!wrap) return { top: 0, left: 0 };
    const c = ed.view.coordsAtPos(Math.min(pos, ed.state.doc.content.size));
    const w = wrap.getBoundingClientRect();
    return { top: c.bottom - w.top + 6, left: Math.max(0, Math.min(c.left - w.left, w.width - 300)) };
  }, []);

  // ── "/" detection, and the handle following the cursor on touch screens ──

  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      const q = slashQuery(editor.state);
      if (q && dismissedSlashAt.current !== q.from) {
        setMenu((m) => {
          if (!m || m.mode !== "slash" || m.query !== q.query || m.from !== q.from) setMenuActive(0);
          return { mode: "slash", ...q };
        });
      } else {
        if (!q) dismissedSlashAt.current = null;
        setMenu((m) => (m?.mode === "slash" ? null : m));
        setFieldList((f) => (q ? f : false));
      }
    };
    editor.on("transaction", sync);
    return () => { editor.off("transaction", sync); };
  }, [editor]);

  // ── Inserting ────────────────────────────────────────────────────────────

  const closeMenu = useCallback(() => { setMenu(null); setFieldList(false); setMenuActive(0); }, []);

  const insertItem = useCallback((item: InsertItem) => {
    if (!editor || !menu) return;
    if (!item.node) { setFieldList(true); return; }
    const m = menu;
    editor.chain().focus().command(({ tr }) => {
      let at: number;
      if (m.mode === "slash") {
        tr.delete(m.from, m.to);
        at = m.from;
      } else {
        at = m.at + 1;
      }
      const r = blockInsertRangeIn(tr.doc, at);
      const node = editor.schema.nodeFromJSON(item.node);
      tr.replaceWith(r.from, r.to, node);
      if (item.caret !== null) tr.setSelection(TextSelection.create(tr.doc, r.from + item.caret));
      else tr.setSelection(NodeSelection.create(tr.doc, r.from));
      tr.scrollIntoView();
      return true;
    }).run();
    closeMenu();
  }, [editor, menu, closeMenu]);

  const insertField = useCallback((syntax: string) => {
    if (!editor) return;
    const m = menu;
    if (m?.mode === "slash") {
      editor.chain().focus().insertContentAt({ from: m.from, to: m.to }, syntax).run();
    } else if (m?.mode === "plus" || editor.state.selection instanceof NodeSelection) {
      const at = m?.mode === "plus" ? m.at + 1 : editor.state.selection.from + 1;
      editor.chain().focus().command(({ tr }) => {
        const r = blockInsertRangeIn(tr.doc, at);
        tr.replaceWith(r.from, r.to, editor.schema.nodes[N.paragraph].create(null, editor.schema.text(syntax)));
        tr.setSelection(TextSelection.create(tr.doc, r.from + 1 + syntax.length));
        return true;
      }).run();
    } else {
      editor.chain().focus().insertContent(syntax).run();
    }
    closeMenu();
  }, [editor, menu, closeMenu]);

  const items = useMemo(() => (menu?.mode === "slash" ? filterInsertItems(menu.query) : filterInsertItems("")), [menu]);

  // Keyboard while the menu is open: ↑ ↓ Enter Esc. Read through a ref by
  // the editor's handleKeyDown.
  menuKeyRef.current = (e: KeyboardEvent) => {
    if (!menu) return false;
    if (fieldList) {
      if (e.key === "Escape") { setFieldList(false); return true; }
      return false;
    }
    if (e.key === "ArrowDown") { setMenuActive((i) => (items.length ? (i + 1) % items.length : 0)); return true; }
    if (e.key === "ArrowUp") { setMenuActive((i) => (items.length ? (i - 1 + items.length) % items.length : 0)); return true; }
    if (e.key === "Enter" && items.length) { insertItem(items[Math.min(menuActive, items.length - 1)]); return true; }
    if (e.key === "Escape") {
      if (menu.mode === "slash") dismissedSlashAt.current = menu.from;
      closeMenu();
      return true;
    }
    return false;
  };

  // ── Images pasted or dropped ─────────────────────────────────────────────

  onImageFilesRef.current = (files, pos) => {
    if (!editor) return;
    if (imageSetup && !imageSetup.configured) { setNotice({ kind: "setup" }); return; }
    const at = pos ?? editor.state.selection.from;
    (async () => {
      let insertAt = at;
      for (const f of files) {
        setNotice({ kind: "busy", text: files.length > 1 ? `Uploading ${files.length} images…` : "Uploading image…" });
        try {
          const src = await uploadImage(f);
          editor.chain().focus().command(({ tr }) => {
            const r = blockInsertRangeIn(tr.doc, insertAt);
            tr.replaceWith(r.from, r.to, editor.schema.nodes[N.image].create({ src, alt: "", width: null, align: null, href: null }));
            tr.setSelection(NodeSelection.create(tr.doc, r.from));
            insertAt = r.from + 1; // the next image goes after this one
            return true;
          }).run();
          setNotice(null);
        } catch (e) {
          if (e instanceof ImagesNotConfiguredError) { setNotice({ kind: "setup" }); return; }
          setNotice({ kind: "error", text: e instanceof Error ? e.message : String(e) });
          return;
        }
      }
    })();
  };

  // ── Links ────────────────────────────────────────────────────────────────

  openLinkRef.current = () => {
    if (!editor) return;
    if (editor.state.selection instanceof NodeSelection) return; // buttons / images have their own link box
    const { from, to } = editor.state.selection;
    const current = (editor.getAttributes("link").href as string | undefined) ?? "";
    setLink({ from, to, href: current, ...caretBox(editor, from) });
  };

  const applyLink = (raw: string) => {
    if (!editor || !link) return;
    const href = normalizeHref(raw);
    const chain = editor.chain().focus().setTextSelection({ from: link.from, to: link.to });
    if (!href) {
      chain.extendMarkRange("link").unsetLink().run();
    } else if (link.from === link.to && !editor.isActive("link")) {
      // Nothing selected: the link text is the address itself.
      chain.insertContent({ type: "text", text: raw.trim(), marks: [{ type: "link", attrs: { href } }] }).run();
    } else {
      chain.extendMarkRange("link").setLink({ href }).run();
    }
    setLink(null);
  };

  // ── Block handle (⋮⋮): drag, or tap for the block menu ──────────────────

  const selectBlock = (ed: Editor, box: BlockBox) => {
    const node = ed.state.doc.child(box.index);
    const sel = node.isTextblock || node.type.name === N.bulletList || node.type.name === N.orderedList || node.type.name === N.blockquote
      ? TextSelection.near(ed.state.doc.resolve(box.pos + 1))
      : NodeSelection.create(ed.state.doc, box.pos);
    ed.view.dispatch(ed.state.tr.setSelection(sel));
  };

  const moveBlock = (box: BlockBox, dir: -1 | 1) => {
    if (!editor) return;
    selectBlock(editor, box);
    editor.chain().focus().moveBlock(dir).run();
    setBlockMenu(null);
  };

  const onHandleDragStart = (e: React.DragEvent, box: BlockBox) => {
    if (!editor) return;
    const view = editor.view;
    const sel = NodeSelection.create(view.state.doc, box.pos);
    view.dispatch(view.state.tr.setSelection(sel));
    const slice = sel.content();
    // Hand ProseMirror the drag as if the block itself had been picked up:
    // its own drop handler moves it, as ONE transaction (one undo step).
    (view as unknown as { dragging: unknown }).dragging = { slice, move: true, node: sel };
    const dom = view.nodeDOM(box.pos) as HTMLElement | null;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", " ");
    if (dom) e.dataTransfer.setDragImage(dom, 0, 0);
  };

  // Touch screens have no hover: the handle follows the cursor's block.
  const [focusBox, setFocusBox] = useState<BlockBox | null>(null);
  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      if (!editor.isFocused) return;
      setFocusBox(boxFor(editor, editor.state.selection.$from.index(0)));
    };
    editor.on("selectionUpdate", sync);
    editor.on("update", sync);
    editor.on("focus", sync);
    return () => { editor.off("selectionUpdate", sync); editor.off("update", sync); editor.off("focus", sync); };
  }, [editor, boxFor]);

  const handleBox = blockMenu ?? hover ?? focusBox;

  // ── Render ───────────────────────────────────────────────────────────────

  // Stable identities: BubbleMenu re-registers its plugin whenever these
  // change, and registering dispatches a transaction — with a new function
  // every render that was an endless re-render loop.
  const linkOpenRef = useRef(false);
  linkOpenRef.current = !!link;
  const bubbleShouldShow = useCallback(
    ({ state }: { state: import("@tiptap/pm/state").EditorState }) =>
      !state.selection.empty && !(state.selection instanceof NodeSelection) && !linkOpenRef.current,
    [],
  );

  const ctx = useMemo<CanvasContextValue>(() => ({ clubInfo, imageSetup, uploadImage }), [clubInfo, imageSetup, uploadImage]);

  const menuPos = (() => {
    if (!editor || !menu) return null;
    if (menu.mode === "slash") return caretBox(editor, menu.to);
    const b = boxFor(editor, editor.state.doc.resolve(Math.min(menu.at, editor.state.doc.content.size)).index(0));
    return b ? { top: b.top + b.height + 4, left: 28 } : { top: 0, left: 28 };
  })();

  const inHeading = editor?.isActive(N.heading) ?? false;
  const tb = "p-2 rounded-md text-text-primary hover:bg-app-bg disabled:opacity-30";
  const tbOn = "p-2 rounded-md bg-charcoal text-white";

  return (
    <CanvasContext.Provider value={ctx}>
      <div className="flex flex-col">
        {/* Top bar: always visible, so insert / field / undo work without
            hover or a keyboard (phones, the iOS / Android app). */}
        <div className="flex flex-wrap items-center gap-1 px-2 py-1.5 border-b border-app-border">
          <button
            type="button"
            className="inline-flex items-center gap-1 text-xs px-2 py-1.5 rounded border border-app-border text-text-primary hover:bg-app-bg"
            onClick={() => {
              if (!editor) return;
              const idx = editor.state.selection.$from.index(0);
              let pos = 0;
              for (let i = 0; i < idx; i++) pos += editor.state.doc.child(i).nodeSize;
              setMenu({ mode: "plus", at: pos });
              setMenuActive(0);
            }}
          >
            <Plus className="h-3.5 w-3.5" /> Insert
          </button>
          <TokenPicker label="Insert field" align="left" onInsert={(s) => insertField(s)} />
          <div className="ml-auto flex items-center">
            <button type="button" aria-label="Undo" title="Undo (Cmd/Ctrl+Z)" className={tb}
              disabled={!editor?.can().undo()} onClick={() => editor?.chain().focus().undo().run()}>
              <Undo2 className="h-4 w-4" />
            </button>
            <button type="button" aria-label="Redo" title="Redo (Cmd/Ctrl+Shift+Z)" className={tb}
              disabled={!editor?.can().redo()} onClick={() => editor?.chain().focus().redo().run()}>
              <Redo2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {notice && (
          <div className="mx-3 mt-3">
            {notice.kind === "setup" && imageSetup ? (
              <div className="relative">
                <ImageSetupNotice status={imageSetup} />
                <button type="button" className="absolute top-1.5 right-2 text-xs text-text-muted hover:text-text-primary" onClick={() => setNotice(null)}>Dismiss</button>
              </div>
            ) : notice.kind === "error" ? (
              <div className="rounded-lg border border-red-200 bg-red-50 text-red-700 px-3 py-2 text-sm flex justify-between gap-2">
                <span>{notice.text}</span>
                <button type="button" className="text-xs underline" onClick={() => setNotice(null)}>Dismiss</button>
              </div>
            ) : notice.kind === "busy" ? (
              <div className="rounded-lg border border-app-border bg-app-bg px-3 py-2 text-sm text-text-muted">{notice.text}</div>
            ) : null}
          </div>
        )}

        <div
          ref={wrapRef}
          className="relative pl-9 pr-3 sm:pl-11 sm:pr-5 py-4 min-h-[320px]"
          onMouseMove={(e) => { if (editor && !blockMenu) setHover(boxAtY(editor, e.clientY)); }}
          onMouseLeave={() => { if (!blockMenu) setHover(null); }}
          onDragOver={(e) => { if (imageFilesOf(e.dataTransfer.files).length || e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        >
          <EditorContent editor={editor} />
          {editor?.isEmpty && (
            <div className="pointer-events-none absolute left-9 sm:left-11 top-4 text-sm text-text-muted">
              Start writing. Type / to add a heading, image, button and more.
            </div>
          )}

          {/* ⋮⋮ handle + "+" in the left margin */}
          {editor && handleBox && (
            <div
              className="absolute left-0 flex items-start gap-0 z-10"
              style={{ top: handleBox.top + 2 }}
              contentEditable={false}
            >
              <button
                type="button"
                aria-label="Add a block below"
                title="Add a block below"
                className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-app-bg"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setMenu({ mode: "plus", at: handleBox.pos }); setMenuActive(0); setFieldList(false); }}
              >
                <Plus className="h-4 w-4" />
              </button>
              <button
                type="button"
                draggable
                aria-label="Drag to move, or tap for options"
                title="Drag to move · click for options"
                className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-app-bg cursor-grab active:cursor-grabbing"
                onMouseDown={(e) => e.preventDefault()}
                onDragStart={(e) => onHandleDragStart(e, handleBox)}
                onDragEnd={() => setHover(null)}
                onClick={() => setBlockMenu((b) => (b ? null : handleBox))}
              >
                <GripVertical className="h-4 w-4" />
              </button>
            </div>
          )}

          {/* Block menu from the handle — the move / delete controls, on demand */}
          {editor && blockMenu && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setBlockMenu(null)} aria-hidden />
              <div
                role="menu"
                className="absolute z-30 left-2 w-48 rounded-xl border border-app-border bg-surface shadow-lg p-1"
                style={{ top: blockMenu.top + 30 }}
              >
                {[
                  { label: "Move up", icon: ArrowUp, disabled: blockMenu.index === 0, run: () => moveBlock(blockMenu, -1), hint: "Alt+Shift+↑" },
                  { label: "Move down", icon: ArrowDown, disabled: blockMenu.index >= editor.state.doc.childCount - 1, run: () => moveBlock(blockMenu, 1), hint: "Alt+Shift+↓" },
                  { label: "Duplicate", icon: Copy, disabled: false, run: () => { editor.chain().focus().duplicateBlockAt(blockMenu.pos).run(); setBlockMenu(null); }, hint: "" },
                  { label: "Delete", icon: Trash2, disabled: false, run: () => { editor.chain().focus().deleteBlockAt(blockMenu.pos).run(); setBlockMenu(null); setHover(null); }, hint: "" },
                ].map((it) => (
                  <button
                    key={it.label}
                    type="button"
                    role="menuitem"
                    disabled={it.disabled}
                    onClick={it.run}
                    className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-sm disabled:opacity-30 ${it.label === "Delete" ? "text-red-600 hover:bg-red-50" : "text-text-primary hover:bg-app-bg"}`}
                  >
                    <it.icon className="h-4 w-4" />
                    <span className="flex-1 text-left">{it.label}</span>
                    {it.hint && <span className="text-xs text-text-muted hidden sm:inline">{it.hint}</span>}
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Insert menu ("/" or "+") */}
          {editor && menu && menuPos && (
            <>
              {menu.mode === "plus" && <div className="fixed inset-0 z-20" onClick={closeMenu} aria-hidden />}
              <div
                role="listbox"
                aria-label="Insert"
                className="absolute z-30 w-[min(18rem,calc(100vw-2rem))] max-h-80 overflow-y-auto rounded-xl border border-app-border bg-surface shadow-lg p-1"
                style={{ top: menuPos.top, left: menuPos.left }}
                onMouseDown={(e) => e.preventDefault()}
              >
                {fieldList ? (
                  <>
                    <button type="button" className="w-full text-left text-xs text-text-muted px-2 py-1.5 hover:text-text-primary" onClick={() => setFieldList(false)}>← Back</button>
                    {groupedTokens().filter((g) => g.source !== "CONTEXT").map((g) => (
                      <div key={g.source}>
                        <div className="px-2 pt-2 pb-1 text-xs font-medium uppercase tracking-wider text-text-muted">{SOURCE_LABEL[g.source]}</div>
                        {g.tokens.map((t) => (
                          <button key={t.token} type="button" onClick={() => insertField(tokenSyntax(t.token))}
                            className="w-full text-left px-2.5 py-2 rounded-lg text-sm text-text-primary hover:bg-app-bg">
                            {t.label}
                          </button>
                        ))}
                      </div>
                    ))}
                  </>
                ) : items.length === 0 ? (
                  <div className="px-3 py-2 text-sm text-text-muted">Nothing matches “{menu.mode === "slash" ? menu.query : ""}”</div>
                ) : (
                  items.map((it, i) => (
                    <button
                      key={it.id}
                      type="button"
                      role="option"
                      aria-selected={i === menuActive}
                      onMouseEnter={() => setMenuActive(i)}
                      onClick={() => insertItem(it)}
                      className={`w-full flex items-baseline gap-2 px-2.5 py-2 rounded-lg text-left ${i === menuActive ? "bg-app-bg" : ""}`}
                    >
                      <span className="text-sm text-text-primary">{it.label}</span>
                      <span className="text-xs text-text-muted truncate">{it.hint}</span>
                    </button>
                  ))
                )}
              </div>
            </>
          )}

          {/* Link box */}
          {editor && link && (
            <LinkBox
              top={link.top}
              left={link.left}
              initial={link.href}
              onApply={applyLink}
              onCancel={() => { setLink(null); editor.commands.focus(); }}
            />
          )}
        </div>

        {/* Toolbar on selected text */}
        {editor && (
          <BubbleMenu
            editor={editor}
            options={BUBBLE_OPTIONS}
            shouldShow={bubbleShouldShow}
          >
            <div className="flex items-center gap-0.5 rounded-xl border border-app-border bg-surface shadow-lg p-1 max-w-[calc(100vw-1.5rem)] overflow-x-auto">
              <select
                aria-label="Text size"
                className="text-xs bg-transparent text-text-primary rounded-md px-1.5 py-1.5 border border-app-border mr-1"
                value={editor.isActive(N.heading, { level: 1 }) ? "1" : editor.isActive(N.heading, { level: 2 }) ? "2" : editor.isActive(N.heading, { level: 3 }) ? "3" : "p"}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "p") editor.chain().focus().setParagraph().run();
                  else editor.chain().focus().setHeading({ level: Number(v) as 1 | 2 | 3 }).run();
                }}
              >
                <option value="p">Text</option>
                <option value="1">Heading</option>
                <option value="2">Subheading</option>
                <option value="3">Small heading</option>
              </select>
              <button type="button" aria-label="Bold" title="Bold (Cmd/Ctrl+B)" disabled={inHeading} className={editor.isActive("bold") ? tbOn : tb} onClick={() => editor.chain().focus().toggleBold().run()}><Bold className="h-4 w-4" /></button>
              <button type="button" aria-label="Italic" title="Italic (Cmd/Ctrl+I)" disabled={inHeading} className={editor.isActive("italic") ? tbOn : tb} onClick={() => editor.chain().focus().toggleItalic().run()}><Italic className="h-4 w-4" /></button>
              <button type="button" aria-label="Underline" title="Underline (Cmd/Ctrl+U)" disabled={inHeading} className={editor.isActive("underline") ? tbOn : tb} onClick={() => editor.chain().focus().toggleUnderline().run()}><UnderlineIcon className="h-4 w-4" /></button>
              <button type="button" aria-label="Link" title="Link (Cmd/Ctrl+K)" disabled={inHeading} className={editor.isActive("link") ? tbOn : tb} onClick={() => openLinkRef.current()}><LinkIcon className="h-4 w-4" /></button>
              <div className="relative">
                <button type="button" aria-label="Text colour" title="Text colour" disabled={inHeading} className={tb} onClick={() => setColorOpen((o) => !o)}>
                  <Palette className="h-4 w-4" style={{ color: (editor.getAttributes("textColor").color as string) || undefined }} />
                </button>
                {colorOpen && (
                  <div className="absolute z-40 top-full mt-1 left-0 flex gap-1 rounded-lg border border-app-border bg-surface shadow-lg p-1.5">
                    {TEXT_COLORS.map((c) => (
                      <button
                        key={c.label}
                        type="button"
                        title={c.label}
                        aria-label={c.label}
                        className="h-6 w-6 rounded-full border border-app-border"
                        style={{ background: c.value ?? "linear-gradient(135deg,#fff 45%,#DC2626 50%,#fff 55%)" }}
                        onClick={() => {
                          if (c.value) editor.chain().focus().setMark("textColor", { color: c.value }).run();
                          else editor.chain().focus().unsetMark("textColor").run();
                          setColorOpen(false);
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
              <span className="w-px h-5 bg-app-border mx-0.5" />
              {(["left", "center", "right"] as const).map((al) => {
                const Icon = al === "left" ? AlignLeft : al === "center" ? AlignCenter : AlignRight;
                return (
                  <button key={al} type="button" aria-label={`Align ${al}`} className={editor.isActive({ textAlign: al }) ? tbOn : tb}
                    onClick={() => editor.chain().focus().setTextAlign(al).run()}>
                    <Icon className="h-4 w-4" />
                  </button>
                );
              })}
              <span className="w-px h-5 bg-app-border mx-0.5" />
              <button type="button" aria-label="Bulleted list" className={editor.isActive(N.bulletList) ? tbOn : tb} onClick={() => editor.chain().focus().toggleBulletList().run()}><List className="h-4 w-4" /></button>
              <button type="button" aria-label="Numbered list" className={editor.isActive(N.orderedList) ? tbOn : tb} onClick={() => editor.chain().focus().toggleOrderedList().run()}><ListOrdered className="h-4 w-4" /></button>
            </div>
          </BubbleMenu>
        )}
      </div>
    </CanvasContext.Provider>
  );
});

export default EmailCanvasEditor;

function LinkBox({ top, left, initial, onApply, onCancel }: {
  top: number; left: number; initial: string; onApply: (href: string) => void; onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  const valid = !v.trim() || normalizeHref(v) !== null;
  return (
    <div
      className="absolute z-40 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-app-border bg-surface shadow-lg p-2 space-y-2"
      style={{ top, left }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <input
        autoFocus
        type="url"
        aria-label="Link address"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); if (valid) onApply(v); }
          if (e.key === "Escape") { e.preventDefault(); onCancel(); }
        }}
        placeholder="https://… or an email address"
        className="w-full px-2.5 py-1.5 border border-app-border rounded-lg text-sm bg-surface text-text-primary"
      />
      {!valid && <p className="text-xs text-orange-accent">That doesn&apos;t look like a web or email address.</p>}
      <div className="flex justify-end gap-2">
        {initial && <button type="button" className="text-xs px-2 py-1.5 text-red-600" onClick={() => onApply("")}>Remove link</button>}
        <button type="button" className="text-xs px-2 py-1.5 text-text-muted" onClick={onCancel}>Cancel</button>
        <button type="button" disabled={!valid || !v.trim()} className="text-xs px-3 py-1.5 rounded-lg bg-brand text-white disabled:opacity-50" onClick={() => onApply(v)}>Apply</button>
      </div>
    </div>
  );
}
