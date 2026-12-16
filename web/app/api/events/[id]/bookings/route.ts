import { NextResponse } from "next/server";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/apiGuard";
import { applyStaffAddExtensions, staffAddExtensionsSchema } from "@/lib/eventStaffAddEntries";

// 2026-12-16 — staff-add from AddAttendeeForm can pass an optional spot pick
// and the event's registration-form answers. `skipRoster: true` is the
// "Skip for now" button (athlete lands in the roster's Unplaced column).
const bookSchema = z
  .object({
    memberId: z.string(),
  })
  .merge(staffAddExtensionsSchema);

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Owner-side booking creation. Members must use /api/member/events/[id]/register
  // (which enforces parent controls + tier gates). Without this gate a MEMBER
  // could book any other member into any event in the club.
  const denied = requirePermission(session, "events", "edit");
  if (denied) return denied;

  try {
    const body = await req.json();
    const parsed = bookSchema.parse(body);
    const { memberId } = parsed;

    // Verify event belongs to this club
    const event = await prisma.event.findFirst({
      where: { id: params.id, clubId: session.user.clubId, deletedAt: null },
      include: { _count: { select: { bookings: true } } },
    });
    if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

    // Verify member belongs to this club
    const member = await prisma.member.findFirst({
      where: { id: memberId, clubId: session.user.clubId, deletedAt: null },
    });
    if (!member) return NextResponse.json({ error: "Member not found" }, { status: 404 });

    // Check if already booked
    const existing = await prisma.booking.findUnique({
      where: { eventId_memberId: { eventId: params.id, memberId } },
    });
    if (existing) {
      return NextResponse.json({ error: "Already booked" }, { status: 409 });
    }

    // Determine status based on capacity
    const status =
      event.capacity && event._count.bookings >= event.capacity ? "WAITLISTED" : "CONFIRMED";

    const booking = await prisma.booking.create({
      data: { eventId: params.id, memberId, status },
    });

    // 2026-12-16 — if the staff add included a spot pick or event-form
    // answers, we need an EventRegistration to attach them to. The free
    // path (this route) doesn't normally make one; create a $0 REGISTERED
    // row behind the booking so the roster + answers have somewhere to
    // live. "Skip for now" leaves `entries`/`formResponses` empty and
    // this block does nothing.
    const hasExtensions =
      !parsed.skipRoster &&
      ((parsed.entries && parsed.entries.length > 0) ||
        (parsed.formResponses && Object.keys(parsed.formResponses).length > 0));
    let extRegistrationId: string | null = null;
    if (hasExtensions) {
      const existing = await prisma.eventRegistration.findFirst({
        where: { eventId: params.id, memberId, status: { not: "CANCELED" } },
        select: { id: true },
      });
      if (existing) {
        extRegistrationId = existing.id;
      } else {
        const m = await prisma.member.findFirst({
          where: { id: memberId, clubId: session.user.clubId, deletedAt: null },
          select: { firstName: true, lastName: true, email: true, guardianEmail: true },
        });
        if (m) {
          const created = await prisma.eventRegistration.create({
            data: {
              eventId: params.id,
              clubId: session.user.clubId,
              memberId,
              name: `${m.firstName} ${m.lastName}`.trim(),
              email: m.email ?? m.guardianEmail ?? "",
              status: "REGISTERED",
              amountDue: 0,
            },
            select: { id: true },
          });
          extRegistrationId = created.id;
        }
      }
      if (extRegistrationId) {
        const result = await applyStaffAddExtensions({
          clubId: session.user.clubId,
          eventId: params.id,
          registrationId: extRegistrationId,
          extensions: parsed,
        });
        if (!result.ok) {
          // The booking is already created and the athlete has a spot — the
          // extension failure gets surfaced to the UI but the add isn't
          // rolled back. The coach then fixes the spot in the roster screen.
          return NextResponse.json(
            {
              ...booking,
              extensionError: result.message,
              extensionCode: result.code,
            },
            { status: result.status },
          );
        }
      }
    }

    return NextResponse.json(booking, { status: 201 });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.errors }, { status: 400 });
    }
    console.error(err); return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}

export async function DELETE(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const denied = requirePermission(session, "events", "edit");
  if (denied) return denied;

  try {
    const { searchParams } = new URL(req.url);
    const memberId = searchParams.get("memberId");
    if (!memberId) return NextResponse.json({ error: "memberId required" }, { status: 400 });

    // Verify event belongs to this club
    const event = await prisma.event.findFirst({
      where: { id: params.id, clubId: session.user.clubId, deletedAt: null },
    });
    if (!event) return NextResponse.json({ error: "Event not found" }, { status: 404 });

    // ── Roster and billing leave TOGETHER, or not at all ─────────────────────
    // A booking is the roster; the registration is the bill. This route used
    // to delete the booking and hand back a `registrationKept` warning when the
    // person was still on the billing list — the "removed but still invoiced"
    // state the Attendees redesign (B11 slice 3) exists to make impossible.
    //
    // It must not cascade either: an earlier cascade cancelled the billing rows
    // of two athletes who had actually paid (Frog Empire Road Trip,
    // 2026-08-03). So when a live registration exists, this route refuses and
    // points at the ONE remove that does both —
    // DELETE /api/events/[id]/registrations/[regId], which cancels the bill,
    // drops the booking, and refuses paid / scheduled / open-cash rows. Only a
    // spot with no bill attached (free or membership-covered) is removed here.
    const reg = await prisma.eventRegistration.findFirst({
      where: { eventId: params.id, memberId, status: { not: "CANCELED" } },
      select: { id: true, name: true },
    });
    if (reg) {
      return NextResponse.json(
        {
          error: `${reg.name} is on this event's billing list. Remove them from Attendees — that takes them off the roster and the bill together.`,
          code: "REGISTRATION_EXISTS",
          registrationId: reg.id,
        },
        { status: 409 },
      );
    }

    const deleted = await prisma.booking.deleteMany({
      where: { eventId: params.id, memberId },
    });
    if (deleted.count === 0) return NextResponse.json({ error: "Not on this event" }, { status: 404 });

    // Promote first waitlisted member to confirmed
    const firstWaitlisted = await prisma.booking.findFirst({
      where: { eventId: params.id, status: "WAITLISTED" },
      orderBy: { createdAt: "asc" },
    });
    if (firstWaitlisted) {
      await prisma.booking.update({
        where: { id: firstWaitlisted.id },
        data: { status: "CONFIRMED" },
      });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error(err); return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
