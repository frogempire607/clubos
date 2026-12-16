// 2026-12-16 — the slice-2 endpoint. One fetch, one payload.
//
// The ID card is additive to the existing profile page: when the Frog
// Empire feature flag is on, the client fetches this endpoint alongside
// the main profile load. The contract is lib/memberIdCard.MemberIdCardView.

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireStaff } from "@/lib/apiGuard";
import { loadMemberIdCard } from "@/lib/memberIdCard";
import { isProfileRedesignEnabledForClub } from "@/lib/memberProfileRedesignFlag";

export async function GET(
  _: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const staffOnly = requireStaff(session);
  if (staffOnly) return staffOnly;

  // 2026-12-16 — profile redesign is behind an allowlist flag. A club that
  // isn't in the allowlist gets a 403 here; the client treats that as "do
  // not render the ID card" and leaves the existing header alone.
  const club = await prisma.club.findUnique({
    where: { id: session.user.clubId },
    select: { slug: true, id: true },
  });
  if (!isProfileRedesignEnabledForClub(club)) {
    return NextResponse.json({ error: "Profile redesign not enabled for this club", disabled: true }, { status: 403 });
  }

  const view = await loadMemberIdCard({ clubId: session.user.clubId, memberId: id });
  if (!view) return NextResponse.json({ error: "Member not found" }, { status: 404 });

  return NextResponse.json(view);
}
