import { NextResponse } from "next/server";
import { z } from "zod";
import { formatZodError } from "@/lib/zodErrors";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildEmailImageUrl, isEmailImageSigningConfigured } from "@/lib/emailImages";
import { requireStaff } from "@/lib/apiGuard";
import { imageSetupStatus } from "@/lib/emailImageSetup";

// POST /api/emails/image-url
//
// Given an UploadedFile.id the composer just uploaded, returns the
// unauthenticated signed URL suitable for embedding in an email body.
// The composer stores this URL on the ImageBlock.src field before the
// blocks JSON is written to the server — the send pipeline then treats
// it as a plain external URL.
//
// Auth: session-required + club-scoped. Only IMAGE-kind files. The signing
// itself is done server-side so the secret never touches the browser.

// GET /api/emails/image-url — can images be embedded right now, and what
// to tell this person if not. The composer asks once when it opens, so the
// notice shows BEFORE someone drags an image in, not after.
export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const staffOnly = requireStaff(session);
  if (staffOnly) return staffOnly;
  return NextResponse.json(imageSetupStatus(isEmailImageSigningConfigured(), session.user.role));
}

const schema = z.object({
  fileId: z.string().min(1),
});

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const staffOnly = requireStaff(session);
  if (staffOnly) return staffOnly;

  if (!isEmailImageSigningConfigured()) {
    // Never name the setting to staff — they cannot change it. The owner
    // gets the exact steps (see lib/emailImageSetup.ts).
    const status = imageSetupStatus(false, session.user.role);
    return NextResponse.json(
      { error: status.message, code: "IMAGES_NOT_CONFIGURED", setup: status },
      { status: 503 },
    );
  }

  let body: z.infer<typeof schema>;
  try {
    body = schema.parse(await req.json());
  } catch (err) {
    if (err instanceof z.ZodError) return NextResponse.json({ error: formatZodError(err) }, { status: 400 });
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }

  const file = await prisma.uploadedFile.findUnique({
    where: { id: body.fileId },
    select: { clubId: true, kind: true },
  });
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (file.clubId !== session.user.clubId) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (file.kind !== "IMAGE") {
    return NextResponse.json({ error: "Only images can be signed for email embed." }, { status: 400 });
  }

  return NextResponse.json({ url: buildEmailImageUrl(body.fileId) });
}
