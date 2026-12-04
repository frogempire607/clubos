import { timingSafeEqual } from "crypto";
import { queuePickupWhere } from "@/lib/emailQueue";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { sendClubEmail, type EmailKind } from "@/lib/sendClubEmail";
import { dispatchAnnouncement } from "@/lib/announcementDispatch";
import { stuckSendingCutoff } from "@/lib/emailSendProgress";

// POST|GET /api/cron/email-queue
//
// Drains EmailSend rows still in status='QUEUED' by re-invoking
// sendClubEmail(). Two safety nets rely on this:
//   1. sendClubEmail inserts BEFORE dispatch, so a crash/timeout between
//      insert and provider call leaves a QUEUED row here.
//   2. The Members-page bulk-email endpoint dispatches inline in a loop
//      today; a serverless timeout mid-loop leaves the tail as QUEUED
//      rows. This worker finishes them without ever running twice on the
//      same row (the (sendBatchId, dedupeKey) partial unique index means
//      a duplicate attempt would P2002).
//
// Auth: CRON_SECRET as a Bearer token or ?key= (same shape as
// /api/cron/event-charges). Without the secret configured the route is
// disabled (503) — an unauthenticated endpoint that ships email is not an
// acceptable default.
//
// Idempotency: because sendClubEmail refuses to insert a second EmailSend
// row for the same (sendBatchId, dedupeKey), retrying a QUEUED row means
// dispatching it once more against the SAME row (via a targeted update
// path) — not writing a new insert. We do that by updating the existing
// row after dispatch rather than calling sendClubEmail's insert-first
// path, so the retry cannot double-send. See dispatchRow() below.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 200;

function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function handle(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "CRON_SECRET is not configured — the email queue worker is disabled." },
      { status: 503 },
    );
  }
  const url = new URL(req.url);
  const auth = req.headers.get("authorization") ?? "";
  const bearer = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
  const provided = bearer ?? url.searchParams.get("key");
  if (!secretMatches(provided, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || DEFAULT_LIMIT), 1), MAX_LIMIT);

  // Oldest QUEUED first — a stuck row shouldn't jump the line indefinitely.
  // Only rows past the grace period: a newer QUEUED row may be an inline send
  // still talking to the provider (lib/emailQueue explains what went wrong).
  const pickup = queuePickupWhere(new Date());
  const rows = await prisma.emailSend.findMany({
    where: pickup,
    orderBy: { queuedAt: "asc" },
    take: limit,
    select: {
      id: true,
      clubId: true,
      kind: true,
      recipientEmail: true,
      recipientUserId: true,
      recipientMemberId: true,
      subject: true,
      bodyHtml: true,
      bodyText: true,
      bodyJson: true,
      fromName: true,
      fromEmail: true,
      replyTo: true,
      personalization: true,
      sendBatchId: true,
      dedupeKey: true,
      idempotencyKey: true,
      announcementId: true,
      campaignId: true,
      templateId: true,
      // M22 — preserve the actor + related-object refs on retry so a
      // cron-driven re-dispatch keeps 3G history attribution intact.
      sentByUserId: true,
      relatedEventId: true,
      relatedMembershipId: true,
    },
  });

  const tally: Record<string, number> = { sent: 0, failed: 0, skipped: 0 };
  const results: Array<{ id: string; outcome: string; error?: string }> = [];

  for (const row of rows) {
    try {
      // sendClubEmail insert-first would collide with the existing QUEUED
      // row on the partial unique index. Dispatch directly and update the
      // existing row in place — no new EmailSend created.
      const outcome = await dispatchExistingRow(row);
      tally[outcome.status] = (tally[outcome.status] ?? 0) + 1;
      results.push({ id: row.id, outcome: outcome.status, error: outcome.error });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      tally.failed = (tally.failed ?? 0) + 1;
      results.push({ id: row.id, outcome: "failed", error: msg });
      await prisma.emailSend.update({
        where: { id: row.id },
        data: { status: "FAILED", error: msg, updatedAt: new Date() },
      });
    }
  }

  // 3H — after draining the EmailSend queue, sweep any SCHEDULED
  // announcements whose scheduledFor has passed. Cap per-tick so a
  // 500-row backlog doesn't monopolize the 60s function budget.
  const dueAnnouncements = await prisma.announcement.findMany({
    where: {
      deletedAt: null,
      status: "SCHEDULED",
      scheduledFor: { lte: new Date() },
      sendBatchId: null,
    },
    orderBy: { scheduledFor: "asc" },
    take: 25,
    select: { id: true },
  });

  const announcementResults: Array<{ id: string; outcome: string; reason?: string }> = [];
  for (const a of dueAnnouncements) {
    try {
      // actorUserId = null: this fire is cron-driven, not owner-driven.
      // The stored senderUserId on the announcement (from schedule time)
      // still identifies who set it up; sentByUserId on the EmailSend
      // rows stays null so the profile Communications tab renders
      // "sent by the system" rather than blaming a stale actor.
      const result = await dispatchAnnouncement({ announcementId: a.id, actorUserId: null });
      announcementResults.push({
        id: a.id,
        outcome: result.ok ? result.status.toLowerCase() : "skipped",
        reason: result.reason,
      });
    } catch (err) {
      announcementResults.push({
        id: a.id,
        outcome: "failed",
        reason: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Emails stuck in SENDING: the request that claimed them was killed
  // before it stamped a batch (lib/emailSendProgress STUCK_SENDING_AFTER_MS).
  // Re-claim and finish queueing. inlineMax 0 = queue every row, never
  // deliver inline here; the next tick drains them. Rows the dead request
  // already wrote are refused by the (sendBatchId, dedupeKey) index, so no
  // one is emailed twice.
  const stuckBefore = stuckSendingCutoff(new Date());
  const stuck = await prisma.announcement.findMany({
    where: { deletedAt: null, status: "SENDING", sendBatchId: null, updatedAt: { lt: stuckBefore } },
    orderBy: { updatedAt: "asc" },
    take: 10,
    select: { id: true },
  });
  const recoveredResults: Array<{ id: string; outcome: string; reason?: string }> = [];
  for (const a of stuck) {
    try {
      const result = await dispatchAnnouncement({ announcementId: a.id, actorUserId: null, inlineMax: 0, reclaimStuckBefore: stuckBefore });
      recoveredResults.push({ id: a.id, outcome: result.ok ? "recovered" : "skipped", reason: result.reason });
      if (result.ok) console.warn(`[email-queue] finished an email stuck in SENDING: ${a.id}`);
    } catch (err) {
      recoveredResults.push({ id: a.id, outcome: "failed", reason: err instanceof Error ? err.message : String(err) });
    }
  }

  return NextResponse.json({
    ok: true,
    drained: rows.length,
    tally,
    results,
    announcementsFired: dueAnnouncements.length,
    announcementResults,
    stuckRecovered: recoveredResults,
  });
}

// Dispatch a row that already exists — mirror the second half of
// sendClubEmail() (provider send + row update) without the initial
// insert. Keeps the queue-drain idempotent by construction.
async function dispatchExistingRow(row: {
  id: string;
  clubId: string;
  kind: string;
  recipientEmail: string;
  recipientUserId: string | null;
  recipientMemberId: string | null;
  subject: string;
  bodyHtml: string;
  bodyText: string | null;
  bodyJson: unknown;
  fromName: string | null;
  fromEmail: string | null;
  replyTo: string | null;
  personalization: unknown;
  sendBatchId: string | null;
  dedupeKey: string | null;
  idempotencyKey: string | null;
  announcementId: string | null;
  campaignId: string | null;
  templateId: string | null;
  sentByUserId: string | null;
  relatedEventId: string | null;
  relatedMembershipId: string | null;
}): Promise<{ status: "sent" | "failed" | "skipped"; error?: string }> {
  // Claim the row by deleting it, then let sendClubEmail re-insert it and
  // dispatch. The delete is the claim: deleteMany on (id, QUEUED) removes it
  // for exactly one worker — a second worker gets count 0 and skips.
  //
  // NOT inside a transaction (fixed 2026-10-12). It used to be: the delete
  // ran in the transaction while sendClubEmail inserted through the normal
  // client, so the insert waited on the transaction's own uncommitted
  // delete until the 5-second transaction timeout — then every row failed
  // with "Transaction already closed" and nothing was sent.
  const claimed = await prisma.emailSend.deleteMany({ where: { id: row.id, ...queuePickupWhere(new Date()) } });
  if (claimed.count === 0) return { status: "skipped", error: "already taken by another worker" };
  const input = {
    clubId: row.clubId,
    kind: row.kind as EmailKind,
    recipientEmail: row.recipientEmail,
    recipientUserId: row.recipientUserId,
    recipientMemberId: row.recipientMemberId,
    subject: row.subject,
    bodyHtml: row.bodyHtml,
    bodyText: row.bodyText,
    bodyJson: row.bodyJson,
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    replyTo: row.replyTo,
    personalization: row.personalization,
    sendBatchId: row.sendBatchId,
    dedupeKey: row.dedupeKey,
    idempotencyKey: row.idempotencyKey,
    announcementId: row.announcementId,
    campaignId: row.campaignId,
    templateId: row.templateId,
    sentByUserId: row.sentByUserId,
    relatedEventId: row.relatedEventId,
    relatedMembershipId: row.relatedMembershipId,
  };
  let result: Awaited<ReturnType<typeof sendClubEmail>>;
  try {
    result = await sendClubEmail(input);
  } catch (err) {
    // Never lose the recipient: if nothing re-inserted the row, put it back
    // as FAILED so it shows on the results page and can be retried.
    const msg = err instanceof Error ? err.message : String(err);
    const back = row.sendBatchId && row.dedupeKey
      ? await prisma.emailSend.findFirst({ where: { sendBatchId: row.sendBatchId, dedupeKey: row.dedupeKey }, select: { id: true } })
      : null;
    if (!back) {
      await prisma.emailSend.create({
        data: { ...stripForCreate(row), status: "FAILED", error: msg },
      });
    }
    return { status: "failed", error: msg };
  }
  return {
    status: result.status === "SENT" ? "sent" : result.status === "FAILED" ? "failed" : "skipped",
    error: result.error ?? undefined,
  };
}

// The queued row's own columns, for putting it back after a crash.
function stripForCreate(row: Parameters<typeof dispatchExistingRow>[0]) {
  return {
    id: row.id, clubId: row.clubId, kind: row.kind, recipientEmail: row.recipientEmail,
    recipientUserId: row.recipientUserId, recipientMemberId: row.recipientMemberId,
    subject: row.subject, bodyHtml: row.bodyHtml, bodyText: row.bodyText,
    bodyJson: (row.bodyJson ?? undefined) as Prisma.InputJsonValue | undefined,
    fromName: row.fromName, fromEmail: row.fromEmail, replyTo: row.replyTo,
    personalization: (row.personalization ?? undefined) as Prisma.InputJsonValue | undefined,
    sendBatchId: row.sendBatchId, dedupeKey: row.dedupeKey, idempotencyKey: row.idempotencyKey,
    announcementId: row.announcementId, campaignId: row.campaignId, templateId: row.templateId,
    sentByUserId: row.sentByUserId, relatedEventId: row.relatedEventId, relatedMembershipId: row.relatedMembershipId,
  };
}

export async function POST(req: Request) {
  return handle(req);
}
export async function GET(req: Request) {
  return handle(req);
}
