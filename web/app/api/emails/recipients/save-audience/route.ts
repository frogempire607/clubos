// POST /api/emails/recipients/save-audience — keep a New-email pick as an Audience.
//
//   { pick, name }
//
// The audience stores the pick itself (lib/emailRecipientPick
// storedPickAudience), so it stays live: next month's registrants for the
// event are in it, people who cancel drop out. Its rule list is empty on
// purpose — anything that only understands rules reads it as "nobody",
// never "everyone".
//
// Same gate as creating any audience: messages:edit + messages.marketing.

import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requirePermission, requireMessagesSubScope } from "@/lib/apiGuard";
import { parseRecipientPick, storedPickAudience } from "@/lib/emailRecipientPick";
import { loadSenderContext, resolvePick } from "@/lib/emailRecipientPickServer";

const schema = z.object({
  pick: z.unknown(),
  name: z.string().trim().min(1).max(120),
});

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = requirePermission(session, "messages", "edit") ?? requireMessagesSubScope(session, "marketing");
  if (denied) return denied;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Give the audience a name." }, { status: 400 });
  const pick = parseRecipientPick(parsed.data.pick);
  if (!pick) return NextResponse.json({ error: "Choose who should be in the audience." }, { status: 400 });
  if (pick.kind === "audience") return NextResponse.json({ error: "That is already a saved audience." }, { status: 400 });

  const clubId = session.user.clubId;
  const sender = await loadSenderContext(session.user.id, clubId);
  const res = await resolvePick({ clubId, pick, sender });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });

  const row = await prisma.marketingAudience.create({
    data: {
      clubId,
      name: parsed.data.name,
      description: res.label,
      filters: storedPickAudience(pick, { label: res.label, count: res.send.length }) as unknown as object,
      isDynamic: true,
      estimatedCount: res.send.length,
      estimatedAt: new Date(),
      createdById: session.user.id,
    },
    select: { id: true, name: true, estimatedCount: true },
  });
  return NextResponse.json(row, { status: 201 });
}
