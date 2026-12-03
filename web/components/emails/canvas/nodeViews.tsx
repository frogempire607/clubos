"use client";

// How the non-text blocks look inside the canvas, and the small panel each
// one opens when it is clicked (selected). Every change goes through
// updateAttributes, i.e. one editor transaction — so undo / redo covers it
// like any keystroke.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { AlignCenter, AlignLeft, AlignRight, ImageIcon, Lock, Upload } from "lucide-react";
import { ImageSetupNotice } from "@/components/emails/canvas/ImageSetupNotice";
import { useCanvas, ImagesNotConfiguredError } from "@/components/emails/canvas/context";

type Align = "left" | "center" | "right" | null;

const MAX_WIDTH = 544; // the email body's content width (600 − padding)

const justify = (a: Align) => (a === "center" ? "center" : a === "right" ? "flex-end" : "flex-start");

const fieldCls = "w-full px-2.5 py-1.5 border border-app-border rounded-lg text-sm bg-surface text-text-primary";
const labelCls = "block text-xs font-medium text-text-muted mb-1";

/** The panel under a selected block. Stops nothing itself — inputs and
 *  buttons inside a node view are ignored by the editor already. */
function Panel({ children }: { children: ReactNode }) {
  return (
    <div
      contentEditable={false}
      className="mt-2 rounded-xl border border-app-border bg-surface shadow-lg p-3 space-y-3 text-left"
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

export function AlignButtons({ value, onChange }: { value: Align; onChange: (a: Exclude<Align, null>) => void }) {
  const opts: Array<[Exclude<Align, null>, typeof AlignLeft, string]> = [
    ["left", AlignLeft, "Align left"],
    ["center", AlignCenter, "Align centre"],
    ["right", AlignRight, "Align right"],
  ];
  const current = value ?? "left";
  return (
    <div className="inline-flex rounded-lg border border-app-border overflow-hidden" role="group" aria-label="Alignment">
      {opts.map(([a, Icon, label]) => (
        <button
          key={a}
          type="button"
          aria-label={label}
          aria-pressed={current === a}
          onClick={() => onChange(a)}
          className={`p-2 ${current === a ? "bg-charcoal text-white" : "text-text-primary hover:bg-app-bg"}`}
        >
          <Icon className="h-4 w-4" />
        </button>
      ))}
    </div>
  );
}

/** Text input that commits on blur / Enter, so typing a URL is one undo step. */
function CommitInput(props: {
  value: string;
  onCommit: (v: string) => void;
  placeholder?: string;
  type?: string;
  ariaLabel: string;
  autoFocus?: boolean;
}) {
  const [v, setV] = useState(props.value);
  useEffect(() => setV(props.value), [props.value]);
  return (
    <input
      type={props.type ?? "text"}
      value={v}
      autoFocus={props.autoFocus}
      aria-label={props.ariaLabel}
      placeholder={props.placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (v !== props.value) props.onCommit(v); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
      }}
      className={fieldCls}
    />
  );
}

// ── Button ──────────────────────────────────────────────────────────────────

const BUTTON_COLORS: Array<{ value: string | null; label: string; bg: string; fg: string }> = [
  { value: null, label: "Club colour", bg: "var(--club-btn, #6D5DF6)", fg: "#fff" },
  { value: "charcoal", label: "Charcoal", bg: "#1F1F23", fg: "#fff" },
  { value: "lime", label: "Lime", bg: "#A3E635", fg: "#1F1F23" },
  { value: "orange", label: "Orange", bg: "#FF6A00", fg: "#fff" },
];

export function ButtonView({ node, updateAttributes, selected }: NodeViewProps) {
  const { clubInfo } = useCanvas();
  const a = node.attrs as { text: string; href: string; align: Align; color: string | null };
  const colorKey = a.color === "brand" ? null : a.color;
  const c = BUTTON_COLORS.find((x) => x.value === colorKey) ?? BUTTON_COLORS[0];
  const brand = /^#[0-9a-fA-F]{6}$/.test(clubInfo?.primaryColor ?? "") ? clubInfo!.primaryColor! : "#6D5DF6";
  return (
    <NodeViewWrapper className="email-block py-2" data-drag-handle="">
      <div style={{ display: "flex", justifyContent: justify(a.align) }}>
        <span
          className={`inline-block rounded-lg px-5 py-2.5 text-sm font-semibold cursor-pointer ${selected ? "ring-2 ring-brand ring-offset-2" : ""}`}
          style={{ background: c.value === null ? brand : c.bg, color: c.fg }}
        >
          {a.text || "Button"}
        </span>
      </div>
      {selected && (
        <Panel>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelCls}>Label</label>
              <CommitInput ariaLabel="Button label" value={a.text} onCommit={(text) => updateAttributes({ text })} placeholder="Register now" />
            </div>
            <div>
              <label className={labelCls}>Link</label>
              <CommitInput ariaLabel="Button link" type="url" value={a.href} onCommit={(href) => updateAttributes({ href })} placeholder="https://…" />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1.5" role="group" aria-label="Button colour">
              {BUTTON_COLORS.map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  title={opt.label}
                  aria-label={opt.label}
                  aria-pressed={colorKey === opt.value}
                  onClick={() => updateAttributes({ color: opt.value })}
                  className={`h-7 w-7 rounded-full border ${colorKey === opt.value ? "ring-2 ring-offset-2 ring-charcoal" : "border-app-border"}`}
                  style={{ background: opt.value === null ? brand : opt.bg }}
                />
              ))}
            </div>
            <AlignButtons value={a.align} onChange={(align) => updateAttributes({ align })} />
          </div>
          {a.href && !/^(https?:\/\/.+|mailto:.+|tel:.+|\{\{\s*[a-z_]+\s*\}\})$/i.test(a.href.trim()) && (
            <p className="text-xs text-orange-accent">This link doesn&apos;t look complete — it should start with https://</p>
          )}
        </Panel>
      )}
    </NodeViewWrapper>
  );
}

// ── Image ───────────────────────────────────────────────────────────────────

export function ImageView({ node, updateAttributes, selected }: NodeViewProps) {
  const { uploadImage, imageSetup } = useCanvas();
  const a = node.attrs as { src: string; alt: string; width: number | null; align: Align; href: string | null };
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true); setErr(null); setNotConfigured(false);
    try {
      updateAttributes({ src: await uploadImage(file) });
    } catch (e) {
      if (e instanceof ImagesNotConfiguredError) setNotConfigured(true);
      else setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  // Drag the corner: width follows the pointer, and is committed once on
  // release — one undo step per resize, not one per pixel.
  function startResize(e: React.PointerEvent) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = imgRef.current?.getBoundingClientRect().width ?? a.width ?? MAX_WIDTH;
    const sign = a.align === "right" ? -1 : 1;
    const centred = a.align === "center" ? 2 : 1;
    let w = Math.round(startW);
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.max(40, Math.min(MAX_WIDTH, startW + sign * centred * (ev.clientX - startX))));
      setDragWidth(w);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDragWidth(null);
      updateAttributes({ width: w });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const width = dragWidth ?? a.width;
  const showSetup = notConfigured || (imageSetup && !imageSetup.configured && !a.src);

  return (
    <NodeViewWrapper className="email-block py-2">
      {a.src ? (
        <div style={{ display: "flex", justifyContent: justify(a.align) }}>
          <div className={`relative inline-block max-w-full ${selected ? "ring-2 ring-brand ring-offset-2 rounded" : ""}`} data-drag-handle="">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={imgRef}
              src={a.src}
              alt={a.alt}
              draggable={false}
              className="block h-auto max-w-full"
              style={{ width: width ? `${width}px` : undefined }}
            />
            {selected && (
              <span
                role="slider"
                aria-label="Resize image"
                aria-valuemin={40}
                aria-valuemax={MAX_WIDTH}
                aria-valuenow={width ?? MAX_WIDTH}
                tabIndex={-1}
                contentEditable={false}
                onPointerDown={startResize}
                className="absolute -right-2 -bottom-2 h-5 w-5 rounded-full bg-brand border-2 border-white shadow cursor-nwse-resize touch-none"
              />
            )}
            {dragWidth !== null && (
              <span className="absolute top-1 right-1 text-xs bg-charcoal text-white rounded px-1.5 py-0.5">{dragWidth}px</span>
            )}
          </div>
        </div>
      ) : (
        <div contentEditable={false} className={`rounded-xl border-2 border-dashed ${selected ? "border-brand" : "border-app-border"} p-4 text-center`}>
          {showSetup && imageSetup ? (
            <ImageSetupNotice status={imageSetup} />
          ) : (
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
              className="inline-flex items-center gap-2 text-sm px-3 py-2 rounded-lg border border-app-border text-text-primary hover:bg-app-bg disabled:opacity-50"
            >
              {busy ? <Upload className="h-4 w-4 animate-pulse" /> : <ImageIcon className="h-4 w-4" />}
              {busy ? "Uploading…" : "Choose an image"}
            </button>
          )}
          {!showSetup && <p className="text-xs text-text-muted mt-2">or paste / drop one anywhere in the message</p>}
        </div>
      )}
      <input ref={fileRef} type="file" accept="image/*" className="sr-only" tabIndex={-1} onChange={(e) => pick(e.target.files?.[0])} />
      {err && <p contentEditable={false} className="text-xs text-red-600 mt-1">{err}</p>}
      {selected && a.src && (
        <Panel>
          <div className="flex flex-wrap items-end gap-3">
            <AlignButtons value={a.align} onChange={(align) => updateAttributes({ align })} />
            <div>
              <label className={labelCls}>Width (px)</label>
              <input
                type="number"
                min={40}
                max={MAX_WIDTH}
                aria-label="Image width in pixels"
                value={a.width ?? ""}
                placeholder="full"
                onChange={(e) => {
                  const v = e.target.value;
                  updateAttributes({ width: v === "" ? null : Math.max(40, Math.min(MAX_WIDTH, Number(v) || 40)) });
                }}
                className={`${fieldCls} w-24`}
              />
            </div>
            <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} className="text-sm px-3 py-1.5 rounded-lg border border-app-border text-text-primary hover:bg-app-bg">
              {busy ? "Uploading…" : "Replace"}
            </button>
          </div>
          <div>
            <label className={labelCls}>Alt text — describes the image for screen readers and when images are off</label>
            <CommitInput ariaLabel="Alt text" value={a.alt} onCommit={(alt) => updateAttributes({ alt })} placeholder="Team photo at the spring tournament" />
          </div>
          <div>
            <label className={labelCls}>Link (optional)</label>
            <CommitInput ariaLabel="Image link" type="url" value={a.href ?? ""} onCommit={(v) => updateAttributes({ href: v.trim() ? v.trim() : null })} placeholder="https://…" />
          </div>
        </Panel>
      )}
    </NodeViewWrapper>
  );
}

// ── Spacer ──────────────────────────────────────────────────────────────────

export function SpacerView({ node, updateAttributes, selected }: NodeViewProps) {
  const h = (node.attrs.height as number | null) ?? 16;
  return (
    <NodeViewWrapper className="email-block py-1" data-drag-handle="">
      <div
        contentEditable={false}
        className={`rounded border border-dashed ${selected ? "border-brand bg-brand/5" : "border-app-border"} flex items-center justify-center text-xs text-text-muted`}
        style={{ height: Math.max(h, 18) }}
      >
        Space · {h}px
      </div>
      {selected && (
        <Panel>
          <label className={labelCls}>Height (px)</label>
          <input
            type="number"
            min={4}
            max={96}
            aria-label="Space height in pixels"
            value={node.attrs.height ?? ""}
            placeholder="16"
            onChange={(e) => updateAttributes({ height: e.target.value === "" ? null : Math.max(4, Math.min(96, Number(e.target.value) || 4)) })}
            className={`${fieldCls} w-24`}
          />
        </Panel>
      )}
    </NodeViewWrapper>
  );
}

// ── Contact details ─────────────────────────────────────────────────────────

const CONTACT_FIELDS = ["name", "email", "phone", "address", "website"] as const;
type ContactField = typeof CONTACT_FIELDS[number];

export function ContactView({ node, updateAttributes, selected }: NodeViewProps) {
  const { clubInfo } = useCanvas();
  const fields = (node.attrs.fields as ContactField[]) ?? [];
  const missing = (f: ContactField) => {
    if (!clubInfo) return false;
    if (f === "email") return !clubInfo.contactEmail;
    if (f === "phone") return !clubInfo.contactPhone;
    if (f === "website") return !clubInfo.websiteUrl;
    if (f === "address") return !clubInfo.hasMailingAddress;
    return false;
  };
  const empty = fields.filter(missing);
  return (
    <NodeViewWrapper className="email-block py-2" data-drag-handle="">
      <div contentEditable={false} className={`rounded-lg border px-3 py-2 text-sm ${selected ? "border-brand" : "border-app-border"} bg-app-bg/40`}>
        <div className="text-xs font-medium text-text-muted mb-0.5">Club contact details</div>
        <div className="text-text-primary">{fields.length ? fields.join(" · ") : "No fields chosen — nothing will show"}</div>
        {empty.length > 0 && <div className="text-xs text-orange-accent mt-1">Not set on this club: {empty.join(", ")}</div>}
      </div>
      {selected && (
        <Panel>
          <p className="text-xs text-text-muted">Filled in from your club settings when the email is sent.</p>
          <div className="flex flex-wrap gap-2">
            {CONTACT_FIELDS.map((f) => {
              const on = fields.includes(f);
              return (
                <button
                  key={f}
                  type="button"
                  aria-pressed={on}
                  onClick={() => updateAttributes({ fields: CONTACT_FIELDS.filter((x) => (x === f ? !on : fields.includes(x))) })}
                  className={`text-xs px-2.5 py-1.5 rounded-md border ${on ? (missing(f) ? "bg-orange-accent/20 border-orange-accent text-charcoal" : "bg-charcoal text-white border-charcoal") : "border-app-border text-text-primary hover:bg-app-bg"}`}
                >
                  {f}{on && missing(f) ? " (empty)" : ""}
                </button>
              );
            })}
          </div>
          {empty.length > 0 && (
            <p className="text-xs text-orange-accent">These won&apos;t show until they&apos;re set in Settings → Club.</p>
          )}
        </Panel>
      )}
    </NodeViewWrapper>
  );
}

// ── Logo ────────────────────────────────────────────────────────────────────

export function LogoView({ node, updateAttributes, selected }: NodeViewProps) {
  const { clubInfo } = useCanvas();
  const a = node.attrs as { align: Align; width: number | null; height: number | null };
  const num = (v: string, lo: number, hi: number) => (v === "" ? null : Math.max(lo, Math.min(hi, Number(v) || lo)));
  return (
    <NodeViewWrapper className="email-block py-2" data-drag-handle="">
      <div style={{ display: "flex", justifyContent: justify(a.align) }} contentEditable={false}>
        {clubInfo?.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={clubInfo.logoUrl}
            alt="Club logo"
            draggable={false}
            className={`block h-auto max-w-full ${selected ? "ring-2 ring-brand ring-offset-2 rounded" : ""}`}
            style={{ width: a.width ? `${a.width}px` : 160, maxHeight: a.height ? `${a.height}px` : undefined, objectFit: "contain" }}
          />
        ) : (
          <span className={`inline-flex items-center rounded-lg border border-dashed px-4 py-3 text-sm text-text-muted ${selected ? "border-brand" : "border-app-border"}`}>
            Club logo
          </span>
        )}
      </div>
      {selected && (
        <Panel>
          {clubInfo && !clubInfo.hasLogo && (
            <p className="text-xs text-orange-accent">No club logo is set, so the AthletixOS mark will show. Add yours in Settings → Club.</p>
          )}
          <div className="flex flex-wrap items-end gap-3">
            <AlignButtons value={a.align} onChange={(align) => updateAttributes({ align })} />
            <div>
              <label className={labelCls}>Width (px)</label>
              <input type="number" min={40} max={MAX_WIDTH} aria-label="Logo width" value={a.width ?? ""} placeholder="auto"
                onChange={(e) => updateAttributes({ width: num(e.target.value, 40, MAX_WIDTH) })} className={`${fieldCls} w-24`} />
            </div>
            <div>
              <label className={labelCls}>Max height (px)</label>
              <input type="number" min={20} max={400} aria-label="Logo maximum height" value={a.height ?? ""} placeholder="auto"
                onChange={(e) => updateAttributes({ height: num(e.target.value, 20, 400) })} className={`${fieldCls} w-24`} />
            </div>
          </div>
        </Panel>
      )}
    </NodeViewWrapper>
  );
}

// ── Locked (a stored block this editor cannot show) ────────────────────────

export function LockedView({ node, selected }: NodeViewProps) {
  const block = node.attrs.block as Record<string, unknown> | null;
  const kind = block && typeof block.type === "string" ? block.type : "unknown";
  return (
    <NodeViewWrapper className="email-block py-2" data-drag-handle="">
      <div contentEditable={false} className={`rounded-lg border px-3 py-2 text-sm flex items-start gap-2 bg-app-bg/60 ${selected ? "border-brand" : "border-app-border"}`}>
        <Lock className="h-4 w-4 text-text-muted mt-0.5 shrink-0" />
        <div>
          <div className="font-medium text-text-primary">Kept as it was ({kind})</div>
          <div className="text-xs text-text-muted">
            This part of the email can&apos;t be edited here. It will still be sent exactly as before — you can move it or delete it.
          </div>
        </div>
      </div>
    </NodeViewWrapper>
  );
}
