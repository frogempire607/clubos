// POST /api/emails/recipients — who a New-email pick reaches right now.
//
//   { pick, mode? }               → label + live count + skipped summary
//   { pick, mode?, list: true }   → also the full list (names + emails)
//
// Same resolver the send uses (lib/emailRecipientPickServer), so the count
// on the screen is the count that sends.

import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requirePermission } from "@/lib/apiGuard";
import { emailPageSession } from "@/lib/emailPageGuard";
import { parseRecipientPick, SKIP_REASON_LABEL } from "@/lib/emailRecipientPick";
import { resolvePick } from "@/lib/emailRecipientPickServer";
import type { HouseholdMode } from "@/lib/emailRecipients";

export const maxDuration = 30;

const MODES = [
  "HOUSEHOLD", "PER_MEMBER", "PER_ATHLETE_PRIMARY", "ATHLETE_ONLY",
  "PRIMARY_GUARDIAN", "ALL_GUARDIANS", "PAYER", "ACCOUNT_HOLDER",
] as const;

const schema = z.object({
  pick: z.unknown(),
  mode: z.enum(MODES).optional(),
  list: z.boolean().optional(),
});

const LIST_CAP = 5000;

export async function POST(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedSend = requirePermission(session, "messages", "send");
  if (deniedSend) return deniedSend;
  const auth = await emailPageSession(session);
  if (auth.denied) return auth.denied;

  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const pick = parseRecipientPick(parsed.data.pick);
  if (!pick) return NextResponse.json({ error: "Choose who should get this email." }, { status: 400 });

  const res = await resolvePick({
    clubId: auth.session.user.clubId,
    pick,
    mode: (parsed.data.mode ?? "HOUSEHOLD") as HouseholdMode,
    sender: auth.sender,
  });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status });

  return NextResponse.json({
    ok: true,
    label: res.label,
    count: res.send.length,
    counts: res.counts,
    droppedByAudience: res.droppedByAudience,
    skipped: res.skipped.slice(0, LIST_CAP).map((s) => ({ ...s, reasonLabel: SKIP_REASON_LABEL[s.reason] })),
    recipients: parsed.data.list
      ? res.send.slice(0, LIST_CAP).map((r) => ({ name: r.name, email: r.email, kind: r.kind }))
      : undefined,
  });
}
