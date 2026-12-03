// GET /api/emails/scheduled — emails waiting for their send time.
//
// Shown at the top of Sent. Any scheduled announcement counts, whether it
// came from New email or the Announcements page; the recipient line comes
// from the stored pick when there is one.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requirePermission } from "@/lib/apiGuard";
import { emailPageSession } from "@/lib/emailPageGuard";
import { readStoredPick, readStoredPickDisplay } from "@/lib/emailRecipientPick";

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedSend = requirePermission(session, "messages", "send");
  if (deniedSend) return deniedSend;
  const auth = await emailPageSession(session);
  if (auth.denied) return auth.denied;

  const rows = await prisma.announcement.findMany({
    where: { clubId: auth.session.user.clubId, deletedAt: null, status: "SCHEDULED", sendBatchId: null },
    orderBy: { scheduledFor: "asc" },
    take: 100,
    select: { id: true, title: true, scheduledFor: true, audienceFilters: true, senderUserId: true },
  });
  const senderIds = Array.from(new Set(rows.map((r) => r.senderUserId).filter((v): v is string => !!v)));
  const senders = senderIds.length
    ? await prisma.user.findMany({ where: { id: { in: senderIds } }, select: { id: true, firstName: true, lastName: true, email: true } })
    : [];
  const nameOf = new Map(senders.map((u) => [u.id, [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email]));

  return NextResponse.json({
    scheduled: rows.map((r) => {
      const display = readStoredPick(r.audienceFilters) ? readStoredPickDisplay(r.audienceFilters) : { label: null, count: null };
      return {
        id: r.id,
        subject: r.title,
        scheduledFor: r.scheduledFor,
        recipientLabel: display.label,
        recipientCount: display.count,
        scheduledByName: r.senderUserId ? nameOf.get(r.senderUserId) ?? null : null,
      };
    }),
  });
}
