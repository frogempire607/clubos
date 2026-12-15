// 2026-12-15 — coach drags an athlete into a roster cell (weight/position).
//
// The staff-add flow already accepts a registration with no spot — the
// athlete lands under "Unplaced" on the roster grid. This endpoint is the
// one coaches use to move them into a cell afterwards.
//
// Why a dedicated endpoint:
//   · writeEntries is transactional and takes a per-cell advisory lock so
//     two coaches dragging the same athlete into two spots can't double-
//     book. Reusing the member-register route for a staff move would drag
//     along its auth, payment, and acknowledgement checks that don't apply.
//   · This is the only staff-side "assign a spot" path. The owner's roster
//     grid, the Approvals screen, and the attendees list all call here.
//
// Idempotent-ish: writeEntries replaces the registration's entries with the
// single new pick. Calling twice with the same body is a no-op.

import { NextResponse } from "next/server";
import { z } from "zod";
import { formatZodError } from "@/lib/zodErrors";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hasPermission } from "@/lib/permissions";
import { rateLimit, rateLimitedResponse } from "@/lib/ratelimit";
import { resolveEventPolicy } from "@/lib/eventPayments";
import { checkPicks, loadRosterDef, writeEntries } from "@/lib/eventRosterServer";
import { rosterActive } from "@/lib/eventRoster";

const bodySchema = z.object({
  /** null = move back to Unplaced (clear the assignment). */
  rosterId: z.string().min(1).nullable(),
  positionId: z.string().min(1).nullable(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string; regId: string }> },
) {
  const { id: eventId, regId } = await context.params;
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (session.user.role === "MEMBER") return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const rl = rateLimit({ key: `spot:event:${session.user.id}`, limit: 60, windowMs: 60_000 });
  if (!rl.allowed) return rateLimitedResponse(rl, "Slow down — too many spot changes at once.");

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json().catch(() => ({})));
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: formatZodError(err) }, { status: 400 });
    }
    throw err;
  }
  // Both ids go together: either you're placing a spot (both set) or you're
  // moving back to Unplaced (both null). "Position only" is meaningless.
  const toUnplaced = body.rosterId === null && body.positionId === null;
  if (!toUnplaced && (body.rosterId === null || body.positionId === null)) {
    return NextResponse.json(
      {
        error: "INCOMPLETE_PICK",
        message: "Pick a roster AND a position, or move the athlete back to Unplaced.",
      },
      { status: 400 },
    );
  }

  // Scope check: event lives in this club, registration lives on this event.
  const event = await prisma.event.findFirst({
    where: { id: eventId, clubId: session.user.clubId, deletedAt: null },
    select: { id: true, requiresCoachApproval: true, responsibleCoachUserId: true, holdSpotDuringReview: true },
  });
  if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

  const reg = await prisma.eventRegistration.findFirst({
    where: { id: regId, eventId: event.id, clubId: session.user.clubId },
    select: { id: true, status: true },
  });
  if (!reg) return NextResponse.json({ error: "Registration not found" }, { status: 404 });

  // Permission: events:edit, OR responsible coach on this event (same gate
  // as propose-change). Cash and card decisions don't apply here.
  const canEdit = hasPermission(
    (session.user as unknown as { permissions?: Record<string, unknown> | null }).permissions ?? null,
    "events",
    "edit",
  );
  const coach = event.responsibleCoachUserId && event.responsibleCoachUserId === session.user.id;
  if (!canEdit && !coach) {
    return NextResponse.json(
      {
        error: "PERMISSION_REQUIRED",
        message: "You need event-editing permission (or to be this event's coach) to move athletes between spots.",
      },
      { status: 403 },
    );
  }

  // Cancelled / failed registrations have no spot to assign to.
  if (reg.status === "CANCELED" || reg.status === "PAYMENT_FAILED") {
    return NextResponse.json(
      {
        error: "NOT_PLACEABLE",
        message: `This registration is ${reg.status.toLowerCase().replace("_", " ")}; it can't be assigned a spot.`,
      },
      { status: 409 },
    );
  }

  const def = await loadRosterDef(event.id);
  if (!rosterActive(def.rosters, def.positions)) {
    return NextResponse.json(
      {
        error: "NO_ROSTER",
        message: "This event has no roster defined. Set up rosters and positions on the event first.",
      },
      { status: 400 },
    );
  }

  if (toUnplaced) {
    // Move back to the Unplaced column: drop every entry this registration
    // had. writeEntries insists on at least one entry, so we delete directly.
    await prisma.eventRegistrationEntry.deleteMany({ where: { registrationId: reg.id } });
    return NextResponse.json({ ok: true, status: "UNPLACED" });
  }

  const policy = resolveEventPolicy(event as unknown as Parameters<typeof resolveEventPolicy>[0]);
  const picks = [{ rosterId: body.rosterId as string, positionId: body.positionId as string }];
  const checked = await checkPicks({
    eventId: event.id,
    picks,
    approvalGated: policy.requiresCoachApproval,
    holdSpotDuringReview: policy.holdSpotDuringReview,
    excludeRegistrationId: reg.id,
  });
  if (!checked.ok) {
    return NextResponse.json({ error: checked.code, message: checked.message }, { status: 409 });
  }

  await writeEntries({
    eventId: event.id,
    clubId: session.user.clubId,
    registrationId: reg.id,
    entries: [{ rosterId: body.rosterId, positionId: body.positionId }],
    approvalGated: policy.requiresCoachApproval,
    holdSpotDuringReview: policy.holdSpotDuringReview,
  });

  const decision = checked.decisions[0];
  return NextResponse.json({
    ok: true,
    status: decision && decision.ok ? decision.status : "ACTIVE",
  });
}
