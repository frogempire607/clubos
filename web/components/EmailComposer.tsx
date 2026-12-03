"use client";

// The email composer: subject, preview text, and the message body.
//
// The body is ONE continuous editor (components/emails/EmailCanvasEditor.tsx)
// — type anywhere, "/" for blocks, ⋮⋮ to move. What is stored is still the
// EmailBlock[] DSL in lib/emailBlocks.ts, not editor JSON:
//   1. The renderer is a pure function of (blocks, ctx), so history can show
//      exactly why an email looked the way it did, years later.
//   2. Every target (HTML, plain text, preview) reads one source of truth.
//   3. An editor upgrade never changes what the server stores.
// lib/emailDoc.ts converts between the two, and is tested to round-trip
// every stored shape and to leave the renderer's bytes untouched.
//
// The preview beside the editor is the real renderer (/api/emails/preview),
// not a look-alike.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Monitor, Smartphone, X } from "lucide-react";
import type { EmailBlock } from "@/lib/emailBlocks";
import { PERSONALIZATION_TOKENS, extractTokensFromBlocks } from "@/lib/emailPersonalization";
import { TokenPicker } from "@/components/emails/TokenPicker";
import { tokenInfo } from "@/lib/personalizationCatalog";
import EmailCanvasEditor, { type EmailCanvasHandle } from "@/components/emails/EmailCanvasEditor";
import { ImagesNotConfiguredError, type ClubContactInfo } from "@/components/emails/canvas/context";
import type { ImageSetupStatus } from "@/lib/emailImageSetup";
import { IMAGE_SETUP_STAFF_MESSAGE } from "@/lib/emailImageSetup";

export interface EmailComposerProps {
  initialSubject?: string;
  initialPreviewText?: string;
  initialBlocks?: EmailBlock[];
  onChange?: (state: { subject: string; previewText: string; blocks: EmailBlock[] }) => void;
  // "Send test" button. The composer stays open so the sender can iterate.
  // Return { message } to replace the default "Test email sent" note.
  onSendTest?: (state: { subject: string; previewText: string; blocks: EmailBlock[] }) =>
    | Promise<void | { message?: string }>
    | void
    | { message?: string };
  // When set, the composer keeps a copy on this device (localStorage) under
  // this key and restores it on open — survives a refresh or an app that
  // unmounts on rotation. One key per compose surface.
  draftKey?: string;
  // A caller that saves somewhere else (a server draft) reports its own
  // state here; it replaces the on-device indicator.
  saveStatus?: "saving" | "saved" | "error" | null;
  // Hide subject + preview text (a caller that lays them out itself).
  hideHeaderFields?: boolean;
}

interface StoredDraft {
  subject: string;
  previewText: string;
  blocks: EmailBlock[];
  savedAt: number;
}
function readDraft(key: string | undefined): StoredDraft | null {
  if (!key || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`aox:composer:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.blocks)) return null;
    // A forgotten draft should not resurface long after its moment.
    if (Date.now() - (parsed.savedAt ?? 0) > 30 * 86_400_000) return null;
    return parsed;
  } catch { return null; }
}
function writeDraft(key: string | undefined, d: StoredDraft): boolean {
  if (!key || typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(`aox:composer:${key}`, JSON.stringify(d));
    return true;
  } catch { return false; /* quota — never block composing */ }
}
export function clearComposerDraft(key: string): void {
  if (!key || typeof window === "undefined") return;
  try { window.localStorage.removeItem(`aox:composer:${key}`); } catch { /* ignore */ }
}

/** Upload → sign, so the image loads in an inbox that is not logged in. */
async function uploadEmailImage(file: File): Promise<string> {
  const body = new FormData();
  body.append("file", file);
  body.append("type", "image");
  const up = await fetch("/api/upload", { method: "POST", body });
  const upBody = await up.json().catch(() => ({}));
  if (!up.ok) throw new Error(typeof upBody?.error === "string" ? upBody.error : "Upload failed — try a smaller image.");
  const sign = await fetch("/api/emails/image-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fileId: upBody.id }),
  });
  const signBody = await sign.json().catch(() => ({}));
  if (sign.status === 503) throw new ImagesNotConfiguredError(signBody?.error ?? IMAGE_SETUP_STAFF_MESSAGE);
  if (!sign.ok) throw new Error(typeof signBody?.error === "string" ? signBody.error : "Could not prepare the image for email.");
  return signBody.url as string;
}

export default function EmailComposer({
  initialSubject = "",
  initialPreviewText = "",
  initialBlocks,
  onChange,
  onSendTest,
  draftKey,
  saveStatus,
  hideHeaderFields = false,
}: EmailComposerProps) {
  const stored = useMemo(() => readDraft(draftKey), [draftKey]);
  const [subject, setSubject] = useState(stored?.subject ?? initialSubject);
  const subjectRef = useRef<HTMLInputElement>(null);
  const [previewText, setPreviewText] = useState(stored?.previewText ?? initialPreviewText);
  const startBlocks = useMemo(() => stored?.blocks ?? initialBlocks ?? defaultBlocks(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [blocks, setBlocks] = useState<EmailBlock[]>(startBlocks);
  const canvasRef = useRef<EmailCanvasHandle>(null);
  const [preview, setPreview] = useState<"desktop" | "phone" | null>(null);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [clubInfo, setClubInfo] = useState<ClubContactInfo | null>(null);
  const [imageSetup, setImageSetup] = useState<ImageSetupStatus | null>(null);
  const [draftRestored, setDraftRestored] = useState<boolean>(!!stored);
  const [localSave, setLocalSave] = useState<"saving" | "saved" | null>(null);
  const opened = useRef(JSON.stringify({
    subject: stored?.subject ?? initialSubject,
    previewText: stored?.previewText ?? initialPreviewText,
    blocks: startBlocks,
  }));

  // Club details (logo, contact fields) so blocks can warn about what will
  // come out empty; and whether images can be embedded at all. Both are
  // best-effort — a failure only loses the warning.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/club/info");
        if (!res.ok) return;
        const c = await res.json();
        if (!alive) return;
        setClubInfo({
          hasLogo: Boolean(c?.logoUrl),
          logoUrl: c?.logoUrl ?? null,
          primaryColor: c?.primaryColor ?? null,
          contactEmail: c?.publicEmail ?? c?.contactEmail ?? null,
          contactPhone: c?.publicPhone ?? c?.contactPhone ?? null,
          websiteUrl: c?.websiteUrl ?? null,
          hasMailingAddress: Boolean(c?.mailingAddress && c?.mailingCity && (c?.mailingState || c?.mailingZip)),
        });
      } catch { /* best-effort */ }
    })();
    (async () => {
      try {
        const res = await fetch("/api/emails/image-url");
        if (res.ok && alive) setImageSetup(await res.json());
      } catch { /* best-effort */ }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!onChange) return;
    const t = setTimeout(() => onChange({ subject, previewText, blocks }), 150);
    return () => clearTimeout(t);
  }, [subject, previewText, blocks, onChange]);

  // Keep a copy on this device as the person types — only once something
  // actually differs from what was opened, so merely opening the composer
  // never leaves a "restored draft" behind for next time.
  useEffect(() => {
    if (!draftKey) return;
    if (JSON.stringify({ subject, previewText, blocks }) === opened.current) return;
    setLocalSave("saving");
    const t = setTimeout(() => {
      setLocalSave(writeDraft(draftKey, { subject, previewText, blocks, savedAt: Date.now() }) ? "saved" : null);
    }, 400);
    return () => clearTimeout(t);
  }, [subject, previewText, blocks, draftKey]);

  const shownSave = saveStatus !== undefined ? saveStatus : localSave;

  async function handleSendTest() {
    if (!onSendTest) return;
    setTestMsg(null);
    setTesting(true);
    try {
      const result = await onSendTest({ subject, previewText, blocks });
      const custom = result && typeof result === "object" ? result.message : null;
      setTestMsg({ ok: true, text: custom || "Test email sent — check your inbox." });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTestMsg({ ok: false, text: `Test send failed: ${msg}` });
    } finally {
      setTesting(false);
    }
  }

  const onBlocksChange = useCallback((b: EmailBlock[]) => setBlocks(b), []);

  const segBtn = (on: boolean) =>
    `text-xs px-2.5 py-1.5 rounded-md flex items-center gap-1.5 ${on ? "bg-charcoal text-white" : "text-text-primary hover:bg-app-bg"}`;

  return (
    <div className="flex flex-col gap-4">
      {draftKey && draftRestored && (
        <div className="bg-lime-accent/15 border border-lime-accent/40 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
          <span className="text-xs text-charcoal">Restored an unsent draft from this device.</span>
          <button
            type="button"
            onClick={() => {
              clearComposerDraft(draftKey);
              const fresh = initialBlocks ?? defaultBlocks();
              setSubject(initialSubject);
              setPreviewText(initialPreviewText);
              canvasRef.current?.setBlocks(fresh);
              setBlocks(fresh);
              setDraftRestored(false);
            }}
            className="text-xs font-medium text-charcoal underline underline-offset-2"
          >
            Discard draft
          </button>
        </div>
      )}

      {!hideHeaderFields && (
        <div className="bg-surface border border-app-border rounded-xl p-4 space-y-3">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="composer-subject" className="block text-xs font-medium text-text-muted uppercase tracking-wider">Subject</label>
              <TokenPicker
                label="Insert field"
                onInsert={(syntax) => {
                  const el = subjectRef.current;
                  if (!el) { setSubject((v) => v + syntax); return; }
                  const start = el.selectionStart ?? subject.length;
                  const end = el.selectionEnd ?? start;
                  setSubject(subject.slice(0, start) + syntax + subject.slice(end));
                  requestAnimationFrame(() => {
                    el.focus();
                    const caret = start + syntax.length;
                    el.setSelectionRange(caret, caret);
                  });
                }}
              />
            </div>
            <input
              id="composer-subject"
              ref={subjectRef}
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Practice canceled tonight"
              maxLength={300}
              className="w-full px-3 py-2 border border-app-border rounded-lg text-sm bg-surface"
            />
          </div>
          <div>
            <label htmlFor="composer-preview" className="block text-xs font-medium text-text-muted uppercase tracking-wider mb-1">
              Preview text <span className="text-text-muted normal-case">— shown in the inbox list, before the email is opened</span>
            </label>
            <input
              id="composer-preview"
              type="text"
              value={previewText}
              onChange={(e) => setPreviewText(e.target.value)}
              placeholder="No practice tonight, back on Thursday."
              maxLength={200}
              className="w-full px-3 py-2 border border-app-border rounded-lg text-sm bg-surface"
            />
          </div>
        </div>
      )}

      <PersonalizationHint subject={subject} blocks={blocks} />

      <div className={preview ? "grid gap-4 xl:grid-cols-[minmax(0,1fr)_auto] items-start" : ""}>
        <div className="bg-surface border border-app-border rounded-xl min-w-0">
          <div className="px-4 py-2.5 border-b border-app-border flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium text-text-primary">Message</h3>
              <SaveIndicator status={shownSave} />
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-lg border border-app-border p-0.5" role="group" aria-label="Preview">
                <button type="button" aria-pressed={preview === "desktop"} className={segBtn(preview === "desktop")}
                  onClick={() => setPreview(preview === "desktop" ? null : "desktop")}>
                  <Monitor className="h-3.5 w-3.5" /> Desktop
                </button>
                <button type="button" aria-pressed={preview === "phone"} className={segBtn(preview === "phone")}
                  onClick={() => setPreview(preview === "phone" ? null : "phone")}>
                  <Smartphone className="h-3.5 w-3.5" /> Phone
                </button>
              </div>
              {onSendTest && (
                <button onClick={handleSendTest} disabled={testing} type="button"
                  className="text-xs px-3 py-1.5 rounded-lg bg-brand text-white hover:bg-brand-hover disabled:opacity-60">
                  {testing ? "Sending…" : "Send test"}
                </button>
              )}
            </div>
          </div>

          {testMsg && (
            <div className={`mx-4 mt-3 rounded-lg px-3 py-2 text-xs ${testMsg.ok ? "bg-lime-accent/20 text-charcoal border border-lime-accent" : "bg-red-50 text-red-700 border border-red-200"}`}>
              {testMsg.text}
            </div>
          )}

          <EmailCanvasEditor
            ref={canvasRef}
            initialBlocks={startBlocks}
            onBlocksChange={onBlocksChange}
            clubInfo={clubInfo}
            imageSetup={imageSetup}
            uploadImage={uploadEmailImage}
          />
        </div>

        {preview && (
          <RenderedPreview blocks={blocks} previewText={previewText} subject={subject} mode={preview} onClose={() => setPreview(null)} />
        )}
      </div>
    </div>
  );
}

function SaveIndicator({ status }: { status: "saving" | "saved" | "error" | null | undefined }) {
  if (!status) return null;
  if (status === "saving") return <span className="text-xs text-text-muted" aria-live="polite">Saving…</span>;
  if (status === "error") return <span className="text-xs text-red-600" aria-live="polite">Not saved</span>;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-text-muted" aria-live="polite">
      <Check className="h-3.5 w-3.5" /> Saved
    </span>
  );
}

// The real email, from the real renderer. Debounced; an iframe so the
// email's own styles can't leak into (or out of) the page.
export function RenderedPreview({ blocks, subject, previewText, mode, onClose }: {
  blocks: EmailBlock[]; subject: string; previewText: string; mode: "desktop" | "phone"; onClose?: () => void;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(async () => {
      try {
        const res = await fetch("/api/emails/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ blocks }),
        });
        const body = await res.json().catch(() => ({}));
        if (!alive) return;
        if (!res.ok) { setErr(typeof body?.error === "string" ? body.error : "Preview unavailable."); return; }
        setErr(null);
        setHtml(body.html as string);
      } catch {
        if (alive) setErr("Preview unavailable — check your connection.");
      }
    }, 500);
    return () => { alive = false; clearTimeout(t); };
  }, [blocks]);

  const width = mode === "phone" ? 375 : 600;
  return (
    <div className="bg-surface border border-app-border rounded-xl min-w-0">
      <div className="px-4 py-2.5 border-b border-app-border flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-text-primary">{mode === "phone" ? "Phone preview" : "Desktop preview"}</h3>
        {onClose && <button type="button" onClick={onClose} aria-label="Close preview" className="p-1 text-text-muted hover:text-text-primary"><X className="h-4 w-4" /></button>}
      </div>
      <div className="p-3 bg-app-bg overflow-x-auto">
        <div className="mx-auto rounded-lg border border-app-border bg-white overflow-hidden" style={{ width, maxWidth: mode === "phone" ? "100%" : undefined }}>
          <div className="px-3 py-2 border-b border-app-border text-left">
            <div className="text-sm font-semibold text-charcoal truncate">{subject || "(no subject)"}</div>
            {previewText && <div className="text-xs text-gray-500 truncate">{previewText}</div>}
          </div>
          {err ? (
            <div className="p-4 text-sm text-red-600">{err}</div>
          ) : html === null ? (
            <div className="p-4 text-sm text-gray-500">Loading preview…</div>
          ) : (
            // allow-same-origin (no scripts) only so the frame can be sized to
            // the email; the rendered email has no script to run anyway.
            <iframe
              title="Email preview"
              srcDoc={html}
              sandbox="allow-same-origin"
              className="block w-full border-0"
              style={{ height: 640 }}
              onLoad={(e) => {
                const f = e.currentTarget;
                const h = f.contentDocument?.documentElement?.scrollHeight;
                if (h) f.style.height = `${Math.min(Math.max(h, 200), 4000)}px`;
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// New compose opens with something useful.
function defaultBlocks(): EmailBlock[] {
  return [
    { type: "logo", align: "left", width: 160 },
    { type: "heading", level: 1, text: "Hi there,", align: "left" },
    { type: "paragraph", align: "left", runs: [{ kind: "text", text: "Write your message here…" }] },
    { type: "contact", fields: ["name", "email", "phone"] },
  ];
}

function PersonalizationHint({ subject, blocks }: { subject: string; blocks: EmailBlock[] }) {
  const referenced = useMemo(() => {
    const s = new Set(extractTokensFromBlocks(blocks));
    for (const m of subject.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) s.add(m[1]);
    return Array.from(s);
  }, [subject, blocks]);

  if (referenced.length === 0) {
    return (
      <div className="text-xs text-text-muted bg-app-bg/40 border border-app-border rounded-lg px-3 py-2">
        Use <strong className="text-text-primary">Insert field</strong> above the subject, or{" "}
        type <strong className="text-text-primary">/</strong> in the message, to personalize
        per recipient — values resolve at send time.
      </div>
    );
  }

  const known = new Set<string>(PERSONALIZATION_TOKENS as unknown as string[]);
  const typos = referenced.filter((t) => !known.has(t));
  const valid = referenced.filter((t) => known.has(t));

  return (
    <div className={`text-xs rounded-lg px-3 py-2 border ${typos.length ? "border-orange-accent/40 bg-orange-accent/10" : "border-app-border bg-app-bg/40"}`}>
      <div className="font-medium text-text-primary mb-1">
        Personalization ({valid.length + typos.length} token{valid.length + typos.length === 1 ? "" : "s"})
      </div>
      <div className="flex flex-wrap gap-1">
        {valid.map((t) => {
          const info = tokenInfo(t);
          // Context tokens resolve from the CALL SITE, and a send composed by
          // hand has no call site — so they render blank for everyone. Say so
          // here rather than let the sender find out from a delivered email.
          const unavailable = info?.source === "CONTEXT";
          return (
            <span
              key={t}
              title={
                unavailable
                  ? `${info?.label}: nothing in this send can fill this in — it will be blank.`
                  : info?.description ?? t
              }
              className={`px-1.5 py-0.5 rounded-md border text-[12px] ${
                unavailable
                  ? "bg-orange-accent/20 border-orange-accent text-charcoal"
                  : "bg-surface border-app-border"
              }`}
            >
              {info?.label ?? t}
              {unavailable && " — blank in this send"}
            </span>
          );
        })}
        {typos.map((t) => (
          <span key={t} className="px-1.5 py-0.5 rounded-md bg-orange-accent/20 border border-orange-accent text-charcoal font-mono text-[12px]" title="Unknown token — will render blank">
            {"{{"}{t}{"}}"} ← unknown
          </span>
        ))}
      </div>
      {typos.length > 0 && (
        <p className="mt-1.5 text-text-muted">
          Unknown tokens render blank in the sent email. Check spelling or remove them.
        </p>
      )}
    </div>
  );
}
