// Announcement dispatch — the ONE code path both "Send now" and the
// scheduled cron sweep call. Guarantees:
//   • Idempotency (plan §3H "Prevent duplicate sends caused by retries,
//     page refreshes, job restarts, or repeated clicks"): the
//     Announcement.sendBatchId column is the durable "already sent"
//     mark. A second call for the same announcement returns the
//     already-computed batch stats without re-enqueueing.
//   • Status handshake so a scheduled announcement whose cron just
//     fired can't be re-dispatched by a parallel worker: transitions
//     DRAFT|SCHEDULED → SENDING via a conditional update, then to SENT
//     when the batch completes.
//   • Audience resolution respects the same fail-closed rules as the
//     Members-page bulk path: MarketingAudience → memberIds, then
//     lib/emailRecipients resolveRecipients() with the announcement's
//     householdMode.
//   • A New-email recipient pick (lib/emailRecipientPick) stored on the
//     announcement — or on the saved audience it points at — is resolved
//     again here, at send time, with the sender's CURRENT coaching limits.
//     It can reach people with no member profile (event guests, staff);
//     those rows personalize from the name they registered with.

import { prisma } from "@/lib/prisma";
import { evaluateAudience, parseAudienceFilter } from "@/lib/audienceFilters";
import { resolveRecipients, type HouseholdMode } from "@/lib/emailRecipients";
import { renderEmail } from "@/lib/emailRender";
import { validateEmailBlocks, blocksToPlainText, type EmailBlock } from "@/lib/emailBlocks";
import { sendClubEmail } from "@/lib/sendClubEmail";
import { publicClubLogoUrl } from "@/lib/clubLogo";
import { buildUnsubscribeUrl } from "@/lib/unsubscribe";
import { resolvePostalAddressLines } from "@/lib/emailPostalAddress";
import { extractTokensFromBlocks, interpolateBlocks, interpolateString, resolveMemberPersonalization } from "@/lib/emailPersonalization";
import { enqueueEmailSendRows, INLINE_DISPATCH_MAX, type EnqueueRow } from "@/lib/enqueueEmailSend";
import { contactPersonalization, readStoredPick, type RecipientPick } from "@/lib/emailRecipientPick";
import { loadSenderContext, resolvePick } from "@/lib/emailRecipientPickServer";
import { mapWithConcurrency, RENDER_CONCURRENCY, shouldQueueOnly } from "@/lib/emailSendProgress";

export interface DispatchAnnouncementResult {
  ok: boolean;
  announcementId: string;
  sendBatchId: string | null;
  status: string;                    // final Announcement.status
  counts?: {
    selectedMembers: number;
    uniqueAddresses: number;
    willSendRows: number;
    sent: number;
    failed: number;
    skipped: number;
    duplicate: number;
    noEmail: number;
    optedOut: number;
    invalidAddress: number;
    duplicateInBatch: number;
  };
  reason?: string;                   // when ok=false
}

type ResolvedCounts = Omit<NonNullable<DispatchAnnouncementResult["counts"]>, "sent" | "failed" | "skipped" | "duplicate">;

/** One address this batch will send to, whatever produced it. */
interface DispatchTarget {
  recipientEmail: string;
  recipientUserId: string | null;
  recipientMemberId: string | null;
  dedupeKey: string;
  name: string;
}

// Called by both /api/announcements/[id]/send and the cron sweep.
// `actorUserId` is the User who triggered the send; null for cron.
export async function dispatchAnnouncement(args: {
  announcementId: string;
  actorUserId: string | null;
  /**
   * Above this many recipients, rows are queued for the email-queue
   * worker instead of sent inline. Defaults to INLINE_DISPATCH_MAX; the
   * New email page passes NEW_EMAIL_INLINE_MAX (20) so a person waiting
   * on the button never waits on per-row delivery.
   */
  inlineMax?: number;
  /**
   * Also claim an email stuck in SENDING (no batch) since before this
   * time — the request that claimed it died. Only the email-queue worker
   * passes this. See STUCK_SENDING_AFTER_MS in lib/emailSendProgress.
   */
  reclaimStuckBefore?: Date;
}): Promise<DispatchAnnouncementResult> {
  const { announcementId, actorUserId } = args;

  // Transactional guard against double-fire. Only advance state when
  // the row is in a launchable state and the batch mark is empty.
  // This is the durable "already sent" check that survives page
  // refreshes, job restarts, and concurrent cron ticks.
  const claim = await prisma.announcement.updateMany({
    where: {
      id: announcementId,
      deletedAt: null,
      sendBatchId: null,
      OR: [
        { status: { in: ["DRAFT", "SCHEDULED"] } },
        ...(args.reclaimStuckBefore ? [{ status: "SENDING", updatedAt: { lt: args.reclaimStuckBefore } }] : []),
      ],
    },
    data: { status: "SENDING", updatedAt: new Date() },
  });
  if (claim.count === 0) {
    // Something else already claimed / it's canceled / it already
    // ran. Look up current state and return it so the caller can
    // surface a meaningful message.
    const current = await prisma.announcement.findUnique({
      where: { id: announcementId },
      select: { id: true, status: true, sendBatchId: true },
    });
    return {
      ok: false,
      announcementId,
      sendBatchId: current?.sendBatchId ?? null,
      status: current?.status ?? "UNKNOWN",
      reason: current?.sendBatchId
        ? "Already sent."
        : current?.status === "CANCELED"
        ? "Announcement was canceled."
        : current?.status === "SENDING"
        ? "Send is already in progress by another worker."
        : "Announcement is not in a launchable state.",
    };
  }

  const announcement = await prisma.announcement.findUnique({
    where: { id: announcementId },
    include: { club: {
      select: {
        id: true, name: true, primaryColor: true, timezone: true,
        contactEmail: true, contactPhone: true, publicEmail: true, publicPhone: true, websiteUrl: true,
        mailingAddress: true, mailingAddress2: true, mailingCity: true,
        mailingState: true, mailingZip: true, mailingCountry: true,
        logoUrl: true, emailFromName: true, emailReplyTo: true,
      },
    } },
  });
  if (!announcement || !announcement.club) {
    await revertClaim(announcementId, "DRAFT");
    return { ok: false, announcementId, sendBatchId: null, status: "DRAFT", reason: "Announcement not found." };
  }

  const club = announcement.club;
  // A scheduled send that fails to launch goes back to DRAFT so it shows
  // in Drafts with the reason, rather than sitting in SCHEDULED forever.
  const fallbackStatus = "DRAFT";

  // Body — prefer the rich composer output. Fall back to the legacy
  // plain-text body so pre-3B announcements still send.
  const blocks = announcement.bodyJson
    ? (announcement.bodyJson as unknown[])
    : [{ type: "paragraph", align: "left", runs: [{ kind: "text", text: announcement.body }] }];
  const blocksResult = validateEmailBlocks(blocks);
  if (!blocksResult.ok) {
    await revertClaim(announcementId, fallbackStatus);
    return { ok: false, announcementId, sendBatchId: null, status: fallbackStatus, reason: "Invalid message blocks." };
  }

  const mode = (announcement.householdMode as HouseholdMode) ?? "HOUSEHOLD";
  const savedAudience = announcement.audienceId
    ? await prisma.marketingAudience.findFirst({ where: { id: announcement.audienceId, clubId: club.id } })
    : null;
  const pick: RecipientPick | null = readStoredPick(announcement.audienceFilters)
    ?? (savedAudience && readStoredPick(savedAudience.filters) ? { kind: "audience", audienceId: savedAudience.id } : null);

  let targets: DispatchTarget[];
  let resolvedCounts: ResolvedCounts;

  if (pick) {
    const sender = await loadSenderContext(announcement.senderUserId ?? actorUserId, club.id);
    const res = await resolvePick({ clubId: club.id, pick, mode, sender });
    if (!res.ok) {
      await revertClaim(announcementId, fallbackStatus);
      return { ok: false, announcementId, sendBatchId: null, status: fallbackStatus, reason: res.error };
    }
    targets = res.send.map((r) => ({
      recipientEmail: r.email,
      recipientUserId: r.userId,
      recipientMemberId: r.memberId,
      dedupeKey: r.dedupeKey,
      name: r.name,
    }));
    resolvedCounts = {
      selectedMembers: res.memberIds.length,
      uniqueAddresses: new Set(res.send.map((r) => r.email)).size,
      willSendRows: res.send.length,
      noEmail: res.counts.noEmail,
      optedOut: res.counts.unsubscribed,
      invalidAddress: res.counts.invalid,
      duplicateInBatch: res.counts.duplicate,
    };
  } else {
    // Resolve the audience → memberIds. Three sources, in priority order:
    //   1. audienceId (saved MarketingAudience — dynamic re-evaluates)
    //   2. audienceFilters (inline filter JSON, snapshotted at compose)
    //   3. legacy blast: every active member (pre-3D behavior)
    let memberIds: string[] = [];
    if (announcement.audienceId) {
      if (savedAudience) {
        const filter = parseAudienceFilter(savedAudience.filters);
        if (savedAudience.isDynamic) {
          memberIds = await evaluateAudience(club.id, filter);
        } else {
          memberIds = Array.isArray(savedAudience.frozenMemberIds) ? (savedAudience.frozenMemberIds as unknown as string[]) : [];
        }
      }
    } else if (announcement.audienceFilters) {
      const filter = parseAudienceFilter(announcement.audienceFilters);
      memberIds = await evaluateAudience(club.id, filter);
    } else {
      // Legacy blast — every ACTIVE member. Explicit fallback so an
      // announcement written before audiences shipped still delivers.
      const all = await prisma.member.findMany({
        where: { clubId: club.id, deletedAt: null, status: "ACTIVE" },
        select: { id: true },
      });
      memberIds = all.map((m) => m.id);
    }

    const recipients = memberIds.length
      ? await resolveRecipients({ clubId: club.id, memberIds, mode, respectMarketingOptOut: true })
      : null;
    targets = (recipients?.send ?? []).map((r) => ({
      recipientEmail: r.recipientEmail,
      recipientUserId: r.recipientUserId,
      recipientMemberId: r.recipientMemberId,
      dedupeKey: r.dedupeKey,
      name: r.recipientDisplayName ?? `${r.memberFirstName} ${r.memberLastName}`.trim(),
    }));
    resolvedCounts = {
      selectedMembers: recipients?.counts.selectedMembers ?? 0,
      uniqueAddresses: recipients?.counts.uniqueAddresses ?? 0,
      willSendRows: recipients?.counts.willSendRows ?? 0,
      noEmail: recipients?.counts.noEmail ?? 0,
      optedOut: recipients?.counts.optedOut ?? 0,
      invalidAddress: recipients?.counts.invalidAddress ?? 0,
      duplicateInBatch: recipients?.counts.duplicateInBatch ?? 0,
    };
  }

  if (targets.length === 0) {
    await prisma.announcement.update({
      where: { id: announcementId },
      data: { status: "SENT", sentAt: new Date(), sendBatchId: `ann-${announcementId}-empty` },
    });
    return { ok: true, announcementId, sendBatchId: `ann-${announcementId}-empty`, status: "SENT",
             counts: { ...resolvedCounts, sent: 0, failed: 0, skipped: 0, duplicate: 0 } };
  }

  // Deterministic batch id — retries land the same rows. Must be stable
  // across dispatches so the partial unique index on (sendBatchId,
  // dedupeKey) refuses duplicates.
  const sendBatchId = `ann-${announcementId}`;
  const fromName = announcement.fromName ?? club.emailFromName ?? club.name;
  const replyTo = announcement.replyTo ?? club.emailReplyTo ?? club.contactEmail ?? undefined;
  const subject = announcement.title;

  const referencedTokens = new Set(extractTokensFromBlocks(blocksResult.blocks));
  for (const m of subject.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) referencedTokens.add(m[1]);
  const bodyHasTokens = referencedTokens.size > 0;

  // Per-row subject + blocks. A row with a member resolves that member's
  // values; a guest or staff row gets their name and the club's name, and
  // interpolation blanks every other token — never a raw {{token}}.
  const personalize = async (t: DispatchTarget): Promise<{ subject: string; blocks: EmailBlock[] }> => {
    if (!bodyHasTokens) return { subject, blocks: blocksResult.blocks };
    let values: Record<string, string>;
    if (t.recipientMemberId) {
      const resolved = await resolveMemberPersonalization({
        clubId: club.id,
        memberId: t.recipientMemberId,
        referencedTokens: Array.from(referencedTokens),
      });
      values = resolved.values as Record<string, string>;
    } else {
      values = contactPersonalization(t.name, club.name);
    }
    return { subject: interpolateString(subject, values), blocks: interpolateBlocks(blocksResult.blocks, values) };
  };

  const render = (rowBlocks: EmailBlock[], unsubscribeUrl: string) =>
    renderEmail(rowBlocks, {
      clubName: club.name,
      clubLogoUrl: publicClubLogoUrl(club.id, club.logoUrl),
      clubContact: {
        email: club.publicEmail ?? club.contactEmail,
        phone: club.publicPhone ?? club.contactPhone,
        website: club.websiteUrl,
        address: null,
      },
      club,
      unsubscribeUrl,
      postalAddress: resolvePostalAddressLines(club),
      accentColor: club.primaryColor,
    });

  const tally = { sent: 0, failed: 0, skipped: 0, duplicate: 0 };

  // 3M / 3H safety net for large audiences (same rationale as the
  // Members-page bulk path): above INLINE_DISPATCH_MAX recipients we
  // render + enqueue QUEUED EmailSend rows and hand dispatch to the
  // cron worker. Without this an owner-triggered "Send now" to 292
  // families times out mid-loop, leaves the tail silently unsent,
  // AND leaves the Announcement stuck in SENDING because sendBatchId
  // is set only after the loop. Below the threshold we keep the
  // inline path so small blasts show immediate results.
  const useQueueOnly = shouldQueueOnly(targets.length, args.inlineMax ?? INLINE_DISPATCH_MAX);

  if (useQueueOnly) {
    // Rendered in parallel: one after another this took ~170ms a row, and
    // 142 rows ran the request past the platform's time limit after the
    // work was done but before it could answer (2026-12-04).
    const enqueueRows: EnqueueRow[] = await mapWithConcurrency<DispatchTarget, EnqueueRow>(targets, RENDER_CONCURRENCY, async (t) => {
      const row = await personalize(t);
      const unsubscribeUrl = buildUnsubscribeUrl(club.id, t.recipientEmail);
      const rendered = await render(row.blocks, unsubscribeUrl);
      return {
        kind: "ANNOUNCEMENT",
        recipientEmail: t.recipientEmail,
        recipientUserId: t.recipientUserId,
        recipientMemberId: t.recipientMemberId,
        subject: row.subject,
        bodyHtml: rendered.html,
        bodyText: rendered.text || blocksToPlainText(row.blocks),
        bodyJson: row.blocks,
        fromName,
        replyTo,
        sendBatchId,
        dedupeKey: t.dedupeKey,
        idempotencyKey: sendBatchId,
        announcementId,
        sentByUserId: actorUserId,
        listUnsubscribeUrl: unsubscribeUrl,
      };
    });
    const enq = await enqueueEmailSendRows(club.id, enqueueRows);
    // Stamp the announcement as SENT (handoff complete) + persist the
    // batch id so a re-fire attempt from the schedule route or a
    // parallel cron tick sees the sendBatchId gate and refuses.
    // Individual per-recipient state lives on EmailSend rows; the
    // announcement-level "SENT" means "dispatch initiated".
    await prisma.announcement.update({
      where: { id: announcementId },
      data: {
        status: "SENT",
        sentAt: new Date(),
        sendBatchId,
        senderUserId: actorUserId ?? announcement.senderUserId ?? undefined,
      },
    });
    return {
      ok: true,
      announcementId,
      sendBatchId,
      status: "SENT",
      counts: {
        ...resolvedCounts,
        sent: 0,               // dispatch runs later
        failed: enq.failed,
        skipped: 0,
        duplicate: enq.duplicate,
      },
    };
  }

  for (const t of targets) {
    const row = await personalize(t);
    const unsubscribeUrl = buildUnsubscribeUrl(club.id, t.recipientEmail);
    const rendered = await render(row.blocks, unsubscribeUrl);

    const result = await sendClubEmail({
      clubId: club.id,
      kind: "ANNOUNCEMENT",
      recipientEmail: t.recipientEmail,
      recipientUserId: t.recipientUserId,
      recipientMemberId: t.recipientMemberId,
      subject: row.subject,
      bodyHtml: rendered.html,
      bodyText: rendered.text || blocksToPlainText(row.blocks),
      bodyJson: row.blocks,
      fromName,
      replyTo,
      sendBatchId,
      dedupeKey: t.dedupeKey,
      idempotencyKey: sendBatchId,
      announcementId,
      sentByUserId: actorUserId,
      listUnsubscribeUrl: unsubscribeUrl,
    });
    switch (result.status) {
      case "SENT": tally.sent++; break;
      case "SKIPPED": tally.skipped++; break;
      case "DUPLICATE": tally.duplicate++; break;
      case "FAILED": tally.failed++; break;
    }
  }

  await prisma.announcement.update({
    where: { id: announcementId },
    data: {
      status: "SENT",
      sentAt: new Date(),
      sendBatchId,
      senderUserId: actorUserId ?? announcement.senderUserId ?? undefined,
    },
  });

  return {
    ok: true,
    announcementId,
    sendBatchId,
    status: "SENT",
    counts: { ...resolvedCounts, ...tally },
  };
}

async function revertClaim(announcementId: string, to: string) {
  // Restore the pre-claim status on error. Bounded conditional update
  // so a concurrent claim from another worker isn't stomped.
  await prisma.announcement.updateMany({
    where: { id: announcementId, status: "SENDING" },
    data: { status: to, updatedAt: new Date() },
  });
}
