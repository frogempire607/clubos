import { NextResponse } from "next/server";
import { z } from "zod";
import { formatZodError } from "@/lib/zodErrors";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/apiGuard";
import { validateEmailBlocks } from "@/lib/emailBlocks";
import { renderEmail } from "@/lib/emailRender";
import { CLUB_RENDER_SELECT, clubRenderContext } from "@/lib/emailRenderContext";

// POST /api/emails/preview
//
// The composer's Desktop / Phone preview. Renders the blocks through the
// SAME renderer and context as a test send (lib/emailRenderContext.ts), so
// the preview is the email, not an approximation of it. Read-only: nothing
// is stored and nothing is sent.
//
// Auth: messages:view — the same gate as test send and the recipient
// preview.

const schema = z.object({
  blocks: z.array(z.unknown()).max(500),
});

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = requirePermission(session, "messages", "view");
  if (denied) return denied;

  let data: z.infer<typeof schema>;
  try {
    data = schema.parse(await req.json());
  } catch (err) {
    if (err instanceof z.ZodError) return NextResponse.json({ error: formatZodError(err) }, { status: 400 });
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const valid = validateEmailBlocks(data.blocks);
  if (!valid.ok) return NextResponse.json({ error: "Invalid message blocks.", details: valid.errors }, { status: 400 });

  const club = await prisma.club.findUnique({ where: { id: session.user.clubId }, select: CLUB_RENDER_SELECT });
  if (!club) return NextResponse.json({ error: "Club not found." }, { status: 404 });

  const rendered = await renderEmail(valid.blocks, clubRenderContext(club));
  return NextResponse.json({ html: rendered.html }, { headers: { "Cache-Control": "no-store" } });
}
