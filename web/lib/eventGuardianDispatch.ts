// 2026-12-15 — "one email per guardian address, name every sibling in this
// event" dispatch for event-registration confirmations.
//
// ── Why this exists ─────────────────────────────────────────────────────────
// `emailBookingConfirmation` used to pick ONE address per registration (the
// guardian when the registrant was a minor, the athlete when they weren't)
// and send a single booking confirmation.
//
// That is wrong in two real ways at Frog Empire:
//
//   1. A family with two kids in the Road Trip event got TWO identical emails
//      to the same guardian address. Julian's rule: one email per guardian
//      address per event, naming both kids.
//   2. A kid with two divorced parents (both confirmed guardians, both with
//      their own email on file) got the confirmation on ONE address. The
//      other parent — who may be the one paying — got nothing.
//
// This module resolves every guardian address for a registration, dedupes
// them case-insensitively so the same address never gets the same email
// twice, and names every sibling currently registered in the same event so a
// second confirmation for the next kid also mentions the first one.
//
// ── What it does NOT do ─────────────────────────────────────────────────────
// It does not combine two registrations into one cross-request email —
// registrations arrive in separate API calls (often minutes apart), and
// holding the first confirmation back to wait for a possible second one
// would be a worse failure than this one.
//
// When sibling B is registered AFTER sibling A, the guardian sees:
//   · Email 1 (sent when A registered): "Confirmed: A for Foo"
//   · Email 2 (sent when B registered): "Confirmed: B for Foo. Also for A."
// That is what the owner wants.

import { prisma } from "@/lib/prisma";
import { resolveRecipients } from "@/lib/emailRecipients";

/** A single address to send a registration confirmation to. */
export type GuardianDispatch = {
  /** Lowercased, trimmed; this is what `sendEmail` receives. */
  email: string;
  /** Guardian's display name, when the family model knows it. */
  displayName: string | null;
  /**
   * First name of the ATHLETE for the subject-line greeting. We greet the
   * actual kid, not the guardian — their name is what makes the subject
   * line read correctly.
   */
  athleteFirstName: string;
  /**
   * EVERY athlete currently registered in this event whose guardian list
   * includes this email, including the one that triggered this send.
   * Guaranteed non-empty.
   */
  allAthleteNames: string[];
};

const EMAIL_RE = /^[^@\s]+@[^@\s.]+\.[^@\s]+$/;
function clean(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  if (!e || !EMAIL_RE.test(e)) return null;
  return e;
}

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers — exported for unit tests. The DB-touching caller composes
// these three; the tests pin the dedupe + sibling-combine rules without
// needing Prisma or resolveRecipients.
// ─────────────────────────────────────────────────────────────────────────────

export type GuardianDeliveryRow = {
  /** The guardian address. May arrive with case variations; we dedupe here. */
  recipientEmail: string;
  recipientDisplayName: string | null;
  /** The athlete this delivery row is FOR (sibling-combine primary key). */
  athleteMemberId: string;
};

/**
 * Collapse resolveRecipients-shaped rows into one entry per unique guardian
 * email. First writer wins — matches lib/eventRecipients.resolveRegistrationNotifyRecipients.
 */
export function dedupeGuardianEmails(
  rows: ReadonlyArray<GuardianDeliveryRow>,
): Map<string, { displayName: string | null }> {
  const out = new Map<string, { displayName: string | null }>();
  for (const r of rows) {
    const email = clean(r.recipientEmail);
    if (!email) continue;
    if (!out.has(email)) out.set(email, { displayName: r.recipientDisplayName });
  }
  return out;
}

/**
 * Index "which athletes does each guardian email reach" from a flat list of
 * resolution rows. Used to decide whether a second sibling's confirmation
 * mentions a first one.
 */
export function siblingsByEmailFrom(
  rows: ReadonlyArray<GuardianDeliveryRow>,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    const email = clean(r.recipientEmail);
    if (!email) continue;
    if (!out.has(email)) out.set(email, new Set());
    out.get(email)!.add(r.athleteMemberId);
  }
  return out;
}

/**
 * Compose the final dispatch list from the deduped guardians, the sibling
 * index, and the roster of currently-registered members (names).
 *
 * The triggering athlete is always first in the name list — the email is
 * *about* them. Other siblings follow in the order the index iterates.
 */
export function composeDispatch(args: {
  triggerMemberId: string;
  triggerFirstName: string;
  guardians: Map<string, { displayName: string | null }>;
  siblingsByEmail: Map<string, Set<string>>;
  nameByMember: Map<string, string>;
}): GuardianDispatch[] {
  const out: GuardianDispatch[] = [];
  for (const [email, info] of args.guardians) {
    const sibs = args.siblingsByEmail.get(email);
    const athleteIds = sibs ? Array.from(sibs) : [args.triggerMemberId];
    const ordered = [
      args.triggerMemberId,
      ...athleteIds.filter((id) => id !== args.triggerMemberId),
    ];
    const names = ordered
      .map((id) => args.nameByMember.get(id))
      .filter((n): n is string => Boolean(n));
    if (names.length === 0) names.push(args.triggerFirstName);
    out.push({
      email,
      displayName: info.displayName,
      athleteFirstName: args.triggerFirstName,
      allAthleteNames: names,
    });
  }
  return out;
}

/**
 * Resolve the full guardian-email dispatch list for a single registration.
 *
 * Returns ONE entry per unique guardian email. For a minor that is every
 * confirmed guardian; for an adult that is the athlete themselves plus any
 * guardians the owner has linked (rare — most adults have none).
 *
 * When the guardian has OTHER siblings registered in the same event, every
 * sibling's first and last name is included so one confirmation can read
 * "for Alex and Jordan".
 */
export async function resolveGuardianDispatch(args: {
  clubId: string;
  eventId: string;
  memberId: string;
}): Promise<GuardianDispatch[]> {
  const { clubId, eventId, memberId } = args;

  // 1. Every address that should be told. ALL_GUARDIANS matches how lifecycle
  //    notices work — see lib/eventRecipients.resolveRegistrationNotifyRecipients
  //    for the "why we tell everyone" discussion.
  const resolution = await resolveRecipients({
    clubId,
    memberIds: [memberId],
    mode: "ALL_GUARDIANS",
    respectMarketingOptOut: false,
  });

  const member = await prisma.member.findFirst({
    where: { id: memberId, clubId },
    select: { firstName: true },
  });
  if (!member) return [];
  const athleteFirstName = member.firstName;

  // Walk the guardian list, dedupe by email — see dedupeGuardianEmails.
  const guardians = dedupeGuardianEmails(
    resolution.send.map((r) => ({
      recipientEmail: r.recipientEmail,
      recipientDisplayName: r.recipientDisplayName,
      athleteMemberId: r.athleteMemberId ?? r.recipientMemberId ?? r.memberId ?? memberId,
    })),
  );
  if (guardians.size === 0) return [];

  // 2. All ACTIVE (not CANCELED, not PAYMENT_FAILED) registrations for the
  //    same event belonging to members whose guardian list touches ANY of
  //    the collected addresses. One query does it; the resolution below
  //    picks the subset per guardian.
  const liveRegs = await prisma.eventRegistration.findMany({
    where: {
      eventId,
      status: { notIn: ["CANCELED", "PAYMENT_FAILED"] },
      memberId: { not: null },
    },
    select: {
      memberId: true,
      member: { select: { firstName: true, lastName: true } },
    },
  });
  const liveMemberIds = Array.from(
    new Set(liveRegs.map((r) => r.memberId).filter(Boolean) as string[]),
  );
  const nameByMember = new Map<string, string>();
  for (const r of liveRegs) {
    if (!r.memberId || !r.member) continue;
    const name = `${r.member.firstName} ${r.member.lastName}`.trim();
    if (!nameByMember.has(r.memberId)) nameByMember.set(r.memberId, name);
  }

  // Resolve which members each guardian email reaches — one batched call.
  let siblingsByEmail = new Map<string, Set<string>>();
  if (liveMemberIds.length > 0) {
    const siblingResolution = await resolveRecipients({
      clubId,
      memberIds: liveMemberIds,
      mode: "ALL_GUARDIANS",
      respectMarketingOptOut: false,
    });
    siblingsByEmail = siblingsByEmailFrom(
      siblingResolution.send
        .map((r) => ({
          recipientEmail: r.recipientEmail,
          recipientDisplayName: r.recipientDisplayName,
          athleteMemberId: r.athleteMemberId ?? r.recipientMemberId ?? r.memberId ?? "",
        }))
        .filter((r) => r.athleteMemberId !== ""),
    );
  }

  return composeDispatch({
    triggerMemberId: memberId,
    triggerFirstName: athleteFirstName,
    guardians,
    siblingsByEmail,
    nameByMember,
  });
}
