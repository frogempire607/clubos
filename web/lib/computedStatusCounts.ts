// 2026-12-16 — the ONE server-side way to count members by the owner-approved
// computed status (lib/computedMemberStatus).
//
// Reports, audiences, and the dashboard summary all need the same number
// under the same chip. Before this helper they didn't: the dashboard said
// "49 active members" (subscription-truth), the Members roster said 61
// (computed, includes $0 comps), and /api/reports/overview said 55 (stored
// Member.status). All three were defensible in isolation; together they
// made it impossible to say what "active" meant.
//
// This file resolves that by letting every caller ask the same question:
// "what are the five chip counts right now for this club?"
//
// It is server-only (reads Prisma + buildTrackContext). The rules themselves
// stay in lib/computedMemberStatus (pure).

import { prisma } from "@/lib/prisma";
import {
  computeMemberStatus,
  tallyComputedStatus,
  type ComputedStatusCounts,
  type ComputedStatusResult,
} from "@/lib/computedMemberStatus";
import { MEMBER_TRACK_SELECT, toTrackInput } from "@/lib/memberDisplay";
import { buildTrackContext } from "@/lib/membersQuery";

/**
 * Compute the roster-chip counts for one club. Same rule as the Members
 * list, same ctx, same tally — differences between the dashboard home card
 * and the Members chips are now bugs rather than semantic drift.
 *
 * The `memberIds` option is a courtesy for audiences, which already have a
 * narrow candidate set and don't want to walk the whole roster. Omit to
 * count every non-deleted, non-historical member in the club.
 */
export async function computeClubStatusCounts(
  clubId: string,
  opts: { memberIds?: string[]; now?: Date } = {},
): Promise<ComputedStatusCounts> {
  const members = await prisma.member.findMany({
    where: {
      clubId,
      deletedAt: null,
      isHistoricalOnly: false,
      ...(opts.memberIds ? { id: { in: opts.memberIds } } : {}),
    },
    select: MEMBER_TRACK_SELECT,
  });
  const ctx = await buildTrackContext(members.map((m) => m.id), opts.now);
  const results: ComputedStatusResult[] = members.map((m) =>
    computeMemberStatus(toTrackInput(m, ctx), opts.now ?? new Date()),
  );
  return tallyComputedStatus(results);
}

/**
 * Compute each matched member's status. Used by the audience evaluator to
 * post-filter a Prisma candidate set by computed status — the SQL rule set
 * can approximate ACTIVE/PAUSED but needs this pass for Trial / Prospect /
 * Lead / Former, which depend on attendance, trial dates and subscription
 * history together.
 */
export async function computeStatusForMembers(
  clubId: string,
  memberIds: string[],
  now: Date = new Date(),
): Promise<Map<string, ComputedStatusResult>> {
  if (memberIds.length === 0) return new Map();
  const members = await prisma.member.findMany({
    where: { clubId, id: { in: memberIds } },
    select: MEMBER_TRACK_SELECT,
  });
  const ctx = await buildTrackContext(members.map((m) => m.id), now);
  const out = new Map<string, ComputedStatusResult>();
  for (const m of members) {
    out.set(m.id, computeMemberStatus(toTrackInput(m, ctx), now));
  }
  return out;
}
