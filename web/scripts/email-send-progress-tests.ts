// Tests for what happens after New email's Send button (lib/emailSendProgress).
//
// The incident (2026-12-04): a send to 142 people rendered every row one
// after another, was stamped SENT, and the request was killed before it
// answered. The page said "Send failed." for an email that went out.
// These tests cover the two halves of the fix:
//   - a large send only queues, renders in parallel, and answers quickly;
//   - a request that dies or times out is checked against the email's real
//     status, and nothing offers a resend that could reach people twice.
// Plus the Sent page's live progress. Pure + source checks — no database.
//   npx tsx scripts/email-send-progress-tests.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  NEW_EMAIL_INLINE_MAX,
  RENDER_CONCURRENCY,
  SEND_REQUEST_TIMEOUT_MS,
  PROGRESS_POLL_MS,
  mapWithConcurrency,
  shouldQueueOnly,
  outcomeFromStatus,
  sendWithRecovery,
  batchProgress,
  batchIdFor,
  isStuckSending,
  stuckSendingCutoff,
  STUCK_SENDING_AFTER_MS,
  type SendResponse,
} from "../lib/emailSendProgress";

const ROOT = join(__dirname, "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

let pass = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { pass++; console.log(`  ✓ ${label}`); return; }
  failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ID = "cmx87zsjm0005n19pb1hx0g6z";

async function main() {
  console.log("\nLarge sends only queue");
  check("cutoff is about 20", NEW_EMAIL_INLINE_MAX === 20);
  check("142 people → queue only", shouldQueueOnly(142, NEW_EMAIL_INLINE_MAX));
  check("21 people → queue only", shouldQueueOnly(21, NEW_EMAIL_INLINE_MAX));
  check("20 people → inline", !shouldQueueOnly(20, NEW_EMAIL_INLINE_MAX));
  check("3 people → inline", !shouldQueueOnly(3, NEW_EMAIL_INLINE_MAX));

  console.log("\nA large send answers quickly");
  {
    // The incident's shape: 142 rows, each taking real time to personalise
    // and render. One after another this is 142 × 40ms ≈ 5.7s; in parallel
    // it must be a fraction of that.
    const rows = Array.from({ length: 142 }, (_, i) => i);
    let inFlight = 0;
    let maxInFlight = 0;
    const t0 = Date.now();
    const out = await mapWithConcurrency(rows, RENDER_CONCURRENCY, async (i) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(40);
      inFlight--;
      return `row-${i}`;
    });
    const ms = Date.now() - t0;
    check("142 rows rendered in well under the sequential time", ms < 1500, `${ms}ms`);
    check("never more than RENDER_CONCURRENCY at once (pooler-safe)", maxInFlight <= RENDER_CONCURRENCY, `${maxInFlight}`);
    check("every row rendered, in order", out.length === 142 && out[0] === "row-0" && out[141] === "row-141");
    check("an empty list finishes", (await mapWithConcurrency([], 10, async () => 1)).length === 0);
    let threw = false;
    try { await mapWithConcurrency([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error("boom"); return n; }); } catch { threw = true; }
    check("a render error is not swallowed (the claim is reverted upstream)", threw);

    // The answer the page gets back for a queued send.
    const outcome = await sendWithRecovery({
      announcementId: ID,
      post: async () => ({ ok: true, status: 200, body: { ok: true, status: "SENT", queued: true, count: 142, sendBatchId: batchIdFor(ID) } }),
      getStatus: async () => { throw new Error("must not be asked"); },
    });
    check("page shows 'Sending to 142 people' (queued, count 142)", outcome.kind === "sent" && outcome.queued && outcome.count === 142, JSON.stringify(outcome));
    check("…with a link to that batch on Sent", outcome.kind === "sent" && outcome.batchId === `ann-${ID}`);

    const route = src("app/api/emails/send-draft/route.ts");
    check("send route passes the New email cutoff to dispatch", /dispatchAnnouncement\(\{[^}]*inlineMax: NEW_EMAIL_INLINE_MAX/.test(route));
    check("send route tells the page it was queued", route.includes("queued,") && route.includes("count:"));
    const dispatch = src("lib/announcementDispatch.ts");
    check("dispatch decides with shouldQueueOnly and the caller's cutoff", dispatch.includes("shouldQueueOnly(targets.length, args.inlineMax ?? INLINE_DISPATCH_MAX)"));
    check("queue path renders in parallel", dispatch.includes("mapWithConcurrency<DispatchTarget, EnqueueRow>(targets, RENDER_CONCURRENCY"));
    check("other callers keep the old cutoff by default", dispatch.includes("args.inlineMax ?? INLINE_DISPATCH_MAX"));
  }

  console.log("\nA timed-out request shows the true status");
  {
    let statusAsked = 0;
    const sentStatus = async () => { statusAsked++; return { status: "SENT" }; };

    // The exact incident: the request never answers (the page's 30s abort fires).
    const timedOut = await sendWithRecovery({
      announcementId: ID,
      post: async () => { await sleep(5); const e = new Error("The user aborted a request."); e.name = "AbortError"; throw e; },
      getStatus: sentStatus,
    });
    check("timed out + status SENT → 'Sent — delivering now', not 'Send failed'", timedOut.kind === "sent" && timedOut.queued && timedOut.count === null, JSON.stringify(timedOut));
    check("…links to the batch on Sent", timedOut.kind === "sent" && timedOut.batchId === `ann-${ID}`);
    check("…after reading the real status", statusAsked === 1);

    const gateway = await sendWithRecovery({
      announcementId: ID,
      post: async (): Promise<SendResponse> => ({ ok: false, status: 504, body: null }),
      getStatus: sentStatus,
    });
    check("platform 504 with no body + SENT → sent", gateway.kind === "sent");

    const html502 = await sendWithRecovery({
      announcementId: ID,
      post: async (): Promise<SendResponse> => ({ ok: false, status: 502, body: { error: "Bad gateway" } }),
      getStatus: sentStatus,
    });
    check("502 with an error body is still checked, not believed", html502.kind === "sent");

    const already = await sendWithRecovery({
      announcementId: ID,
      post: async (): Promise<SendResponse> => ({ ok: false, status: 409, body: { error: "This email was already sent.", code: "NOT_EDITABLE" } }),
      getStatus: sentStatus,
    });
    check("pressing Send again on a sent email → shows sent, not an error", already.kind === "sent");

    const stillDraft = await sendWithRecovery({
      announcementId: ID,
      post: async () => { throw new TypeError("Failed to fetch"); },
      getStatus: async () => ({ status: "DRAFT" }),
    });
    check("connection lost + still a draft → not sent, safe to retry", stillDraft.kind === "not_sent");

    const preparing = await sendWithRecovery({
      announcementId: ID,
      post: async () => { throw new TypeError("Failed to fetch"); },
      getStatus: async () => ({ status: "SENDING" }),
    });
    check("timed out mid-preparation → 'still being prepared', no resend", preparing.kind === "sending" && preparing.batchId === `ann-${ID}`);

    const blind = await sendWithRecovery({
      announcementId: ID,
      post: async () => { throw new TypeError("Failed to fetch"); },
      getStatus: async () => { throw new TypeError("Failed to fetch"); },
    });
    check("can't reach the server at all → 'couldn't confirm', never 'failed'", blind.kind === "unknown" && /check sent/i.test(blind.kind === "unknown" ? blind.error : ""));

    const scheduled = await sendWithRecovery({
      announcementId: ID,
      post: async () => { throw new TypeError("Failed to fetch"); },
      getStatus: async () => ({ status: "SCHEDULED", scheduledFor: "2026-12-05T15:00:00.000Z" }),
    });
    check("a schedule request that died but landed → scheduled", scheduled.kind === "scheduled" && scheduled.scheduledFor === "2026-12-05T15:00:00.000Z");

    let asked = false;
    const refused = await sendWithRecovery({
      announcementId: ID,
      post: async (): Promise<SendResponse> => ({ ok: false, status: 400, body: { error: "Add a subject before sending." } }),
      getStatus: async () => { asked = true; return { status: "DRAFT" }; },
    });
    check("a clean refusal shows the server's reason", refused.kind === "not_sent" && refused.error === "Add a subject before sending.");
    check("…without a status round trip", !asked);

    check("unknown status values are 'unknown', never 'not sent'", outcomeFromStatus({ announcementId: ID, status: "CANCELED" }).kind === "unknown");
    check("request timeout is 30s", SEND_REQUEST_TIMEOUT_MS === 30_000);

    const page = src("app/dashboard/communication/email/new/page.tsx");
    const step = page.slice(page.indexOf("function SendStep("), page.indexOf("function SendDone("));
    const done = page.slice(page.indexOf("function SendDone("));
    check("page sends through sendWithRecovery", step.includes("sendWithRecovery({"));
    check("page aborts a hung request", step.includes("new AbortController()") && step.includes("SEND_REQUEST_TIMEOUT_MS"));
    check("page reads the real status from the draft route", step.includes("/api/emails/drafts/"));
    check("page no longer says 'Send failed' on a dead request", !step.includes("Send failed"));
    check("the done view has no Send button and does not post", !done.includes("/api/emails/send-draft") && !/Yes, send it/.test(done));
    check("the done view links to Sent", done.includes("/dashboard/communication/results"));
    check("draft route returns status for the check", src("app/api/emails/drafts/[id]/route.ts").includes("status: row.status"));
  }

  console.log("\nSent page live progress");
  {
    const start = batchProgress({ intended: 142, queued: 142, sent: 0, delivered: 0, bounced: 0, failed: 0, skipped: 0 });
    check("just queued: 0% and not done", start.percentDone === 0 && !start.done && start.queued === 142);
    const mid = batchProgress({ intended: 142, queued: 71, sent: 71, delivered: 40, bounced: 0, failed: 0, skipped: 0 });
    check("half drained: 50%", mid.percentDone === 50 && !mid.done);
    const end = batchProgress({ intended: 142, queued: 0, sent: 141, delivered: 137, bounced: 1, failed: 0, skipped: 1 });
    check("drained: 100%, done, delivered 137, bounced 1", end.percentDone === 100 && end.done && end.delivered === 137 && end.bounced === 1);
    check("skipped rows don't count toward the total", end.total === 141);
    const empty = batchProgress({ intended: 2, queued: 0, sent: 0, delivered: 0, bounced: 0, failed: 0, skipped: 2 });
    check("all skipped: done, nothing to show", empty.done && empty.total === 0);

    const list = src("app/dashboard/communication/results/page.tsx");
    const one = src("app/dashboard/communication/results/[batchId]/page.tsx");
    check("Sent list shows progress for sending batches", list.includes("<BatchProgress counts={b.counts} compact />"));
    check("Sent list refreshes while any batch is sending", list.includes('list.some((b) => b.state === "SENDING")') && list.includes("PROGRESS_POLL_MS"));
    check("batch page shows queued/sent/delivered/bounced", one.includes("<BatchProgress counts={data.counts} />"));
    check("batch page refreshes while sending", one.includes('d.state === "SENDING"') && one.includes("PROGRESS_POLL_MS"));
    check("batch page waits on a send still being prepared instead of 'Not found'", one.includes("This email is being prepared"));
    check("poll interval is sane", PROGRESS_POLL_MS >= 5_000 && PROGRESS_POLL_MS <= 30_000);
    const bar = src("components/emails/BatchProgress.tsx");
    check("progress names all four states", ["queued", "sent", "delivered", "bounced"].every((w) => bar.includes(`</strong> ${w}`)));
    check("progress text is not below 12px", !/text-\[(\d|1[01])px\]/.test(bar));
  }

  console.log("\nAn email stuck in SENDING is finished, never sent twice");
  {
    const now = new Date("2026-12-04T00:30:00Z");
    const ago = (min: number) => new Date(now.getTime() - min * 60_000);
    check("stuck threshold is 10 minutes", STUCK_SENDING_AFTER_MS === 10 * 60_000);
    check("cutoff is now − 10 min", stuckSendingCutoff(now).getTime() === ago(10).getTime());
    check("SENDING, no batch, 11 min old → stuck", isStuckSending({ status: "SENDING", sendBatchId: null, updatedAt: ago(11) }, now));
    check("SENDING, no batch, 2 min old → still in progress, left alone", !isStuckSending({ status: "SENDING", sendBatchId: null, updatedAt: ago(2) }, now));
    check("SENT with a batch → not stuck", !isStuckSending({ status: "SENT", sendBatchId: `ann-${ID}`, updatedAt: ago(60) }, now));
    check("SENDING with a batch (handed off) → not stuck", !isStuckSending({ status: "SENDING", sendBatchId: `ann-${ID}`, updatedAt: ago(60) }, now));
    check("deleted → not stuck", !isStuckSending({ status: "SENDING", sendBatchId: null, updatedAt: ago(60), deletedAt: ago(30) }, now));
    check("a draft is never 'stuck'", !isStuckSending({ status: "DRAFT", sendBatchId: null, updatedAt: ago(60) }, now));

    const dispatch = src("lib/announcementDispatch.ts");
    const claim = dispatch.slice(dispatch.indexOf("const claim = await prisma.announcement.updateMany"), dispatch.indexOf("if (claim.count === 0)"));
    check("the claim stays atomic: one conditional updateMany", claim.includes("updateMany") && claim.includes("sendBatchId: null"));
    check("the claim takes stuck SENDING only when asked, and only older than the cutoff",
      claim.includes('args.reclaimStuckBefore ? [{ status: "SENDING", updatedAt: { lt: args.reclaimStuckBefore } }] : []'));
    check("a fresh SENDING claim bumps updatedAt (a live send is never 'stuck')", claim.includes("updatedAt: new Date()"));
    check("batch id is deterministic per email, so rows already written collide", dispatch.includes("const sendBatchId = `ann-${announcementId}`;"));
    check("queued rows carry the dedupe key the unique index checks", dispatch.includes("dedupeKey: t.dedupeKey,"));
    check("a collision on enqueue counts as duplicate, never re-inserted", src("lib/enqueueEmailSend.ts").includes("result.duplicate++"));

    const cron = src("app/api/cron/email-queue/route.ts");
    check("queue worker looks for stuck SENDING emails past the cutoff",
      cron.includes('status: "SENDING", sendBatchId: null, updatedAt: { lt: stuckBefore }') && cron.includes("stuckSendingCutoff(new Date())"));
    check("…and re-claims with the same cutoff", cron.includes("reclaimStuckBefore: stuckBefore"));
    check("…queueing every row, never delivering inline in the worker", cron.includes("inlineMax: 0"));
    check("…a few per tick", /take: 10,\s*select: \{ id: true \},\s*\}\);\s*const recoveredResults/.test(cron));
    check("…and reports what it recovered", cron.includes("stuckRecovered: recoveredResults"));
    check("New email (user-driven) never re-claims a stuck email", !src("app/api/emails/send-draft/route.ts").includes("reclaimStuckBefore"));
    check("queue path with cutoff 0 queues any non-empty send", shouldQueueOnly(1, 0));
    const page = src("app/dashboard/communication/email/new/page.tsx");
    check("the 'still being prepared' message says it finishes on its own", page.includes("it's finished automatically within about 15 minutes"));
  }

  console.log(`\n${pass} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const f of failures) console.log(`  ✗ ${f}`);
    process.exit(1);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
