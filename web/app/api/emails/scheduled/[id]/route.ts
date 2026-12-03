// POST /api/emails/scheduled/[id] — take a scheduled email off the
// schedule and put it back in Drafts, where it can be edited, rescheduled
// or discarded. Same gate as scheduling it (messages:send + bulk). The
// conditional update means a send the cron has already claimed is left
// alone: it is going out, and the response says so.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requirePermission } from "@/lib/apiGuard";
import { emailPageSession } from "@/lib/emailPageGuard";

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedSend = requirePermission(session, "messages", "send");
  if (deniedSend) return deniedSend;
  const auth = await emailPageSession(session);
  if (auth.denied) return auth.denied;

  const moved = await prisma.announcement.updateMany({
    where: { id: params.id, clubId: auth.session.user.clubId, deletedAt: null, status: "SCHEDULED", sendBatchId: null },
    data: { status: "DRAFT", scheduledFor: null },
  });
  if (moved.count === 0) {
    return NextResponse.json({ error: "This email is no longer scheduled — it may already be sending." }, { status: 409 });
  }
  return NextResponse.json({ ok: true, status: "DRAFT" });
}
