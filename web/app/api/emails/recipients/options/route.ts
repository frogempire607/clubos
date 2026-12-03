// GET /api/emails/recipients/options        — what the "Who gets this" picker offers
// GET /api/emails/recipients/options?q=ali  — plus people matching a search
//
// Lists only what the sender could pick: a coach without
// messages.audience_all_club sees the events and classes they coach, and
// people search is limited to their own athletes.

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { requirePermission } from "@/lib/apiGuard";
import { emailPageSession } from "@/lib/emailPageGuard";
import { computeCoachAudienceMemberIds } from "@/lib/coachAudience";
import { hasMessagesSubScope } from "@/lib/permissions";
import { asIdList } from "@/lib/staffAssignments";

const DAY = 86_400_000;

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const deniedSend = requirePermission(session, "messages", "send");
  if (deniedSend) return deniedSend;
  const auth = await emailPageSession(session);
  if (auth.denied) return auth.denied;
  const clubId = auth.session.user.clubId;
  const sender = auth.sender;
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();

  const allowed = await computeCoachAudienceMemberIds(sender);
  const restricted = allowed !== null;
  const isOwner = sender.role === "OWNER";

  if (q) {
    const people = await prisma.member.findMany({
      where: {
        clubId, deletedAt: null, isHistoricalOnly: false,
        ...(restricted ? { id: { in: Array.from(allowed!) } } : {}),
        OR: [
          { firstName: { contains: q, mode: "insensitive" } },
          { lastName: { contains: q, mode: "insensitive" } },
          { email: { contains: q, mode: "insensitive" } },
          { guardianEmail: { contains: q, mode: "insensitive" } },
        ],
      },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
      take: 25,
      select: { id: true, firstName: true, lastName: true, email: true, guardianEmail: true, isMinor: true },
    });
    return NextResponse.json({
      people: people.map((p) => ({
        id: p.id,
        name: `${p.firstName} ${p.lastName}`.trim(),
        email: p.isMinor ? p.guardianEmail ?? p.email : p.email ?? p.guardianEmail,
      })),
    });
  }

  const since = new Date(Date.now() - 120 * DAY);
  const [events, classes, plans, audiences, myEvents] = await Promise.all([
    prisma.event.findMany({
      where: { clubId, deletedAt: null, OR: [{ startsAt: { gte: since } }, { endsAt: { gte: since } }] },
      orderBy: { startsAt: "asc" },
      take: 200,
      select: { id: true, name: true, startsAt: true },
    }),
    prisma.recurringClass.findMany({
      where: { clubId, deletedAt: null },
      orderBy: { name: "asc" },
      select: { id: true, name: true, assignedStaffIds: true },
    }),
    prisma.membership.findMany({
      where: { clubId, deletedAt: null },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
    // Picking a saved audience is open to every bulk sender (a coach's pick
    // is still trimmed to their own athletes); creating one needs marketing.
    prisma.marketingAudience.findMany({
      where: { clubId, archivedAt: null },
      orderBy: { name: "asc" },
      select: { id: true, name: true, estimatedCount: true },
    }),
    restricted
      ? prisma.eventStaffAssignment.findMany({ where: { userId: sender.userId }, select: { eventId: true } })
      : Promise.resolve([]),
  ]);

  const myEventIds = new Set(myEvents.map((e) => e.eventId));
  return NextResponse.json({
    restricted,
    canEmailEveryone: !restricted,
    canSaveAudience: isOwner || hasMessagesSubScope(sender.permissions ?? null, "marketing"),
    events: (restricted ? events.filter((e) => myEventIds.has(e.id)) : events).map((e) => ({ id: e.id, name: e.name, startsAt: e.startsAt })),
    classes: (restricted ? classes.filter((c) => asIdList(c.assignedStaffIds).includes(sender.userId)) : classes).map((c) => ({ id: c.id, name: c.name })),
    plans,
    audiences,
  });
}
