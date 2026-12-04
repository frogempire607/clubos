"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { EmailResultsView, type ResultCounts, type ResultRow } from "@/components/emails/EmailResultsView";
import { batchStateLabel, type BatchState } from "@/lib/emailResults";
import PageHeader from "@/components/PageHeader";
import BatchProgress from "@/components/emails/BatchProgress";
import { PROGRESS_POLL_MS } from "@/lib/emailSendProgress";

interface Batch {
  sendBatchId: string;
  subject: string;
  kind: string;
  fromName: string | null;
  announcementId: string | null;
  sentByName: string | null;
  startedAt: string;
  lastActivityAt: string;
}

export default function BatchResultsPage({ params }: { params: { batchId: string } }) {
  const [data, setData] = useState<null | {
    batch: Batch;
    counts: ResultCounts;
    state: BatchState;
    rows: ResultRow[];
  }>(null);
  const [error, setError] = useState<string | null>(null);
  // A New email send that was started but whose rows aren't written yet
  // has no rows to show: say so and keep checking, rather than "Not found".
  const [preparing, setPreparing] = useState(false);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = async () => {
      try {
        const r = await fetch(`/api/emails/batches/${encodeURIComponent(params.batchId)}`, { cache: "no-store" });
        if (r.status === 404 && params.batchId.startsWith("ann-")) {
          if (!stop) { setPreparing(true); timer = setTimeout(load, PROGRESS_POLL_MS); }
          return;
        }
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Failed to load");
        const d = await r.json();
        if (stop) return;
        setPreparing(false);
        setData(d);
        // Keep refreshing while anything is still queued.
        if (d.state === "SENDING") timer = setTimeout(load, PROGRESS_POLL_MS);
      } catch (e) {
        if (!stop) setError(e instanceof Error ? e.message : String(e));
      }
    };
    load();
    return () => { stop = true; if (timer) clearTimeout(timer); };
  }, [params.batchId]);

  if (error) return <div className="p-8 text-sm text-red-600">{error}</div>;
  if (preparing && !data) {
    return (
      <div className="p-8 space-y-2 max-w-xl">
        <p className="text-base font-semibold text-text-primary">This email is being prepared</p>
        <p className="text-sm text-text-muted">It was started and its emails are being queued. This page checks again on its own. Don&apos;t send it again.</p>
        <Link href="/dashboard/communication/results" className="text-sm text-brand hover:underline">Back to Sent</Link>
      </div>
    );
  }
  if (!data) return <div className="p-8 text-sm text-text-muted">Loading…</div>;

  const b = data.batch;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl">
      <div className="mb-4">
        <Link href="/dashboard/communication/results" className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text-primary">
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={2} /> Email sends
        </Link>
      </div>

      <PageHeader
        title={b.subject}
        description={<>
        {batchStateLabel(data.state)} · started {new Date(b.startedAt).toLocaleString()}
        {b.sentByName && <> · sent by {b.sentByName}</>}
        {" · "}{b.kind}
        {b.announcementId && (
          <>
            {" · "}
            <Link href={`/dashboard/communication/campaigns/${b.announcementId}`} className="text-brand hover:underline">
              from an announcement
            </Link>
          </>
        )}
        </>}
      />

      {(data.state === "SENDING" || data.counts.queued > 0) && (
        <div className="bg-surface border border-app-border rounded-xl p-4 mb-4">
          <p className="text-sm font-medium text-text-primary mb-2">Delivering now</p>
          <BatchProgress counts={data.counts} />
        </div>
      )}

      <EmailResultsView counts={data.counts} rows={data.rows} />
    </div>
  );
}
