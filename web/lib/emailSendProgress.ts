// What happens after the New email page presses Send, in pure functions.
//
// 2026-12-04: a send to 142 people showed "Send failed." although it had
// worked. The route rendered every row one after another (~170ms each),
// queued them, stamped the announcement SENT at 00:12:30.6 — and the
// function hit the platform's time limit before it could answer. The
// cron delivered all 142 eight minutes later. The page had told the
// owner it failed and invited a retry.
//
// Two rules came out of that:
//   1. A large send only queues. It renders rows in parallel, hands them
//      to the email-queue worker, and answers in seconds.
//   2. The page never decides "failed" from a dead request. It asks the
//      server what the email's status is now, and only a draft that is
//      still a draft may be sent again.
//
// No prisma, no fetch: tested by scripts/email-send-progress-tests.ts.

/** New email sends inline only up to this many people; above it, rows are queued. */
export const NEW_EMAIL_INLINE_MAX = 20;

/** How many rows to personalise and render at once on the queue path. */
export const RENDER_CONCURRENCY = 10;

/** The page gives up waiting on the send request after this long and checks status instead. */
export const SEND_REQUEST_TIMEOUT_MS = 30_000;

/** Run fn over items, at most `limit` at a time, keeping the input order in the output. */
export async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

export function shouldQueueOnly(recipientCount: number, inlineMax: number): boolean {
  return recipientCount > inlineMax;
}

// ── Outcome of a send, from the email's real status ────────────────────

export type SendOutcome =
  | { kind: "sent"; queued: boolean; count: number | null; batchId: string | null }
  | { kind: "scheduled"; scheduledFor: string | null }
  | { kind: "sending"; batchId: string | null }       // claimed, rows still being written
  | { kind: "not_sent"; error: string }                // still a draft: safe to try again
  | { kind: "unknown"; error: string };                // could not find out: do NOT offer a resend

export function batchIdFor(announcementId: string): string {
  return `ann-${announcementId}`;
}

/**
 * Map an announcement's status (read after a request failed) to what the
 * page should say. `error` is what the failed request said, if anything.
 */
export function outcomeFromStatus(args: {
  announcementId: string;
  status: string | null | undefined;
  scheduledFor?: string | null;
  error?: string | null;
}): SendOutcome {
  const { announcementId, status } = args;
  switch (status) {
    case "SENT":
      return { kind: "sent", queued: true, count: null, batchId: batchIdFor(announcementId) };
    case "SENDING":
      return { kind: "sending", batchId: batchIdFor(announcementId) };
    case "SCHEDULED":
      return { kind: "scheduled", scheduledFor: args.scheduledFor ?? null };
    case "DRAFT":
      return { kind: "not_sent", error: args.error || "It wasn't sent. Nothing went out, so it's safe to try again." };
    default:
      return { kind: "unknown", error: "We couldn't confirm whether it went out. Check Sent before trying again." };
  }
}

export interface SendResponse { ok: boolean; status: number; body: Record<string, unknown> | null }

/**
 * Press Send, then work out the truth.
 *   post()      — the send request. May throw (connection drop, timeout).
 *   getStatus() — reads the email's current status. May throw too.
 * A 2xx answer is believed. Anything else — a throw, a 5xx/504 from the
 * platform, a non-JSON body, a 409 "already sent" — is checked against
 * the real status before the page says a word.
 */
export async function sendWithRecovery(args: {
  announcementId: string;
  post: () => Promise<SendResponse>;
  getStatus: () => Promise<{ status: string | null; scheduledFor?: string | null }>;
}): Promise<SendOutcome> {
  const { announcementId } = args;
  let res: SendResponse | null = null;
  try {
    res = await args.post();
  } catch {
    res = null;
  }

  if (res && res.ok && res.body) {
    const b = res.body;
    if (b.status === "SCHEDULED") return { kind: "scheduled", scheduledFor: typeof b.scheduledFor === "string" ? b.scheduledFor : null };
    return {
      kind: "sent",
      queued: b.queued === true,
      count: typeof b.count === "number" ? b.count : null,
      batchId: typeof b.sendBatchId === "string" ? b.sendBatchId : batchIdFor(announcementId),
    };
  }

  // A clean refusal (validation, permissions) never touched the email:
  // say what the server said. Every other failure is checked.
  const serverError = res?.body && typeof res.body.error === "string" ? res.body.error : null;
  if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 409 && serverError) {
    return { kind: "not_sent", error: serverError };
  }

  try {
    const s = await args.getStatus();
    return outcomeFromStatus({ announcementId, status: s.status, scheduledFor: s.scheduledFor, error: serverError });
  } catch {
    return outcomeFromStatus({ announcementId, status: null });
  }
}

// ── Live progress for a batch on the Sent page ─────────────────────────

export interface ProgressCounts { intended: number; queued: number; sent: number; delivered: number; bounced: number; failed: number; skipped: number }

export interface BatchProgress {
  total: number;          // rows that will be attempted (skipped rows excluded)
  queued: number;
  sent: number;
  delivered: number;
  bounced: number;
  failed: number;
  /** 0–100: share of attempted rows that have left the queue. */
  percentDone: number;
  done: boolean;
}

export function batchProgress(c: ProgressCounts): BatchProgress {
  const total = Math.max(0, c.intended - c.skipped);
  const handled = Math.max(0, total - c.queued);
  return {
    total,
    queued: c.queued,
    sent: c.sent,
    delivered: c.delivered,
    bounced: c.bounced,
    failed: c.failed,
    percentDone: total === 0 ? 100 : Math.round((handled / total) * 100),
    done: c.queued === 0,
  };
}

// ── Emails stuck in SENDING ────────────────────────────────────────────
//
// dispatchAnnouncement claims an email (DRAFT/SCHEDULED → SENDING) before
// it builds the rows and stamps SENT + sendBatchId after. A request killed
// in between left the email SENDING forever: nothing finished it, nothing
// put it back. No send request lives anywhere near this long (the platform
// kills functions within a minute), so SENDING with no batch past this age
// means the request that claimed it is dead. The email-queue worker
// re-claims it and finishes queueing. Rows the dead request already wrote
// share the deterministic batch id ann-<id>, so the (sendBatchId,
// dedupeKey) unique index refuses them a second time: nobody gets it twice.
export const STUCK_SENDING_AFTER_MS = 10 * 60_000;

export function stuckSendingCutoff(now: Date): Date {
  return new Date(now.getTime() - STUCK_SENDING_AFTER_MS);
}

/** Pure mirror of the claim's WHERE, for tests and for the cron's pick. */
export function isStuckSending(a: { status: string; sendBatchId: string | null; updatedAt: Date; deletedAt?: Date | null }, now: Date): boolean {
  return a.status === "SENDING" && !a.sendBatchId && !a.deletedAt && a.updatedAt.getTime() < stuckSendingCutoff(now).getTime();
}

/** How often the Sent pages refresh while something is still queued. */
export const PROGRESS_POLL_MS = 10_000;
