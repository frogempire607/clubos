"use client";

// Every email send this club has made, newest first. The answer to
// "I emailed 77 members from the Members tab and can't find the results
// anywhere" — bulk sends create no Announcement row, so nothing linked
// to them until this page existed.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Mail, Clock, PenSquare } from "lucide-react";
import { batchStateLabel, type BatchState } from "@/lib/emailResults";
import PageHeader from "@/components/PageHeader";
import BatchProgress from "@/components/emails/BatchProgress";
import { PROGRESS_POLL_MS } from "@/lib/emailSendProgress";

interface Batch {
  sendBatchId: string;
  subject: string;
  kind: string;
  announcementId: string | null;
  fromName: string | null;
  sentByName: string | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  state: BatchState;
  counts: {
    intended: number;
    sent: number;
    delivered: number;
    opened: number;
    bounced: number;
    failed: number;
    queued: number;
    skipped: number;
    trackingCapable: number;
  };
}

const TONE: Record<BatchState, string> = {
  SENDING: "bg-orange-accent/15 text-charcoal border-orange-accent",
  SENT: "bg-lime-accent/20 text-charcoal border-lime-accent",
  PROBLEMS: "bg-red-50 text-red-700 border-red-200",
  NOTHING_SENT: "bg-app-bg text-text-muted border-app-border",
};

interface Scheduled {
  id: string;
  subject: string;
  scheduledFor: string | null;
  recipientLabel: string | null;
  recipientCount: number | null;
  scheduledByName: string | null;
}

export default function EmailResultsListPage() {
  const [batches, setBatches] = useState<Batch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const [unscheduling, setUnscheduling] = useState<string | null>(null);
  const [schedErr, setSchedErr] = useState<string | null>(null);

  const loadScheduled = () => {
    // Senders without the bulk permission get a 403 here; they simply see no
    // scheduled section.
    fetch("/api/emails/scheduled")
      .then(async (r) => (r.ok ? r.json() : { scheduled: [] }))
      .then((d) => setScheduled(Array.isArray(d.scheduled) ? d.scheduled : []))
      .catch(() => setScheduled([]));
  };
  useEffect(loadScheduled, []);

  const unschedule = async (id: string) => {
    setUnscheduling(id);
    setSchedErr(null);
    const r = await fetch(`/api/emails/scheduled/${encodeURIComponent(id)}`, { method: "POST" });
    setUnscheduling(null);
    if (!r.ok) setSchedErr((await r.json().catch(() => ({}))).error ?? "Could not change that send.");
    loadScheduled();
  };

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const r = await fetch("/api/emails/batches", { cache: "no-store" });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Failed to load");
        const d = await r.json();
        if (stop) return;
        const list: Batch[] = Array.isArray(d.batches) ? d.batches : [];
        setBatches(list);
        // Live progress: refresh while any send still has queued emails.
        if (list.some((b) => b.state === "SENDING")) timer = setTimeout(load, PROGRESS_POLL_MS);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : String(e));
      }
    };
    load();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, []);

  if (error) return <div className="p-8 text-sm text-red-600">{error}</div>;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl">
      <PageHeader
        title="Sent"
        description={<>
        Emails waiting to go out, and every batch already sent — from New email, the Members tab,
        announcements, or a price change — with what actually happened to each one.
        </>}
        actions={
          <Link href="/dashboard/communication/email/new" className="inline-flex items-center gap-1.5 text-sm px-3 py-2 rounded-lg bg-brand text-white hover:bg-brand-hover font-medium">
            <PenSquare className="h-4 w-4" /> New email
          </Link>
        }
      />

      {scheduled.length > 0 && (
        <section className="mb-6" aria-labelledby="scheduled-h">
          <h2 id="scheduled-h" className="text-sm font-semibold text-text-primary mb-2 flex items-center gap-1.5">
            <Clock className="h-4 w-4" /> Scheduled
          </h2>
          {schedErr && <p className="text-sm text-red-700 mb-2">{schedErr}</p>}
          <div className="space-y-2">
            {scheduled.map((a) => (
              <div key={a.id} className="bg-surface border border-app-border rounded-xl p-4 flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-text-primary truncate">{a.subject}</div>
                  <div className="text-xs text-text-muted">
                    {a.scheduledFor ? `Sends ${new Date(a.scheduledFor).toLocaleString()}` : "Scheduled"}
                    {a.recipientLabel && <> · to {a.recipientLabel}</>}
                    {typeof a.recipientCount === "number" && <> · about {a.recipientCount}</>}
                    {a.scheduledByName && <> · by {a.scheduledByName}</>}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={unscheduling === a.id}
                  onClick={() => unschedule(a.id)}
                  className="text-xs px-3 py-1.5 rounded-lg border border-app-border hover:bg-app-bg disabled:opacity-50 shrink-0"
                >
                  {unscheduling === a.id ? "…" : "Cancel and move to Drafts"}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {!batches ? (
        <div className="text-sm text-text-muted">Loading…</div>
      ) : batches.length === 0 ? (
        <div className="bg-surface border border-app-border rounded-xl p-8 text-center">
          <div className="mx-auto mb-3 inline-flex h-14 w-14 items-center justify-center rounded-full bg-lime-accent/20 text-charcoal">
            <Mail className="h-7 w-7" strokeWidth={2} />
          </div>
          <div className="text-sm font-medium text-text-primary mb-1">No email sends yet</div>
          <div className="text-sm text-text-muted">
            Use New email to write to an event, a class, a plan or the whole club.
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {batches.map((b) => (
            <Link
              key={b.sendBatchId}
              href={`/dashboard/communication/results/${encodeURIComponent(b.sendBatchId)}`}
              className="block bg-surface border border-app-border rounded-xl p-4 hover:bg-app-bg transition-colors"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 mb-1.5">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-text-primary truncate">{b.subject}</div>
                  <div className="text-xs text-text-muted">
                    {b.startedAt ? new Date(b.startedAt).toLocaleString() : "—"}
                    {b.sentByName && <> · sent by {b.sentByName}</>}
                    {" · "}{b.kind}
                  </div>
                </div>
                <span className={`text-xs px-2 py-0.5 rounded-full border shrink-0 ${TONE[b.state]}`}>
                  {batchStateLabel(b.state)}
                </span>
              </div>
              {b.state === "SENDING" ? (
                <BatchProgress counts={b.counts} compact />
              ) : (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
                <span><strong className="text-text-primary">{b.counts.sent}</strong> sent</span>
                <span><strong className="text-text-primary">{b.counts.delivered}</strong> delivered</span>
                {b.counts.queued > 0 && <span className="text-orange-accent"><strong>{b.counts.queued}</strong> queued</span>}
                {/* Open counts are only meaningful against the tracking-capable
                    subset, so the list never shows a bare open number. */}
                {b.counts.trackingCapable > 0 && (
                  <span><strong className="text-text-primary">{b.counts.opened}</strong> opened of {b.counts.trackingCapable} tracked</span>
                )}
                {b.counts.skipped > 0 && <span><strong className="text-text-primary">{b.counts.skipped}</strong> skipped</span>}
                {b.counts.bounced > 0 && <span className="text-red-700"><strong>{b.counts.bounced}</strong> bounced</span>}
                {b.counts.failed > 0 && <span className="text-red-700"><strong>{b.counts.failed}</strong> failed</span>}
              </div>
              )}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
