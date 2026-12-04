"use client";

// New email — the one place to write and send a club email.
//
//   1. Who gets this      a group (event, class, plan, audience, everyone,
//                         people) with a live count and "View list"
//   2. Write              the canvas editor
//   3. Preview and test   the real renderer, Desktop / Phone, test send
//   4. Send               now, or at a time
//
// Everything autosaves to a server draft (an Announcement — see
// lib/emailDrafts.ts), and ?draft=<id> reopens it here. Shortcuts from
// other screens arrive as ?event= / ?class= / ?plan= / ?selection=
// (lib/emailRecipientPick newEmailHref).

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import nextDynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, ArrowRight, Check, Loader2, Monitor, Send, Smartphone, Clock } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import DateTimeField from "@/components/DateTimeField";
import RecipientPicker, { type RecipientSummary } from "@/components/emails/RecipientPicker";
import { RenderedPreview } from "@/components/EmailComposer";
import type { EmailBlock } from "@/lib/emailBlocks";
import {
  SELECTION_STORAGE_PREFIX,
  parseRecipientPick,
  newEmailEntry,
  pickFromSearchParams,
  type RecipientPick,
} from "@/lib/emailRecipientPick";
import { sendTestEmail } from "@/lib/emailTestSendClient";
import { sendWithRecovery, SEND_REQUEST_TIMEOUT_MS, type SendOutcome, type SendResponse } from "@/lib/emailSendProgress";

const EmailComposer = nextDynamic(() => import("@/components/EmailComposer"), {
  ssr: false,
  loading: () => <div className="text-sm text-text-muted p-6 bg-surface border border-app-border rounded-xl">Loading editor…</div>,
});

const STEPS = ["Who gets this", "Write", "Preview and test", "Send"] as const;
type Step = 0 | 1 | 2 | 3;

interface Loaded {
  draftId: string | null;
  subject: string;
  previewText: string;
  blocks: EmailBlock[] | undefined;
  pick: RecipientPick | null;
  mode: string;
  notice: string | null;
  locked: string | null;
}

function readSelection(key: string): string[] | null {
  try {
    const raw = window.sessionStorage.getItem(SELECTION_STORAGE_PREFIX + key);
    const v = raw ? JSON.parse(raw) : null;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

export default function NewEmailPage() {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-text-muted">Loading…</div>}>
      <KeyedNewEmail />
    </Suspense>
  );
}

// The page reads its URL once, when it opens. Arriving again with a
// different URL — "New email" in the menu while a draft is open, "Write
// another", a shortcut — must open fresh, so the page is keyed on its URL.
// The one URL change that must NOT reopen it is the ?draft=<id> the page
// writes itself after its first autosave.
function KeyedNewEmail() {
  const params = useSearchParams();
  const qs = params.toString();
  const entry = useRef({ at: qs, gen: 0 });
  const selfDraft = useRef<string | null>(null);
  entry.current = newEmailEntry(entry.current, qs, params.get("draft"), selfDraft.current);
  return <NewEmail key={entry.current.gen} onSelfDraft={(id) => { selfDraft.current = id; }} />;
}

function NewEmail({ onSelfDraft }: { onSelfDraft: (id: string) => void }) {
  const params = useSearchParams();
  const router = useRouter();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  // ── Open: a draft, a shortcut, or blank ─────────────────────────────
  useEffect(() => {
    let alive = true;
    const draftId = params.get("draft");
    (async () => {
      if (draftId) {
        try {
          const r = await fetch(`/api/emails/drafts/${encodeURIComponent(draftId)}`);
          const body = await r.json().catch(() => ({}));
          if (!alive) return;
          if (!r.ok) { setLoadErr(typeof body?.error === "string" ? body.error : "Could not open that draft."); return; }
          const d = body.draft;
          const pick = parseRecipientPick(d.pick) ?? (Array.isArray(d.memberIds) && d.memberIds.length ? parseRecipientPick({ kind: "people", memberIds: d.memberIds }) : null);
          setLoaded({
            draftId: d.id,
            subject: d.subject ?? "",
            previewText: d.previewText ?? "",
            blocks: Array.isArray(d.blocks) && d.blocks.length ? d.blocks : undefined,
            pick,
            mode: typeof d.mode === "string" ? d.mode : "HOUSEHOLD",
            notice: d.droppedMemberCount > 0 ? `${d.droppedMemberCount} ${d.droppedMemberCount === 1 ? "person has" : "people have"} been removed from the club since this draft was saved and won't get it.` : null,
            locked: d.editable ? null : d.notEditableReason ?? "This message can no longer be edited.",
          });
        } catch {
          if (alive) setLoadErr("Could not open that draft — check your connection.");
        }
        return;
      }
      const pick = pickFromSearchParams(params, readSelection);
      const selKey = params.get("selection");
      setLoaded({
        draftId: null, subject: "", previewText: "", blocks: undefined, pick, mode: "HOUSEHOLD", locked: null,
        notice: selKey && !pick ? "That selection has expired. Pick the people again below." : null,
      });
    })();
    return () => { alive = false; };
    // Opening happens once per URL the page is entered with.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (loadErr) {
    return (
      <div className="max-w-3xl">
        <PageHeader title="New email" />
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{loadErr}</p>
        <Link href="/dashboard/communication/drafts" className="inline-block mt-3 text-sm text-brand hover:underline">Back to drafts</Link>
      </div>
    );
  }
  if (!loaded) return <div className="p-6 text-sm text-text-muted flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>;
  return <Composer initial={loaded} onDraftCreated={(id) => { onSelfDraft(id); router.replace(`/dashboard/communication/email/new?draft=${encodeURIComponent(id)}`, { scroll: false }); }} />;
}

function Composer({ initial, onDraftCreated }: { initial: Loaded; onDraftCreated: (id: string) => void }) {
  const [step, setStep] = useState<Step>(initial.pick ? (initial.draftId ? 1 : 0) : 0);
  const [pick, setPick] = useState<RecipientPick | null>(initial.pick);
  const [summary, setSummary] = useState<RecipientSummary | null>(null);
  const [subject, setSubject] = useState(initial.subject);
  const [previewText, setPreviewText] = useState(initial.previewText);
  const [blocks, setBlocks] = useState<EmailBlock[]>(initial.blocks ?? []);
  const mode = initial.mode;

  // ── Autosave to a server draft ──────────────────────────────────────
  const [draftId, setDraftId] = useState<string | null>(initial.draftId);
  const [saveStatus, setSaveStatus] = useState<"saving" | "saved" | "error" | null>(null);
  const opened = useRef(JSON.stringify({ pick: initial.pick, subject: initial.subject, previewText: initial.previewText, blocks: initial.blocks ?? [] }));
  const [composerTouched, setComposerTouched] = useState(false);
  const snapshot = JSON.stringify({ pick, subject, previewText, blocks });
  const saving = useRef<Promise<string | null> | null>(null);
  const lastSaved = useRef<string>(opened.current);

  const saveNow = useCallback(async (): Promise<string | null> => {
    if (initial.locked) return draftId;
    if (saving.current) await saving.current;
    const body = {
      id: draftId ?? undefined,
      subject,
      previewText: previewText || null,
      blocks,
      mode,
      pick,
      pickLabel: summary?.label ?? null,
      pickCount: summary?.count ?? null,
    };
    const run = (async () => {
      setSaveStatus("saving");
      try {
        const r = await fetch("/api/emails/drafts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const res = await r.json().catch(() => ({}));
        if (!r.ok) { setSaveStatus("error"); return null; }
        lastSaved.current = snapshot;
        setSaveStatus("saved");
        if (!draftId && typeof res.id === "string") { setDraftId(res.id); onDraftCreated(res.id); }
        return (res.id as string) ?? draftId;
      } catch {
        setSaveStatus("error");
        return null;
      }
    })();
    saving.current = run;
    const id = await run;
    saving.current = null;
    return id;
  }, [draftId, subject, previewText, blocks, mode, pick, summary, snapshot, initial.locked, onDraftCreated]);

  useEffect(() => {
    if (initial.locked) return;
    if (snapshot === lastSaved.current) return;
    const t = setTimeout(() => { void saveNow(); }, 1200);
    return () => clearTimeout(t);
  }, [snapshot, saveNow, initial.locked]);

  // ── Step gates ──────────────────────────────────────────────────────
  const hasRecipients = !!pick && !!summary && summary.count > 0;
  const hasSubject = subject.trim().length > 0;
  const hasBody = blocks.length > 0;
  const canReach = (s: Step) => s === 0 || (s === 1 && !!pick) || (s >= 2 && !!pick && hasSubject && hasBody);

  if (initial.locked) {
    return (
      <div className="max-w-3xl">
        <PageHeader title="New email" />
        <p className="text-sm text-text-primary bg-app-bg border border-app-border rounded-lg px-3 py-2">{initial.locked}</p>
        <Link href="/dashboard/communication/results" className="inline-block mt-3 text-sm text-brand hover:underline">Go to Sent</Link>
      </div>
    );
  }

  return (
    <div className="max-w-4xl pb-24">
      <PageHeader
        title="New email"
        description={summary ? `To: ${summary.label}` : "Pick who it's for, write it, check it, send it."}
        actions={<SaveBadge status={saveStatus} />}
      />

      {initial.notice && <p className="mb-4 text-sm text-text-primary bg-orange-accent/10 border border-orange-accent/40 rounded-lg px-3 py-2">{initial.notice}</p>}

      <ol className="flex gap-1 sm:gap-2 mb-5 overflow-x-auto" aria-label="Steps">
        {STEPS.map((label, i) => {
          const s = i as Step;
          const done = i < step;
          const reachable = canReach(s);
          return (
            <li key={label} className="shrink-0">
              <button
                type="button"
                disabled={!reachable}
                onClick={() => setStep(s)}
                aria-current={step === s ? "step" : undefined}
                className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border ${
                  step === s ? "bg-charcoal text-white border-charcoal" : done ? "bg-surface border-app-border text-text-primary" : "bg-surface border-app-border text-text-muted"
                } disabled:opacity-50`}
              >
                <span className={`h-5 w-5 rounded-full grid place-items-center text-xs ${step === s ? "bg-white/20" : "bg-app-bg"}`}>{done ? <Check className="h-3 w-3" /> : i + 1}</span>
                {label}
              </button>
            </li>
          );
        })}
      </ol>

      {step === 0 && (
        <>
          <RecipientPicker pick={pick} mode={mode} onChange={setPick} onSummary={setSummary} />
          <StepNav next={() => setStep(1)} nextLabel="Write the email" nextDisabled={!hasRecipients} />
        </>
      )}

      {step === 1 && (
        <>
          <EmailComposer
            initialSubject={subject}
            initialPreviewText={previewText}
            initialBlocks={composerTouched ? blocks : initial.blocks}
            saveStatus={saveStatus}
            onChange={({ subject: s, previewText: p, blocks: b }) => {
              setSubject(s);
              setPreviewText(p);
              setBlocks(b);
              setComposerTouched(true);
            }}
            onSendTest={sendTestEmail}
          />
          <StepNav
            back={() => setStep(0)}
            next={() => setStep(2)}
            nextLabel="Preview and test"
            nextDisabled={!hasSubject || !hasBody}
            hint={!hasSubject ? "Add a subject to continue." : undefined}
          />
        </>
      )}

      {step === 2 && (
        <PreviewStep subject={subject} previewText={previewText} blocks={blocks} summary={summary} back={() => setStep(1)} next={() => setStep(3)} />
      )}

      {step === 3 && (
        <SendStep
          summary={summary}
          subject={subject}
          hasRecipients={hasRecipients}
          ensureSaved={saveNow}
          back={() => setStep(2)}
          editRecipients={() => setStep(0)}
        />
      )}
    </div>
  );
}

function SaveBadge({ status }: { status: "saving" | "saved" | "error" | null }) {
  if (!status) return null;
  return (
    <span className={`text-sm ${status === "error" ? "text-red-700" : "text-text-muted"}`} role="status">
      {status === "saving" ? "Saving…" : status === "saved" ? "Draft saved" : "Not saved — check your connection"}
    </span>
  );
}

function StepNav({ back, next, nextLabel, nextDisabled, hint }: { back?: () => void; next?: () => void; nextLabel?: string; nextDisabled?: boolean; hint?: string }) {
  return (
    <div className="mt-5 flex items-center justify-between gap-3 flex-wrap">
      {back ? (
        <button type="button" onClick={back} className="inline-flex items-center gap-1.5 text-sm px-3 py-2 rounded-lg border border-app-border hover:bg-app-bg">
          <ArrowLeft className="h-4 w-4" /> Back
        </button>
      ) : <span />}
      <div className="flex items-center gap-3">
        {hint && nextDisabled && <span className="text-sm text-text-muted">{hint}</span>}
        {next && (
          <button type="button" onClick={next} disabled={nextDisabled} className="inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-50">
            {nextLabel} <ArrowRight className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}

function PreviewStep({ subject, previewText, blocks, summary, back, next }: {
  subject: string; previewText: string; blocks: EmailBlock[]; summary: RecipientSummary | null; back: () => void; next: () => void;
}) {
  const [view, setView] = useState<"desktop" | "phone">("desktop");
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const runTest = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const r = await sendTestEmail({ subject, previewText, blocks });
      setTestMsg({ ok: true, text: r?.message ?? "Test email sent to you." });
    } catch (e) {
      setTestMsg({ ok: false, text: e instanceof Error ? e.message : "Test send failed." });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div role="radiogroup" aria-label="Preview size" className="inline-flex p-1 rounded-lg bg-app-bg border border-app-border">
          {([["desktop", "Desktop", Monitor], ["phone", "Phone", Smartphone]] as const).map(([v, label, Icon]) => (
            <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => setView(v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm ${view === v ? "bg-surface shadow-sm font-medium text-text-primary" : "text-text-muted"}`}>
              <Icon className="h-4 w-4" /> {label}
            </button>
          ))}
        </div>
        <button type="button" onClick={runTest} disabled={testing} className="inline-flex items-center gap-1.5 text-sm px-3 py-2 rounded-lg border border-app-border hover:bg-app-bg disabled:opacity-50">
          {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send me a test
        </button>
      </div>
      {testMsg && <p className={`text-sm rounded-lg px-3 py-2 border ${testMsg.ok ? "bg-lime-accent/10 border-lime-accent text-text-primary" : "bg-red-50 border-red-200 text-red-700"}`}>{testMsg.text}</p>}
      {summary && <p className="text-sm text-text-muted">To: {summary.label} · {summary.count} {summary.count === 1 ? "person" : "people"}. Personal fields fill in per person when it sends.</p>}
      <RenderedPreview blocks={blocks} subject={subject} previewText={previewText} mode={view} />
      <StepNav back={back} next={next} nextLabel="Continue to send" />
    </div>
  );
}

function SendStep({ summary, subject, hasRecipients, ensureSaved, back, editRecipients }: {
  summary: RecipientSummary | null; subject: string; hasRecipients: boolean;
  ensureSaved: () => Promise<string | null>; back: () => void; editRecipients: () => void;
}) {
  const [when, setWhen] = useState<"now" | "later">("now");
  const [at, setAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Exclude<SendOutcome, { kind: "not_sent" }> | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const draftIdRef = useRef<string | null>(null);

  const scheduledDate = useMemo(() => (at ? new Date(at) : null), [at]);
  const scheduleValid = !!scheduledDate && !Number.isNaN(scheduledDate.getTime()) && scheduledDate.getTime() > Date.now() + 60_000;
  const count = summary?.count ?? 0;

  // The email's status right now, read from the server — the only thing
  // that may decide "it went out" or "it didn't" after a request failed.
  const readStatus = async (id: string) => {
    const r = await fetch(`/api/emails/drafts/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (!r.ok) throw new Error("status unavailable");
    const b = await r.json();
    return { status: typeof b?.draft?.status === "string" ? b.draft.status : null, scheduledFor: b?.draft?.scheduledFor ?? null };
  };

  const settle = (outcome: SendOutcome) => {
    if (outcome.kind === "not_sent") { setErr(outcome.error); setDone(null); return; }
    setErr(null);
    setDone(outcome);
  };

  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const id = await ensureSaved();
      if (!id) { setErr("The draft could not be saved. Check your connection and try again."); return; }
      draftIdRef.current = id;
      const outcome = await sendWithRecovery({
        announcementId: id,
        post: async (): Promise<SendResponse> => {
          // Stop waiting at 30s and ask for the status instead: a request
          // the platform kills never answers, and the email may be out.
          const ctrl = new AbortController();
          const timer = setTimeout(() => ctrl.abort(), SEND_REQUEST_TIMEOUT_MS);
          try {
            const r = await fetch("/api/emails/send-draft", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ draftId: id, scheduledFor: when === "later" && scheduledDate ? scheduledDate.toISOString() : null }),
              signal: ctrl.signal,
            });
            const body = await r.json().catch(() => null);
            return { ok: r.ok, status: r.status, body };
          } finally {
            clearTimeout(timer);
          }
        },
        getStatus: () => readStatus(id),
      });
      settle(outcome);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const recheck = async () => {
    const id = draftIdRef.current;
    if (!id) return;
    setRechecking(true);
    try {
      settle(await sendWithRecovery({ announcementId: id, post: async () => { throw new Error("check only"); }, getStatus: () => readStatus(id) }));
    } finally {
      setRechecking(false);
    }
  };

  if (done) return <SendDone outcome={done} subject={subject} summary={summary} fallbackCount={count} recheck={recheck} rechecking={rechecking} />;

  return (
    <div className="space-y-4">
      <div className="bg-surface border border-app-border rounded-xl p-4 space-y-1">
        <p className="text-sm text-text-muted">To</p>
        <p className="text-base font-semibold text-text-primary">{summary ? `${summary.label} · ${count} ${count === 1 ? "person" : "people"}` : "—"}</p>
        <button type="button" onClick={editRecipients} className="text-sm text-brand hover:underline">Change recipients</button>
        <p className="text-sm text-text-muted pt-2">Subject</p>
        <p className="text-base text-text-primary">{subject || "—"}</p>
      </div>

      <fieldset className="bg-surface border border-app-border rounded-xl p-4 space-y-3">
        <legend className="sr-only">When</legend>
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input type="radio" name="when" checked={when === "now"} onChange={() => setWhen("now")} /> Send now
        </label>
        <label className="flex items-center gap-2 text-sm text-text-primary">
          <input type="radio" name="when" checked={when === "later"} onChange={() => setWhen("later")} /> Schedule for later
        </label>
        {when === "later" && (
          <div className="pl-6 space-y-1 max-w-sm">
            <DateTimeField value={at} onChange={setAt} />
            <p className="text-xs text-text-muted">Your local time. The group is checked again when it sends.</p>
          </div>
        )}
      </fieldset>

      {err && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{err}</p>}

      {confirming ? (
        <div className="bg-orange-accent/10 border border-orange-accent/40 rounded-xl p-4 space-y-3" role="alertdialog" aria-label="Confirm send">
          <p className="text-sm text-text-primary">
            {when === "now"
              ? `Send “${subject}” to ${count} ${count === 1 ? "person" : "people"} now? This can't be undone.`
              : `Schedule “${subject}” for ${scheduledDate?.toLocaleString()}? You can cancel it from Sent until then.`}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={go} disabled={busy} className="inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-50">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : when === "now" ? <Send className="h-4 w-4" /> : <Clock className="h-4 w-4" />}
              {when === "now" ? "Yes, send it" : "Yes, schedule it"}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="text-sm px-3 py-2 rounded-lg border border-app-border hover:bg-app-bg">Not yet</button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <button type="button" onClick={back} className="inline-flex items-center gap-1.5 text-sm px-3 py-2 rounded-lg border border-app-border hover:bg-app-bg">
            <ArrowLeft className="h-4 w-4" /> Back
          </button>
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={!hasRecipients || (when === "later" && !scheduleValid)}
            className="inline-flex items-center gap-1.5 text-sm px-4 py-2 rounded-lg bg-brand text-white font-medium hover:bg-brand-hover disabled:opacity-50"
          >
            {when === "now" ? <><Send className="h-4 w-4" /> Send to {count} {count === 1 ? "person" : "people"}</> : <><Clock className="h-4 w-4" /> Schedule</>}
          </button>
        </div>
      )}
      {when === "later" && at && !scheduleValid && <p className="text-sm text-text-muted">Pick a time at least a minute from now.</p>}
    </div>
  );
}

// After Send. Every branch here comes from the server — a 2xx answer, or
// the email's status read back after the request failed — so the page
// never says "failed" about an email that went out, and never offers a
// Send button for one that may have.
function SendDone({ outcome, subject, summary, fallbackCount, recheck, rechecking }: {
  outcome: Exclude<SendOutcome, { kind: "not_sent" }>;
  subject: string;
  summary: RecipientSummary | null;
  fallbackCount: number;
  recheck: () => void;
  rechecking: boolean;
}) {
  const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
  const batchHref = (id: string | null) => (id ? `/dashboard/communication/results/${encodeURIComponent(id)}` : "/dashboard/communication/results");

  let title: string;
  let text: string;
  let href = "/dashboard/communication/results";
  let linkLabel = "Open Sent";
  let icon = <Check className="h-5 w-5 text-brand" />;

  switch (outcome.kind) {
    case "scheduled":
      title = "Scheduled";
      text = `“${subject}” will go to ${summary?.label ?? "your recipients"}${outcome.scheduledFor ? ` on ${new Date(outcome.scheduledFor).toLocaleString()}` : ""}. The group is checked again then, so new registrants are included and anyone who unsubscribes is not.`;
      linkLabel = "See scheduled emails";
      break;
    case "sent": {
      const n = outcome.count ?? fallbackCount;
      href = batchHref(outcome.batchId);
      linkLabel = "Watch it on Sent";
      if (outcome.queued) {
        title = outcome.count === null ? "Sent — delivering now" : `Sending to ${people(n)}`;
        text = outcome.count === null
          ? `“${subject}” went out and is being delivered. Sent shows each email as it's delivered. Don't send it again.`
          : `“${subject}” is queued for ${people(n)}. Delivery takes a few minutes; Sent shows each email as it goes.`;
      } else {
        title = "Sent";
        text = `“${subject}” went to ${people(n)}.`;
        linkLabel = "See results";
      }
      break;
    }
    case "sending":
      title = "Sending — still being prepared";
      text = `“${subject}” was started and is still being prepared. Check Sent in a minute; if it stopped partway, it's finished automatically within about 15 minutes, without sending anyone a second copy. Don't send it again.`;
      href = batchHref(outcome.batchId);
      linkLabel = "Open Sent";
      icon = <Loader2 className="h-5 w-5 text-brand animate-spin" />;
      break;
    case "unknown":
      title = "We couldn't confirm it";
      text = `${outcome.error} Sending it again could reach people twice.`;
      icon = <Clock className="h-5 w-5 text-orange-accent" />;
      break;
  }

  return (
    <div className="bg-surface border border-app-border rounded-xl p-6 space-y-3" role="status">
      <p className="text-lg font-semibold text-text-primary flex items-center gap-2">{icon}{title}</p>
      <p className="text-sm text-text-muted">{text}</p>
      <div className="flex gap-2 flex-wrap">
        <Link href={href} className="text-sm px-3 py-2 rounded-lg bg-brand text-white hover:bg-brand-hover">{linkLabel}</Link>
        {(outcome.kind === "unknown" || outcome.kind === "sending") && (
          <button type="button" onClick={recheck} disabled={rechecking} className="inline-flex items-center gap-1.5 text-sm px-3 py-2 rounded-lg border border-app-border hover:bg-app-bg disabled:opacity-50">
            {rechecking && <Loader2 className="h-4 w-4 animate-spin" />} Check again
          </button>
        )}
        <Link href="/dashboard/communication/email/new" className="text-sm px-3 py-2 rounded-lg border border-app-border hover:bg-app-bg">Write another</Link>
      </div>
    </div>
  );
}
