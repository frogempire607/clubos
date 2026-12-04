"use client";

// Live progress for one send: queued → sent → delivered, with bounces and
// failures called out. Used on the Sent list and on a batch's own page;
// both refresh while anything is still queued (lib/emailSendProgress).

import { batchProgress, type ProgressCounts } from "@/lib/emailSendProgress";

export default function BatchProgress({ counts, compact = false }: { counts: ProgressCounts; compact?: boolean }) {
  const p = batchProgress(counts);
  if (p.total === 0) return null;
  const pct = (n: number) => `${Math.min(100, (n / p.total) * 100)}%`;
  return (
    <div className={compact ? "space-y-1" : "space-y-2"}>
      <div
        className="h-2 w-full rounded-full bg-app-bg border border-app-border overflow-hidden flex"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={p.percentDone}
        aria-label={`${p.percentDone}% of this send has left the queue`}
      >
        <div className="h-full bg-lime-accent" style={{ width: pct(p.delivered) }} />
        <div className="h-full bg-brand" style={{ width: pct(Math.max(0, p.sent - p.delivered - p.bounced)) }} />
        <div className="h-full bg-red-400" style={{ width: pct(p.bounced + p.failed) }} />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-muted">
        <span><strong className="text-text-primary">{p.queued}</strong> queued</span>
        <span><strong className="text-text-primary">{p.sent}</strong> sent</span>
        <span><strong className="text-text-primary">{p.delivered}</strong> delivered</span>
        <span className={p.bounced > 0 ? "text-red-700" : undefined}><strong>{p.bounced}</strong> bounced</span>
        {p.failed > 0 && <span className="text-red-700"><strong>{p.failed}</strong> failed</span>}
        {!p.done && <span>Updates on its own while sending</span>}
      </div>
    </div>
  );
}
