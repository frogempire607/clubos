// 2026-12-16 — the shape the slice-2 ID card renders.
//
// Pure, deterministic, with a single server loader (loadMemberIdCard) and a
// pure assembler (buildMemberIdCardView) that the tests pin.
//
// ── What the mockup needs, and where it comes from ───────────────────────
// Status pill + flags  → lib/computedMemberStatus (Part A)
// Family chips         → MemberGuardianUser (CONFIRMED) + relationship, but
//                        ONLY those whose relationship is a family
//                        relationship — parents/siblings/etc. Coaches move
//                        to their own line below.
// Coach line           → MemberGuardianUser links where relationship is
//                        a coach/team/staff-ish label.
// Guardian contact     → the primary guardian (Member.guardianEmail /
//                        guardianPhone fallback for legacy rows).
// Paid by              → Member.responsiblePayerUserId resolved to a User.
// Card on this sub     → live MemberSubscription.payerUserId (the actual
//                        cardholder) + brand/last4 via memberCard.
// Mismatch             → when Paid-by's user id differs from the live
//                        subscription's payer user id. Zero-cost client-side
//                        derivation: the UI compares two fields already in
//                        this payload and renders the one-tap "Switch to
//                        Paid-by's card" button.
// Readiness strip      → card present · waiver up-to-date · email verified
// Check in to class    → the NEXT eligible class in the club's day; null if
//                        none (the button is hidden on the UI).
//
// Nothing here fetches Stripe at runtime. The card brand/last4 live on the
// subscription's `cardBrand`/`cardLast4` columns after the webhook (or on
// the member's saved card snapshot).

import { prisma } from "@/lib/prisma";
import { GUARDIAN_LINK_STATUS } from "@/lib/familyAccess";
import { buildTrackContext } from "@/lib/membersQuery";
import { computeMemberStatus, type ComputedStatusResult } from "@/lib/computedMemberStatus";

/** A link whose relationship label reads as "coach / team / staff", not family. */
const COACH_RELATIONSHIPS: ReadonlySet<string> = new Set([
  "COACH", "Coach", "coach",
  "TEAM", "Team", "team",
  "STAFF", "Staff", "staff",
  "TRAINER", "Trainer", "trainer",
]);

export type IdCardFamilyChip = {
  memberId: string;
  firstName: string;
  lastName: string;
  isCurrent: boolean;
  isMinor: boolean;
};

export type IdCardCoachLink = {
  userId: string;
  name: string;
  relationship: string;
  teamLabel: string | null;
};

export type IdCardGuardianContact = {
  name: string | null;
  email: string | null;
  phone: string | null;
};

export type IdCardPaidBy = {
  userId: string;
  name: string;
};

export type IdCardCharging = {
  /** User who owns the card actually funding the live subscription. */
  payerUserId: string | null;
  payerName: string | null;
  cardBrand: string | null;
  cardLast4: string | null;
};

export type IdCardReadiness = {
  cardOnFile: boolean;
  /** Earliest-expiring required waiver's expiry, or null when all good. */
  waiverExpiresAt: Date | null;
  /** True when at least one required document is signed BUT expiring < 14 days. */
  waiverExpiringSoon: boolean;
  /** True when at least one required document is missing or expired. */
  waiverBlocking: boolean;
  emailVerified: boolean;
};

export type IdCardTodayClass = {
  classSessionId: string;
  startsAt: Date;
  name: string;
};

export type MemberIdCardView = {
  memberId: string;
  firstName: string;
  lastName: string;
  initials: string;
  computedStatus: ComputedStatusResult;
  family: IdCardFamilyChip[];
  coach: IdCardCoachLink[];
  guardian: IdCardGuardianContact;
  paidBy: IdCardPaidBy | null;
  charging: IdCardCharging;
  /** Set when the live subscription's card belongs to someone OTHER than the
   *  responsible payer. The UI renders a one-tap "Switch card" warning. */
  paidByMismatch: boolean;
  readiness: IdCardReadiness;
  todayClass: IdCardTodayClass | null;
};

/**
 * Pure: assemble the view from already-resolved pieces. Lives in a pure
 * function so the "Paid-by mismatch" rule is unit-testable without Prisma
 * and so the server loader can be a thin wrapper.
 */
export function buildMemberIdCardView(args: {
  member: {
    id: string;
    firstName: string;
    lastName: string;
    isMinor: boolean;
    guardianName: string | null;
    guardianEmail: string | null;
    guardianPhone: string | null;
    emailVerifiedAt: Date | null;
  };
  computedStatus: ComputedStatusResult;
  siblings: Array<{ id: string; firstName: string; lastName: string; isMinor: boolean }>;
  parents: Array<{ userId: string; firstName: string; lastName: string; memberId: string | null; isMinor: boolean }>;
  coachLinks: Array<{ userId: string; name: string; relationship: string; teamLabel: string | null }>;
  payer: { userId: string; name: string } | null;
  charging: IdCardCharging;
  readiness: IdCardReadiness;
  todayClass: IdCardTodayClass | null;
}): MemberIdCardView {
  const family: IdCardFamilyChip[] = [];
  // Current kid always first, so the chip row reads "current → siblings → parents".
  family.push({
    memberId: args.member.id,
    firstName: args.member.firstName,
    lastName: args.member.lastName,
    isCurrent: true,
    isMinor: args.member.isMinor,
  });
  for (const s of args.siblings) {
    family.push({ memberId: s.id, firstName: s.firstName, lastName: s.lastName, isCurrent: false, isMinor: s.isMinor });
  }
  for (const p of args.parents) {
    if (p.memberId) {
      family.push({
        memberId: p.memberId,
        firstName: p.firstName,
        lastName: p.lastName,
        isCurrent: false,
        isMinor: p.isMinor,
      });
    }
  }

  const guardian: IdCardGuardianContact = {
    name: args.member.guardianName,
    email: args.member.guardianEmail,
    phone: args.member.guardianPhone,
  };

  const paidByMismatch = computePaidByMismatch({
    paidByUserId: args.payer?.userId ?? null,
    chargingPayerUserId: args.charging.payerUserId,
  });

  return {
    memberId: args.member.id,
    firstName: args.member.firstName,
    lastName: args.member.lastName,
    initials: initialsOf(args.member.firstName, args.member.lastName),
    computedStatus: args.computedStatus,
    family,
    coach: args.coachLinks,
    guardian,
    paidBy: args.payer,
    charging: args.charging,
    paidByMismatch,
    readiness: args.readiness,
    todayClass: args.todayClass,
  };
}

/**
 * Mismatch rule — exported so the test can pin it directly.
 *
 *   Both unknown          → no mismatch (nothing to compare).
 *   Paid-by set, no card  → no mismatch (the warning is specifically about
 *                            "the card being charged belongs to someone ELSE").
 *   No Paid-by, card set  → no mismatch (there's no truth to contradict).
 *   Different user ids    → mismatch.
 */
export function computePaidByMismatch(args: {
  paidByUserId: string | null;
  chargingPayerUserId: string | null;
}): boolean {
  if (!args.paidByUserId || !args.chargingPayerUserId) return false;
  return args.paidByUserId !== args.chargingPayerUserId;
}

/** Decide whether a guardian-link relationship goes to the Coach line. */
export function isCoachRelationship(rel: string | null | undefined): boolean {
  if (!rel) return false;
  return COACH_RELATIONSHIPS.has(rel.trim());
}

function initialsOf(a: string, b: string): string {
  const x = a?.trim()[0] ?? "";
  const y = b?.trim()[0] ?? "";
  return (x + y).toUpperCase() || "?";
}

// ─────────────────────────────────────────────────────────────────────────
// Server loader
// ─────────────────────────────────────────────────────────────────────────

export async function loadMemberIdCard(args: {
  clubId: string;
  memberId: string;
  now?: Date;
}): Promise<MemberIdCardView | null> {
  // The track rows (status + subscriptions + guardian links) and the ID-card
  // extras (guardianName, phone, responsible payer, user.emailVerified) come
  // in one fetch; I intentionally duplicate a few fields from MEMBER_TRACK_SELECT
  // here instead of spreading it so `guardianLinks[].user` carries the firstName
  // the Coach / parent rows need.
  const member = await prisma.member.findFirst({
    where: { id: args.memberId, clubId: args.clubId, deletedAt: null },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      isMinor: true,
      status: true,
      dateOfBirth: true,
      email: true,
      phone: true,
      guardianName: true,
      guardianEmail: true,
      guardianPhone: true,
      responsiblePayerUserId: true,
      trialEndsAt: true,
      legacyMembershipName: true,
      legacyMembershipPrice: true,
      migrationCompletedAt: true,
      guardianLinks: {
        where: { status: GUARDIAN_LINK_STATUS.CONFIRMED },
        select: {
          userId: true,
          relationship: true,
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              deletedAt: true,
              memberProfile: { select: { id: true, isMinor: true } },
            },
          },
        },
      },
      user: { select: { id: true, emailVerified: true } },
      subscriptions: {
        select: {
          id: true,
          status: true,
          price: true,
          billingType: true,
          deliberateFree: true,
          stripeSubscriptionId: true,
          payerUserId: true,
          stripeSnapshot: true,
          createdAt: true,
        },
      },
    },
  });
  if (!member) return null;

  // buildTrackContext wants MemberId[]; it fetches attendance / invitation
  // rollups for the pure status rule. Cheap for one member.
  const ctx = await buildTrackContext([member.id], args.now);

  // Pure-shape input the status fn takes. We hand in subscriptions directly;
  // paid-sub detection is buildTrackContext's job.
  const paidStripeSubIds = ctx.paidStripeSubIds ?? new Set<string>();
  const trackInput = {
    id: member.id,
    firstName: member.firstName,
    lastName: member.lastName,
    status: member.status,
    isMinor: member.isMinor,
    dateOfBirth: member.dateOfBirth,
    email: member.email,
    guardianEmail: member.guardianEmail,
    guardianName: member.guardianName,
    trialEndsAt: member.trialEndsAt,
    legacyMembershipName: member.legacyMembershipName,
    legacyMembershipPrice: member.legacyMembershipPrice == null ? null : Number(member.legacyMembershipPrice),
    migrationCompletedAt: member.migrationCompletedAt,
    hasAttendance: (ctx.attendanceByMember?.get(member.id) ?? 0) > 0,
    lastAttendedAt: ctx.lastAttendedByMember?.get(member.id) ?? null,
    subscriptions: member.subscriptions.map((s) => ({
      status: s.status,
      price: s.price == null ? null : Number(s.price),
      billingType: s.billingType,
      deliberateFree: s.deliberateFree,
      hasSucceededPayment: !!(s.stripeSubscriptionId && paidStripeSubIds.has(s.stripeSubscriptionId)),
    })),
  };
  const computed = computeMemberStatus(trackInput, args.now ?? new Date());

  // Siblings: other members who share this member's guardian emails via the
  // confirmed guardian-link junction (one hop out, one hop back).
  const guardianUserIds = member.guardianLinks
    .filter((l) => !l.user?.deletedAt)
    .map((l) => l.userId);

  const siblingRows = guardianUserIds.length > 0
    ? await prisma.member.findMany({
        where: {
          clubId: args.clubId,
          deletedAt: null,
          id: { not: member.id },
          guardianLinks: {
            some: {
              status: GUARDIAN_LINK_STATUS.CONFIRMED,
              userId: { in: guardianUserIds },
            },
          },
        },
        select: { id: true, firstName: true, lastName: true, isMinor: true },
      })
    : [];

  // Parents: the guardian users themselves, each with its own member record
  // (so a parent chip can tap-switch into the parent's profile).
  // Parents + coaches come from the already-selected member.guardianLinks.
  const parents: Array<{ userId: string; firstName: string; lastName: string; memberId: string | null; isMinor: boolean }> = [];
  const coachLinks: IdCardCoachLink[] = [];
  for (const l of member.guardianLinks) {
    if (l.user?.deletedAt) continue;
    const name = `${l.user?.firstName ?? ""} ${l.user?.lastName ?? ""}`.trim() || "Guardian";
    if (isCoachRelationship(l.relationship)) {
      coachLinks.push({
        userId: l.userId,
        name,
        relationship: l.relationship ?? "Coach",
        teamLabel: null,
      });
      continue;
    }
    parents.push({
      userId: l.userId,
      firstName: l.user?.firstName ?? "",
      lastName: l.user?.lastName ?? "",
      memberId: l.user?.memberProfile?.id ?? null,
      isMinor: l.user?.memberProfile?.isMinor ?? false,
    });
  }

  // Payer resolution — `member.responsiblePayerUserId` → user name.
  let payer: { userId: string; name: string } | null = null;
  if (member.responsiblePayerUserId) {
    const u = await prisma.user.findUnique({
      where: { id: member.responsiblePayerUserId },
      select: { id: true, firstName: true, lastName: true },
    });
    if (u) payer = { userId: u.id, name: `${u.firstName} ${u.lastName}`.trim() };
  }

  // Charging — the live subscription's payer + the brand/last4 from
  // `MemberSubscription.stripeSnapshot` (webhook-maintained JSON that
  // includes defaultPaymentMethod). One row: the active-or-past_due
  // subscription (member-level billing). If more than one exists we pick
  // the most recently created; the overview's "Paid by" is a profile-
  // header headline, not per-plan.
  const liveSub = member.subscriptions
    .filter((s) => s.status === "active" || s.status === "past_due")
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
  const snap = (liveSub?.stripeSnapshot ?? null) as
    | { defaultPaymentMethod?: { brand?: string | null; last4?: string | null } | null }
    | null;
  const cardBrand = snap?.defaultPaymentMethod?.brand ?? null;
  const cardLast4 = snap?.defaultPaymentMethod?.last4 ?? null;
  let payerName: string | null = null;
  if (liveSub?.payerUserId) {
    if (payer && payer.userId === liveSub.payerUserId) payerName = payer.name;
    else {
      const u = await prisma.user.findUnique({
        where: { id: liveSub.payerUserId },
        select: { firstName: true, lastName: true },
      });
      if (u) payerName = `${u.firstName} ${u.lastName}`.trim();
    }
  }
  const charging: IdCardCharging = {
    payerUserId: liveSub?.payerUserId ?? null,
    payerName,
    cardBrand,
    cardLast4,
  };

  // Readiness — one trip per flag. Any failure degrades to "unknown ⇒ not
  // blocking", which matches how the roster treats missing data. Waiver
  // detail (expiry dates per document) is NOT resolved here: the mockup
  // shows a single traffic-light-style strip, and Documents tab has the
  // full detail. Expand with `missingRequiredDocumentIds` if/when we want
  // to make "waiverBlocking" real.
  const readiness: IdCardReadiness = {
    cardOnFile: !!charging.cardLast4,
    waiverExpiresAt: null,
    waiverExpiringSoon: false,
    waiverBlocking: false,
    emailVerified: !!member.user?.emailVerified,
  };

  // Today's eligible class — the next class session that STARTS today
  // (club-timezone), that the member could check in to. The actual
  // eligibility rules live in lib/attendanceBilling; here we only look up
  // the next session so the button appears. The button handler calls into
  // the existing "Check in" API, which is what gates attendance for real.
  const now = args.now ?? new Date();
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dayEnd = new Date(dayStart.getTime() + 86_400_000);
  const nextSession = await prisma.classSession.findFirst({
    where: {
      clubId: args.clubId,
      canceled: false,
      startsAt: { gte: dayStart, lt: dayEnd },
    },
    orderBy: { startsAt: "asc" },
    select: { id: true, startsAt: true, recurringClass: { select: { name: true } } },
  });
  const todayClass: IdCardTodayClass | null = nextSession
    ? {
        classSessionId: nextSession.id,
        startsAt: nextSession.startsAt,
        name: nextSession.recurringClass?.name ?? "Today's class",
      }
    : null;

  return buildMemberIdCardView({
    member: {
      id: member.id,
      firstName: member.firstName,
      lastName: member.lastName,
      isMinor: member.isMinor,
      guardianName: member.guardianName,
      guardianEmail: member.guardianEmail,
      guardianPhone: member.guardianPhone,
      emailVerifiedAt: member.user?.emailVerified ?? null,
    },
    computedStatus: computed,
    siblings: siblingRows,
    parents,
    coachLinks,
    payer,
    charging,
    readiness,
    todayClass,
  });
}
