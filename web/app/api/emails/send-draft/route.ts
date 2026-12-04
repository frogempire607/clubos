// POST /api/emails/send-draft — the New email page's last step.
//
//   { draftId }                      → send now
//   { draftId, scheduledFor: ISO }   → schedule (the email-queue cron fires it)
//
// The draft is an Announcement (lib/emailDrafts.ts explains why). Sending
// goes through lib/announcementDispatch, the one dispatch path, which
// resolves the stored recipient pick again at send time. Scheduling only
// stamps the row; nothing is resolved early, so the people who get it are
// the people in the group when it goes out.
//
// Gates: messages:send + messages.bulk (lib/emailPageGuard), the Pro email
// tier, and the sender's coaching limits (checked by resolving the pick
// before anything is promised).

import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requirePermission } from "@/lib/apiGuard";
import { emailPageSession } from "@/lib/emailPageGuard";
import { getTierFeatures } from "@/lib/tier";
import { readStoredPick } from "@/lib/emailRecipientPick";
import { resolvePick } from "@/lib/emailRecipientPickServer";
import { dispatchAnnouncement } from "@/lib/announcementDispatch";
import { validateEmailBlocks } from "@/lib/emailBlocks";
import { notEditableReason } from "@/lib/emailDrafts";
import type { HouseholdMode } from "@/lib/emailRecipients";
import { NEW_EMAIL_INLINE_MAX, shouldQueueOnly } from "@/lib/emailSendProgress";

export const maxDuration = 60;

const schema = z.object({
  draftId: z.string().min(1).max(64),
  scheduledFor: z.string().datetime().optional().nullable(),
});

/** Earliest a send may be scheduled, so "in 1 minute" isn't already past by the time it saves. */
const MIN_LEAD_MS = 60_000;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedSend = requirePermission(session, "messages", "send");
  if (deniedSend) return deniedSend;
  const auth = await emailPageSession(session);
  if (auth.denied) return auth.denied;
  const { sender } = auth;
  const clubId = session.user.clubId;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  const club = await prisma.club.findUnique({ where: { id: clubId }, select: { tier: true } });
  if (!getTierFeatures(club?.tier ?? "starter").emailSms) {
    return NextResponse.json(
      { error: "Your current plan does not include email blasts. Upgrade to Pro to send email.", code: "UPGRADE_REQUIRED", upgradeRequired: "pro" },
      { status: 403 },
    );
  }

  const draft = await prisma.announcement.findFirst({
    where: { id: parsed.data.draftId, clubId, deletedAt: null },
    select: { id: true, status: true, title: true, bodyJson: true, audienceFilters: true, householdMode: true, sendBatchId: true },
  });
  if (!draft) return NextResponse.json({ error: "Draft not found." }, { status: 404 });
  if (draft.status !== "DRAFT" || draft.sendBatchId) {
    return NextResponse.json({ error: notEditableReason(draft.status), code: "NOT_EDITABLE" }, { status: 409 });
  }

  const subject = draft.title.trim();
  if (!subject || subject === "Untitled draft") return NextResponse.json({ error: "Add a subject before sending." }, { status: 400 });
  const blocks = validateEmailBlocks(Array.isArray(draft.bodyJson) ? draft.bodyJson : []);
  if (!blocks.ok || blocks.blocks.length === 0) return NextResponse.json({ error: "Write the message before sending." }, { status: 400 });

  const pick = readStoredPick(draft.audienceFilters);
  if (!pick) return NextResponse.json({ error: "Choose who should get this email." }, { status: 400 });
  const check = await resolvePick({ clubId, pick, mode: (draft.householdMode as HouseholdMode) ?? "HOUSEHOLD", sender });
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  if (check.send.length === 0) return NextResponse.json({ error: "Nobody in that group can receive this email right now." }, { status: 400 });

  if (parsed.data.scheduledFor) {
    const at = new Date(parsed.data.scheduledFor);
    if (Number.isNaN(at.getTime()) || at.getTime() < Date.now() + MIN_LEAD_MS) {
      return NextResponse.json({ error: "Pick a time at least a minute from now, or send it now." }, { status: 400 });
    }
    const claimed = await prisma.announcement.updateMany({
      where: { id: draft.id, status: "DRAFT", sendBatchId: null },
      data: { status: "SCHEDULED", scheduledFor: at, senderUserId: session.user.id },
    });
    if (claimed.count === 0) return NextResponse.json({ error: "This draft changed in another window. Reload and try again." }, { status: 409 });
    return NextResponse.json({ ok: true, status: "SCHEDULED", scheduledFor: at.toISOString(), count: check.send.length });
  }

  // The sender of record is whoever pressed Send — their limits apply.
  await prisma.announcement.update({ where: { id: draft.id }, data: { senderUserId: session.user.id } });
  // Past NEW_EMAIL_INLINE_MAX people this only queues: rows are rendered
  // and handed to the email-queue worker, and the answer comes back in
  // seconds. Delivering 142 emails inline is what timed out on 2026-12-04.
  const result = await dispatchAnnouncement({ announcementId: draft.id, actorUserId: session.user.id, inlineMax: NEW_EMAIL_INLINE_MAX });
  if (!result.ok) {
    return NextResponse.json({ error: result.reason ?? "Send failed.", status: result.status }, { status: result.status === "SENT" ? 409 : 400 });
  }
  const queued = shouldQueueOnly(result.counts?.willSendRows ?? check.send.length, NEW_EMAIL_INLINE_MAX);
  return NextResponse.json({
    ok: true,
    status: result.status,
    sendBatchId: result.sendBatchId,
    counts: result.counts,
    count: result.counts?.willSendRows ?? check.send.length,
    queued,
  });
}
