// Phase 4.5.2 — server-side listing for the members roster.
//
// ── Why this is server-side ──────────────────────────────────────────────────
// The old page fetched every member and filtered in the browser. On a
// 5,000-person club that is a multi-megabyte payload before the first row
// paints, and — worse — the segment counts on the toolbar were counts of what
// happened to be loaded. The handoff is explicit: "Server-side search/sort/
// pagination is mandatory; counts come from the query, not the loaded page."
//
// ── The count cap ────────────────────────────────────────────────────────────
// Segment counts are DERIVED (a person is an Athlete because they have
// attendance or a subscription, not because a column says so), so they cannot
// be a SQL `count(*)`. We fetch a lean projection of every matching row and
// derive in memory. That is one query over ~15 small columns and is fine into
// the tens of thousands — but it is not unbounded, so past COUNT_CAP we return
// `counts: null` with `countsCapped: true` rather than a number that is quietly
// wrong. A missing count is honest; a wrong one is not.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { feePolicyFor } from "@/lib/fees";
import { RENEWAL_SELECT, renewalViews } from "@/lib/renewalServer";
import { ACTIVE_GUARDIAN_LINK } from "@/lib/familyAccess";
import { groupDuplicates } from "@/lib/memberDuplicates";
import {
  MEMBER_TRACK_SELECT,
  computedCountsFrom,
  countsFrom,
  serializeMemberForList,
  type ComputedStatusChipCounts,
  type MemberTrackContext,
  type PersonTypeCounts,
  type SerializedMember,
} from "@/lib/memberDisplay";
import { membershipTrackFor, nextAction, rolesFor, type MemberTrackInput } from "@/lib/memberTracks";
import { toTrackInput } from "@/lib/memberDisplay";
import { loadGuardianContacts } from "@/lib/guardianContacts";
import { EXCLUDE_VOID } from "@/lib/paymentSources";
import {
  ageWhere,
  customFieldWhere,
  distinctTags,
  familyKeysFor,
  letterWhere,
  normalizeLetter,
  parseAge,
} from "@/lib/membersListB6";

/**
 * The four §1a work-queue cards. `duplicates` is nullable because it is the one
 * count that cannot be a WHERE clause — past COUNT_CAP the card says so rather
 * than showing a number derived from a truncated scan.
 */

/**
 * Resolve the owner-typed source labels for a page of members in one query.
 *
 * Lives here rather than in memberDisplay.ts so it can use the real Prisma
 * client type. members."importBatchId" has no FK (deliberate — see the note on
 * MEMBER_TRACK_SELECT), so this is a lookup, not a join.
 *
 * Safe against the pre-4.5 world: import_batches."sourceLabel" shipped with
 * 2.5.9 and has been in production since 2026-07-29.
 */
export async function loadSourceLabels(
  batchIds: (string | null | undefined)[],
): Promise<Map<string, string | null>> {
  const ids = Array.from(new Set(batchIds.filter((b): b is string => Boolean(b))));
  if (ids.length === 0) return new Map();
  const rows = await prisma.importBatch.findMany({
    where: { id: { in: ids } },
    select: { id: true, sourceLabel: true },
  });
  return new Map(rows.map((r) => [r.id, r.sourceLabel]));
}

/**
 * How far ahead the "ending soon" renewal surfaces look.
 *
 * Exported and shared on purpose. The roster queue below and the Reports
 * EXPIRING_MEMBERSHIP card are two views of one question, and the whole reason
 * that card was useless is that its window and its drill-through disagreed.
 * lib/reportsActionItems.ts imports this rather than restating 90.
 */
export const ENDING_SOON_WINDOW_DAYS = 120;
/** B14 — "Renewing this week": the next charge or paid-through date within 7 days. */
export const RENEWING_SOON_WINDOW_DAYS = 7;

export const COUNT_CAP = 20_000;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

export type PersonType =
  | "everyone"
  | "athletes"
  | "parents"
  | "accountHolders"
  | "prospects"
  | "inactive"
  | "midMigration";

export type MemberListFilters = {
  search: string;
  personType: PersonType;
  /** Track 3 state, e.g. NOT_INVITED | BLOCKED | COMPLETE. */
  setupState: string | null;
  /** Track 2 state (legacy). Kept for migration surfaces; the UI's own chips
   *  read `computedStatus` below. */
  membership: string | null;
  /**
   * 2026-12-15 — the owner-approved computed status chip. One of
   * ACTIVE | TRIAL | PROSPECT | LEAD | FORMER | PAUSED. The flags below narrow
   * ACTIVE further.
   */
  computedStatus: string | null;
  /** Narrow ACTIVE to only past-due memberships. */
  pastDueOnly: boolean;
  /** Narrow ACTIVE to only $0 deliberate comps. */
  compOnly: boolean;
  /** A single membership PLAN id (legacy; kept for back-compat links). */
  plan: string | null;
  /**
   * 2026-12-15 — multi-select membership plans. A member on ANY of the given
   * plans survives. Primary filter for Part A; `plan` is still accepted for
   * old links and stacks with this.
   */
  plans: string[];
  /**
   * 2026-12-15 — "attended this class". Narrows to members with an attendance
   * record whose classSession is on this recurring class. Pair with
   * `attendedWithinDays` for the "in the last N days" window.
   */
  attendedClassId: string | null;
  /** Days back the attendance window reaches. Null = any time. */
  attendedWithinDays: number | null;
  tag: string | null;
  gender: string | null;
  /** B6 — inclusive age range from dateOfBirth. Either end may be open. */
  ageMin: number | null;
  ageMax: number | null;
  /** B6 — a club custom field id, and optionally a value prefix (`cf` / `cfv`). */
  customFieldId: string | null;
  customFieldValue: string | null;
  /** B6 — A–Z jump: last names starting with this letter. */
  letter: string | null;
  /** Work-queue shortcuts from the 4-card strip. */
  queue:
    | "neverInvited"
    | "blocked"
    | "missingContact"
    | "stalledCheckout"
    | "trainingUnbilled"
    | "endingSoon"
    | "renewingSoon"
    | "paused"
    | null;
  sort: "lastSeen" | "name" | "joined" | "balance";
  page: number;
  pageSize: number;
};

/**
 * Every query parameter the roster actually reads, and the ONLY ones a link
 * into /dashboard/members may carry as a filter.
 *
 * This exists because dead links are silent. `?filter=expiring` and
 * `?filter=upcoming_renewals` both shipped on owner-facing Action Items and
 * both did nothing — the page renders fine, it just renders an unfiltered
 * roster, so nothing ever surfaced the mistake. scripts/renewal-surfacing-tests.ts
 * checks every static members link in the codebase against this list.
 *
 * Keep in sync with parseMemberFilters below; the suite asserts each key here
 * genuinely changes the parsed filter, so a stale entry fails.
 */
export const MEMBER_FILTER_PARAM_KEYS = [
  "search",
  "personType",
  "setupState",
  "membership",
  // 2026-12-15 — the computed-status chip + its two narrowing flags.
  "computedStatus",
  "pastDueOnly",
  "compOnly",
  "plan",
  // 2026-12-15 — multi-select plans + class-attended window. A link may carry
  // repeated `plans=` params; parseMemberFilters collects all of them.
  "plans",
  "attendedClassId",
  "attendedWithinDays",
  "tag",
  "gender",
  "ageMin",
  "ageMax",
  "cf",
  "cfv",
  "letter",
  "queue",
  "sort",
  "page",
  "pageSize",
] as const;

/**
 * Parameters the roster page consumes for something OTHER than filtering, and
 * which a link may therefore legitimately carry. `add=1` opens the add-member
 * modal and is cleared immediately (components/members/MembersRoster.tsx).
 */
export const MEMBER_NON_FILTER_PARAM_KEYS = ["add"] as const;

// 2026-12-15 — a shared empty array for the plans field. parseMemberFilters is
// called from both the server (filter resolution) and the test guard
// (renewal-surfacing-tests.ts), and the guard uses strict equality between a
// defaults parse and a candidate parse to see if a URL changed anything.
// Returning a fresh `[]` every time would make every URL look like it
// mutated the plans field. Keep one identity for the empty case.
const EMPTY_PLANS: string[] = [];

export function parseMemberFilters(url: URL): MemberListFilters {
  const num = (k: string, d: number) => {
    const v = Number(url.searchParams.get(k));
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : d;
  };
  const str = (k: string) => {
    const v = url.searchParams.get(k)?.trim();
    return v ? v : null;
  };
  const plansRaw = url.searchParams.getAll("plans")
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  const plansParam = plansRaw.length > 0 ? plansRaw : EMPTY_PLANS;
  const attendedWithinDaysRaw = str("attendedWithinDays");
  const attendedWithinDays = attendedWithinDaysRaw ? Math.max(1, Math.min(365, Math.floor(Number(attendedWithinDaysRaw)) || 0)) || null : null;

  return {
    search: str("search") ?? "",
    personType: (str("personType") as PersonType) ?? "everyone",
    setupState: str("setupState"),
    membership: str("membership"),
    computedStatus: str("computedStatus"),
    // Any truthy string flips these on. The UI only ever sends "1", but the
    // renewal-surfacing guard sweeps keys with `?pastDueOnly=2` and requires
    // every declared key to change the parsed filter from defaults. Strict
    // "=== '1'" would say "2" is the same as absent.
    pastDueOnly: Boolean(str("pastDueOnly")),
    compOnly: Boolean(str("compOnly")),
    plan: str("plan"),
    plans: plansParam,
    attendedClassId: str("attendedClassId"),
    attendedWithinDays,
    tag: str("tag"),
    gender: str("gender"),
    ageMin: parseAge(str("ageMin")),
    ageMax: parseAge(str("ageMax")),
    customFieldId: str("cf"),
    customFieldValue: str("cfv"),
    letter: normalizeLetter(str("letter")),
    queue: (str("queue") as MemberListFilters["queue"]) ?? null,
    sort: (str("sort") as MemberListFilters["sort"]) ?? "lastSeen",
    page: num("page", 1),
    pageSize: Math.min(num("pageSize", DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE),
  };
}

/**
 * The SQL-expressible half of the filter. Everything derived (person type,
 * track states) is applied after serialization, because those are functions of
 * several tables at once and cannot be a WHERE clause without duplicating the
 * rules that lib/memberTracks.ts already owns — and a duplicated rule is a rule
 * that will drift.
 */
/**
 * Statuses that mean "this membership is a thing the member currently holds".
 *
 * Exported so the roster filter and the plan's own member count use ONE
 * definition. Two definitions of "on this plan" is how a card says 2 and the
 * roster it links to shows 0.
 */
export const HOLDS_MEMBERSHIP_STATUSES = ["active", "past_due", "pending"] as const;

/**
 * Members who hold a live subscription on this plan.
 *
 * NOT `Member.membershipId`. That column is a denormalised "current plan"
 * pointer for a member who can hold, end and re-buy memberships over time, and
 * it goes stale silently: on 2026-08-25 the Girls Only card read 0 while
 * Beatriz Godden and Dakota Mastrantonio were both on it, and Girls Jr Frogs
 * read 2 on the strength of two pointers left behind by memberships that had
 * already ended. Neither number described anybody.
 *
 * The subscription is the fact. Read that.
 */
export function onPlanWhere(membershipId: string): Prisma.MemberWhereInput {
  return {
    subscriptions: {
      some: {
        membershipId,
        status: { in: [...HOLDS_MEMBERSHIP_STATUSES] },
      },
    },
  };
}

export function memberWhere(clubId: string, f: MemberListFilters): Prisma.MemberWhereInput {
  // `isHistoricalOnly` rows are imported records kept for all-time reporting
  // only — 2.5.9 is explicit that they appear in "no active rosters, billing or
  // messaging". Nothing was enforcing that here, so they were being counted as
  // active people and were selectable by bulk actions, which for an invitation
  // sweep would mean emailing people who left the club years ago.
  //
  // Frog Empire has zero such rows today, so this changes no number Julian has
  // seen; it closes the gap before an import creates one.
  const where: Prisma.MemberWhereInput = { clubId, deletedAt: null, isHistoricalOnly: false };
  const and: Prisma.MemberWhereInput[] = [];

  if (f.search) {
    const q = f.search;
    and.push({
      OR: [
        { firstName: { contains: q, mode: "insensitive" } },
        { lastName: { contains: q, mode: "insensitive" } },
        { email: { contains: q, mode: "insensitive" } },
        { phone: { contains: q } },
        // 2026-12-15 — guardian phone is searchable (Julian's explicit list:
        // "name, email, phone, guardian name and plan name"). The guardian's
        // own name was already in the OR.
        { guardianName: { contains: q, mode: "insensitive" } },
        { guardianEmail: { contains: q, mode: "insensitive" } },
        { guardianPhone: { contains: q } },
        // 2026-12-15 — plan name. A coach's most common lookup from the phone
        // is "who's on <plan>", and until now it only matched person names.
        { subscriptions: { some: { membership: { name: { contains: q, mode: "insensitive" } } } } },
        // "legacy ID" in the search placeholder — the id from the old system,
        // which is often the only thing a parent can quote on the phone.
        { legacyMemberId: { contains: q, mode: "insensitive" } },
        { externalMemberId: { contains: q, mode: "insensitive" } },
      ],
    });
  }

  if (f.tag) and.push({ tags: { contains: f.tag, mode: "insensitive" } });
  // Filter by the plan someone actually holds — see onPlanWhere for why this
  // is a subscription test and not a Member.membershipId equality check.
  if (f.plan) and.push(onPlanWhere(f.plan));
  // 2026-12-15 — multi-select plan filter. A member survives the chip set if
  // they hold ANY of the chosen plans. OR, not AND — one person is never on
  // two plans at once in practice (they have ONE live membership), so AND
  // would always return zero.
  if (f.plans.length > 0) {
    and.push({
      OR: f.plans.map((planId) => onPlanWhere(planId)),
    });
  }
  // 2026-12-15 — "attended this class in the last N days". The attendance
  // record is the fact (not the booking — people book then no-show); a
  // billable attendance status is the standard across the app for "they were
  // in the room."
  if (f.attendedClassId) {
    const createdAt = f.attendedWithinDays
      ? { gte: new Date(Date.now() - f.attendedWithinDays * 86400_000) }
      : undefined;
    and.push({
      attendanceRecords: {
        some: {
          // classId on ClassSession points at the parent RecurringClass. Use
          // the scalar rather than the recurringClass relation — one less
          // join through Prisma's planner.
          classSession: { classId: f.attendedClassId },
          ...(createdAt ? { createdAt } : {}),
        },
      },
    });
  }
  if (f.gender) and.push({ gender: { equals: f.gender, mode: "insensitive" } });

  // B6 — the rest of the Filters panel, and the A–Z jump.
  const age = ageWhere(f.ageMin ?? null, f.ageMax ?? null);
  if (age) and.push(age);
  const cf = customFieldWhere(f.customFieldId ?? null, f.customFieldValue ?? null);
  if (cf) and.push(cf);
  const letter = letterWhere(f.letter ?? null);
  if (letter) and.push(letter);

  // Work-queue cards. Each is a saved filter that also arms a bulk action, so
  // the set it selects has to be exactly the set the action will operate on.
  const queueClause = f.queue ? queueClauses()[f.queue] : null;
  if (queueClause) and.push(queueClause);

  if (and.length) where.AND = and;
  return where;
}

/**
 * The three SQL-expressible work-queue predicates, defined ONCE.
 *
 * D-3: the strip rendered a real number for one card and a literal em-dash for
 * the other three, and even the one number was `midMigration` borrowed from the
 * segment counts rather than a count of never-invited people. So the card said
 * one thing and the list it opened said another.
 *
 * Counting these with hand-written clauses would have reproduced that gap in a
 * new place, so the card counts and the filter both read this map. Change a
 * predicate and both move together, by construction.
 */
/**
 * A function, not a constant: two of these predicates are time-relative, and a
 * module-level object would freeze "48 hours ago" at the moment the server
 * booted.
 */
export function queueClauses(now: Date = new Date()): Record<
  Exclude<MemberListFilters["queue"], null>,
  Prisma.MemberWhereInput
> {
  return {
    // Someone the club imported and has never once written to. Not "no
    // invitation recorded" in general — a manually-added walk-in was never
    // supposed to get one, and putting them in this queue makes the number
    // un-actionable.
    //
    // …and not someone who is already set up. `activationEmailSentAt` records
    // one specific email; a member who completed onboarding another way (staff
    // activation, self-signup, a guardian link) still has it null forever,
    // while migrationStatus stays non-null. The card read 41 on 2026-08-13 and
    // 8 of those were done — they have an activatedAt, a linked user account,
    // or a terminal migrationStatus. "Never invited" is a to-do list, so
    // anyone demonstrably finished is excluded and the number is 33.
    neverInvited: {
      migrationStatus: { not: null, notIn: ["ACTIVATED", "COMPLETED"] },
      activationEmailSentAt: null,
      activatedAt: null,
      userId: null,
    },
    blocked: { blockedReason: { not: null } },
    // Nothing to reach them on, theirs or a guardian's. Any one channel is enough
    // to not be in this queue.
    missingContact: { email: null, guardianEmail: null, phone: null, guardianPhone: null },
    // A membership checkout that was opened and abandoned. The pending row is
    // created before Stripe Checkout and nothing expires it, so these sit
    // forever with the member training unbilled. 48h of grace so somebody who
    // is mid-purchase right now does not appear.
    stalledCheckout: {
      subscriptions: {
        some: {
          status: "pending",
          stripeSubscriptionId: null,
          createdAt: { lt: new Date(now.getTime() - 48 * 3600_000) },
        },
      },
    },
    // Attended recently and either holds no active membership at all, or holds
    // a cash membership with no payment ever recorded against it.
    //
    // MANUAL rows are exempt from the money test in countsAsMembership on
    // purpose — a cash member IS a member and must not silently flip inactive
    // because nobody keyed the receipt. The gap does not disappear, it moves
    // here: "member, owes money" is the honest reading, and it is actionable.
    // A live membership with a date on which it STOPS, close enough to have
    // the re-sign conversation. This is the queue the EXPIRING_MEMBERSHIP
    // action item has linked to since 2.5.1a — `?filter=expiring` was never a
    // real filter, so the card's only call to action opened an unfiltered
    // roster.
    //
    // 90 days, not 14. A three-month commitment ending in six weeks needs a
    // conversation now; finding out a fortnight before means asking a family
    // to re-sign under time pressure. Eight of Frog Empire's memberships end
    // between 2026-08-27 and 2026-11-23 and not one of them was inside the old
    // window on the day this was written.
    //
    // `endDate` is the honest field here even though it is unreliable — the
    // two bugs that made it unreliable (a cancellation that never wrote back,
    // an end date Stripe never received) are fixed in this same batch, so from
    // here it means what it says. A row whose endDate is already past is
    // excluded: that is an expiry to sweep, not a renewal to sell.
    // Both conditions live inside ONE `some`, so it is the same subscription
    // that is active AND ending. Split across two clauses this would match a
    // member with a live open-ended plan and a separate long-dead row that
    // happens to carry a date, which is not a renewal conversation.
    endingSoon: {
      subscriptions: {
        some: {
          status: "active",
          endDate: { gte: now, lte: new Date(now.getTime() + ENDING_SOON_WINDOW_DAYS * 86400_000) },
        },
      },
    },
    // B14 (Julian, 2026-09-22, decision b) — the queue the UPCOMING_RENEWAL_LARGE
    // card had nowhere to point at. A live membership whose next money moment
    // lands inside 7 days: the Stripe period end (card charge), the cash
    // paid-through date (collect the next one), or the row's own end date (a
    // renewal to sell). One `some`, so it is the same row that is active AND due.
    // Nothing here is a Paused member: a break is not a renewal conversation —
    // that is the `paused` card beside this one.
    renewingSoon: {
      status: { not: "PAUSED" },
      subscriptions: {
        some: {
          status: "active",
          OR: [
            { currentPeriodEnd: { gte: now, lte: new Date(now.getTime() + RENEWING_SOON_WINDOW_DAYS * 86400_000) } },
            { paidThroughDate: { gte: now, lte: new Date(now.getTime() + RENEWING_SOON_WINDOW_DAYS * 86400_000) } },
            { endDate: { gte: now, lte: new Date(now.getTime() + RENEWING_SOON_WINDOW_DAYS * 86400_000) } },
          ],
        },
      },
    },
    // B14 (decision a) — owner-controlled PAUSED is sticky and otherwise
    // invisible; Wyatt Eastman would sit as an expired row nobody looks at.
    // No date field yet (that is B13's `pausedUntil`); the card keeps them in
    // view every time the roster loads.
    paused: { status: "PAUSED" },
    trainingUnbilled: {
      attendanceRecords: { some: { createdAt: { gte: new Date(now.getTime() - 30 * 86400_000) } } },
      OR: [
        { subscriptions: { none: { status: "active" } } },
        {
          // Transactions hang off the MEMBER, not the subscription (offline rows
          // have no stripeSubscriptionId to join on), so the money test is
          // member-level — but it MUST be scoped to membership money.
          //
          // The first cut asked "has this member paid anything", and Barrett
          // David's $120 cash for the College Combine answered yes, hiding a
          // membership he has never paid for. An event ticket is not a
          // membership payment, and a queue that quietly drops people is worse
          // than no queue.
          subscriptions: { some: { status: "active", billingType: "MANUAL", price: { gt: 0 } } },
          transactions: {
            none: {
              status: "SUCCEEDED",
              reconciliationStatus: { not: "VOID" },
              type: "MEMBERSHIP",
            },
          },
        },
      ],
    },
  };
}

/** Back-compat for existing callers that want today's predicates. */
export const QUEUE_CLAUSES = queueClauses();

const ORDER_BY: Record<MemberListFilters["sort"], Prisma.MemberOrderByWithRelationInput[]> = {
  // "Last seen" has no single column — the closest true fact is the linked
  // user's last login, and members with no login sort last rather than first.
  lastSeen: [{ user: { lastLoginAt: { sort: "desc", nulls: "last" } } }, { createdAt: "desc" }],
  name: [{ lastName: "asc" }, { firstName: "asc" }],
  joined: [{ joinedAt: "desc" }],
  balance: [{ createdAt: "desc" }],
};

/** Does a serialized row survive the derived half of the filter? */
export function matchesDerived(m: SerializedMember, f: MemberListFilters): boolean {
  if (f.membership && m.tracks.membership.track !== f.membership) return false;
  if (f.setupState && m.tracks.accountSetup.track !== f.setupState) return false;

  // 2026-12-15 — the new computed-status chips. One chip; no stacking.
  if (f.computedStatus) {
    if (m.computedStatus.status !== f.computedStatus) return false;
  }
  // Flags only narrow ACTIVE. On any other status, applying a flag says
  // "show nothing" rather than silently ignoring it (that would make the
  // chip feel broken on Trial/Prospect/Lead/Former).
  if (f.pastDueOnly) {
    if (m.computedStatus.status !== "ACTIVE" || !m.computedStatus.pastDue) return false;
  }
  if (f.compOnly) {
    if (m.computedStatus.status !== "ACTIVE" || !m.computedStatus.comp) return false;
  }

  if (f.personType && f.personType !== "everyone") {
    const roles = new Set(m.tracks.role.map((r) => r.role));
    const meter = m.tracks.accountSetup.meter;
    switch (f.personType) {
      case "athletes":
        if (!roles.has("ATHLETE")) return false;
        break;
      case "parents":
        if (!roles.has("PARENT")) return false;
        break;
      case "accountHolders":
        if (!roles.has("ACCOUNT_HOLDER")) return false;
        break;
      case "prospects":
        if (m.tracks.membership.track !== "PROSPECT") return false;
        break;
      case "inactive":
        if (m.tracks.membership.track !== "INACTIVE") return false;
        break;
      case "midMigration":
        if (!meter.applicable || meter.step >= meter.total) return false;
        break;
    }
  }
  return true;
}

/** A roster row plus its household key (B6 family collapse). */
export type RosterListMember = SerializedMember & {
  familyKey: string | null;
  /** Only on the two renewal queues: "Renews Dec 3 · $110" / "Ends Dec 3 · doesn't renew", one per live membership. */
  renewalLines?: string[];
};

/** The renewal queues list both kinds on purpose (a charge to expect, a re-sign
 *  to sell). Each row says which it is. One read for the page. */
async function withRenewalLines(clubId: string, f: MemberListFilters, rows: RosterListMember[], now: Date): Promise<RosterListMember[]> {
  if ((f.queue !== "renewingSoon" && f.queue !== "endingSoon") || rows.length === 0) return rows;
  const [subs, club] = await Promise.all([
    prisma.memberSubscription.findMany({
      where: { memberId: { in: rows.map((r) => r.id) }, status: "active", member: { clubId } },
      select: { ...RENEWAL_SELECT, memberId: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.club.findUnique({ where: { id: clubId }, select: { passProcessingFees: true, passPlatformFee: true, tier: true } }),
  ]);
  const views = await renewalViews(subs, club ? feePolicyFor(club) : false, now);
  return rows.map((r) => ({ ...r, renewalLines: subs.filter((s) => s.memberId === r.id).map((s) => views[s.id].line) }));
}

export type MemberListResult = {
  members: RosterListMember[];
  /**
   * 2026-12-15 — the computed-status chip counts (Active/Trial/Prospect/Lead/
   * Former + Past due + Comp + parents). Null when total > COUNT_CAP, matching
   * the person-type `counts` field above.
   */
  computedCounts: ComputedStatusChipCounts | null;
  /**
   * B6 — values for the Filters panel: every tag and gender in use in the club
   * (not just the loaded page, and not narrowed by the current filter).
   */
  facets: { tags: string[]; genders: string[] };
  pagination: { total: number; page: number; pageSize: number; pages: number };
  counts: PersonTypeCounts | null;
  countsCapped: boolean;
  /**
   * Rows in `members` that this roster deliberately never shows, so the header
   * can account for them instead of leaving a silent gap.
   *
   * Julian counted 293 rows in the table against a header reading "281 people"
   * and had no way to tell whether the missing 12 were deleted, archived, or
   * hidden by a filter he couldn't see. They are archived (soft-deleted) — but
   * a number that can't explain itself is a bug report waiting to happen, so
   * the roster now states the exclusion rather than making it inferable.
   *
   * `historical` counts imported records kept for all-time reporting only
   * (2.5.9). Zero at Frog Empire today; listed separately because "archived by
   * staff" and "imported as history" are different answers to the same question.
   */
  excluded: { archived: number; historical: number };
  /**
   * The work-queue strip's four numbers (D-3).
   *
   * Counted against the same base `where` a staffer would see with no filters —
   * so clicking a card lands on exactly the rows it counted — and null past
   * COUNT_CAP, matching `counts`. A wrong number here sends staff to chase work
   * that isn't there; no number at all is the honest answer at that scale.
   */
  queueCounts: { neverInvited: number; blocked: number; missingContact: number; duplicates: number; renewingSoon: number; paused: number; pausedNextResume?: string | null } | null;
};

/**
 * Gather the per-member signals the pure rules need but the base select cannot
 * cheaply carry: attendance existence, and the invitation-delivery rollup.
 *
 * Both are grouped aggregates over the page's member ids, not per-row queries —
 * a per-row query here would be 50 round trips per page load.
 */
export async function buildTrackContext(memberIds: string[], now?: Date): Promise<MemberTrackContext> {
  if (memberIds.length === 0) return { now };

  const [attendance, deliveries, owed, paidSubs] = await Promise.all([
    prisma.attendanceRecord.groupBy({
      by: ["memberId"],
      where: { memberId: { in: memberIds } },
      _count: { _all: true },
      // Last time they were in the room — the 12-month prospect lapse rule
      // (memberTracks.prospectHasLapsed) reads this, never account age.
      _max: { createdAt: true },
    }),
    // Phase 4.5.1's per-send log. Before any invitation has been recorded
    // through it this simply returns nothing and the rules fall back to
    // Member.activationEmailSendCount, which is what they did before.
    prisma.memberInvitationDelivery.findMany({
      where: { memberId: { in: memberIds } },
      select: {
        memberId: true,
        sentAt: true,
        openedAt: true,
        bouncedAt: true,
        sentToEmail: true,
      },
      orderBy: { sentAt: "desc" },
    }),
    // ── Balance owed (§1a Balance column) ────────────────────────────────
    //
    // The column has read "—" for everyone since it shipped, because nothing
    // populated ctx.balanceByMember.
    //
    // "Owed" is deliberately narrow: a PENDING Transaction. That is exactly
    // what the offline-payment rules in CLAUDE.md define as "the amount due,
    // never revenue" — a cash/check/invoice record created at acceptance and
    // flipped to SUCCEEDED when staff record the physical receipt. It is the
    // one figure the club can act on at the desk.
    //
    // What is NOT counted, and why:
    //   • SUCCEEDED / REFUNDED — settled, in either direction.
    //   • VOID — a correction; counting it would resurrect money that was
    //     explicitly written off (EXCLUDE_VOID exists for this).
    //   • A future subscription renewal — not owed, just scheduled. Showing it
    //     would put a balance against every active member in the club.
    prisma.transaction.groupBy({
      by: ["memberId"],
      where: {
        memberId: { in: memberIds },
        status: "PENDING",
        ...EXCLUDE_VOID,
      },
      _sum: { amount: true },
    }),
    // Proof that money ever arrived, per Stripe subscription. countsAsMembership
    // needs it for any priced row: a Stripe trial creates an active
    // subscription at full price and charges nothing, so price alone would
    // count a trialist as a member.
    prisma.transaction.findMany({
      where: {
        member: { id: { in: memberIds } },
        stripeSubscriptionId: { not: null },
        status: "SUCCEEDED",
        reconciliationStatus: { not: "VOID" },
      },
      select: { stripeSubscriptionId: true },
      distinct: ["stripeSubscriptionId"],
    }),
  ]);

  const balanceByMember = new Map<string, number>();
  for (const t of owed) {
    if (!t.memberId) continue;
    const n = Number(t._sum.amount ?? 0);
    // A zero or negative total is not a balance; leave it null so the column
    // renders "—" rather than "$0.00", which reads as a fact rather than an
    // absence.
    if (n > 0) balanceByMember.set(t.memberId, n);
  }

  const attendanceByMember = new Map<string, number>();
  const lastAttendedByMember = new Map<string, Date>();
  for (const a of attendance) {
    if (!a.memberId) continue;
    attendanceByMember.set(a.memberId, a._count._all);
    if (a._max.createdAt) lastAttendedByMember.set(a.memberId, a._max.createdAt);
  }

  const invitationsByMember = new Map<
    string,
    { sends: number; opened: number; bounced: number; lastSentAt: Date | null; lastEmail: string | null }
  >();
  for (const d of deliveries) {
    const cur = invitationsByMember.get(d.memberId) ?? {
      sends: 0,
      opened: 0,
      bounced: 0,
      lastSentAt: null as Date | null,
      lastEmail: null as string | null,
    };
    cur.sends++;
    if (d.openedAt) cur.opened++;
    if (d.bouncedAt) cur.bounced++;
    // Rows arrive newest-first, so the first one seen per member is the latest.
    if (!cur.lastSentAt) {
      cur.lastSentAt = d.sentAt;
      cur.lastEmail = d.sentToEmail;
    }
    invitationsByMember.set(d.memberId, cur);
  }

  const paidStripeSubIds = new Set(
    paidSubs.map((t) => t.stripeSubscriptionId).filter(Boolean) as string[],
  );

  return { attendanceByMember, lastAttendedByMember, invitationsByMember, balanceByMember, paidStripeSubIds, now };
}

export async function listMembers(clubId: string, f: MemberListFilters): Promise<MemberListResult> {
  const where = memberWhere(clubId, f);
  const now = new Date();

  const hasDerivedFilter = Boolean(
    f.membership ||
      f.setupState ||
      (f.personType && f.personType !== "everyone") ||
      // 2026-12-15 — the computed-status chip and its flags are derived too.
      f.computedStatus ||
      f.pastDueOnly ||
      f.compOnly,
  );

  // Independent reads go out together. They used to be awaited one at a time
  // — seven round trips in a row on every roster page, search keystroke and
  // filter change.
  //
  // archived / historical are counted club-wide, not against `where` — the
  // point is to explain rows the roster can never reach under ANY filter, so
  // they must not move when the staffer narrows the view.
  const [total, archived, historical, facets] = await Promise.all([
    prisma.member.count({ where }),
    prisma.member.count({ where: { clubId, deletedAt: { not: null } } }),
    prisma.member.count({ where: { clubId, deletedAt: null, isHistoricalOnly: true } }),
    loadFacets(clubId),
  ]);

  // ── Counts, and the derived-filter path ─────────────────────────────────
  // When a derived filter is active we cannot let the database paginate: the
  // rows it would skip might be exactly the ones that survive the filter. So we
  // serialize the whole matching set, filter, then slice. The cap is what keeps
  // that honest at scale.
  const capped = total > COUNT_CAP;

  if (!capped) {
    const [queueCounts, all] = await Promise.all([
      countQueues(clubId, f),
      prisma.member.findMany({
        where,
        orderBy: ORDER_BY[f.sort],
        select: MEMBER_TRACK_SELECT,
      }),
    ]);
    const [ctx, sourceLabels] = await Promise.all([
      buildTrackContext(
        all.map((m) => m.id),
        now,
      ),
      loadSourceLabels(all.map((m) => m.importBatchId)),
    ]);
    ctx.sourceLabelByBatch = sourceLabels;

    const familyKeys = familyKeysFor(all);
    const serialized: RosterListMember[] = all.map((m) => ({
      ...serializeMemberForList(m, ctx),
      familyKey: familyKeys.get(m.id) ?? null,
    }));
    const counts = countsFrom(serialized);
    // Computed counts are taken from the UN-filtered serialized list so every
    // chip shows how many members would survive if JUST that chip were on —
    // the same discipline the person-type counts use.
    const computedCounts = computedCountsFrom(serialized);
    const filtered = hasDerivedFilter ? serialized.filter((m) => matchesDerived(m, f)) : serialized;

    const start = (f.page - 1) * f.pageSize;
    return {
      members: await withRenewalLines(clubId, f, filtered.slice(start, start + f.pageSize), now),
      pagination: {
        total: filtered.length,
        page: f.page,
        pageSize: f.pageSize,
        pages: Math.max(1, Math.ceil(filtered.length / f.pageSize)),
      },
      facets,
      counts,
      computedCounts,
      countsCapped: false,
      excluded: { archived, historical },
      queueCounts,
    };
  }

  // ── Capped path: database pagination, no derived filters, no counts ──────
  const rows = await prisma.member.findMany({
    where,
    orderBy: ORDER_BY[f.sort],
    select: MEMBER_TRACK_SELECT,
    skip: (f.page - 1) * f.pageSize,
    take: f.pageSize,
  });
  const [ctx, sourceLabels] = await Promise.all([
    buildTrackContext(
      rows.map((m) => m.id),
      now,
    ),
    loadSourceLabels(rows.map((m) => m.importBatchId)),
  ]);
  ctx.sourceLabelByBatch = sourceLabels;

  const pageFamilyKeys = familyKeysFor(rows);
  return {
    members: await withRenewalLines(clubId, f, rows.map((m) => ({ ...serializeMemberForList(m, ctx), familyKey: pageFamilyKeys.get(m.id) ?? null })), now),
    facets,
    pagination: {
      total,
      page: f.page,
      pageSize: f.pageSize,
      pages: Math.max(1, Math.ceil(total / f.pageSize)),
    },
    counts: null,
    computedCounts: null,
    countsCapped: true,
    excluded: { archived, historical },
    queueCounts: null,
  };
}

/**
 * The work-queue numbers (four cards since D-3, six since B14).
 *
 * Search and the other chips are deliberately excluded from the base: the strip
 * answers "what needs doing in this club", and having it shrink as someone
 * types in the search box would make it useless as a to-do list. Only the queue
 * clause itself varies per card.
 */
async function countQueues(clubId: string, f: MemberListFilters) {
  const base = memberWhere(clubId, {
    ...f,
    queue: null,
    search: "",
    tag: "",
    gender: "",
    ageMin: null,
    ageMax: null,
    customFieldId: null,
    customFieldValue: null,
    letter: null,
  });
  const q = queueClauses();
  const [neverInvited, blocked, missingContact, duplicates, renewingSoon, paused, nextResume] = await Promise.all([
    prisma.member.count({ where: { AND: [base, q.neverInvited] } }),
    prisma.member.count({ where: { AND: [base, q.blocked] } }),
    prisma.member.count({ where: { AND: [base, q.missingContact] } }),
    countDuplicateGroups(clubId),
    prisma.member.count({ where: { AND: [base, q.renewingSoon] } }),
    prisma.member.count({ where: { AND: [base, q.paused] } }),
    // B13 slice 4 — the Paused card says when the next one is back.
    prisma.memberSubscription.findFirst({
      where: { member: { AND: [base, q.paused] }, pausedAt: { not: null }, pausedUntil: { gt: new Date() } },
      orderBy: { pausedUntil: "asc" },
      select: { pausedUntil: true },
    }),
  ]);
  return {
    neverInvited, blocked, missingContact, duplicates, renewingSoon, paused,
    pausedNextResume: nextResume?.pausedUntil ? nextResume.pausedUntil.toISOString() : null,
  };
}

/**
 * B6 — the tag and gender values in use across the club, for the Filters
 * panel. One lean distinct query; the panel falls back to free text anyway.
 */
async function loadFacets(clubId: string): Promise<{ tags: string[]; genders: string[] }> {
  const rows = await prisma.member.findMany({
    where: { clubId, deletedAt: null, isHistoricalOnly: false },
    select: { tags: true, gender: true },
    distinct: ["tags", "gender"],
  });
  const genders = new Map<string, string>();
  for (const r of rows) {
    const g = r.gender?.trim();
    if (g && !genders.has(g.toLowerCase())) genders.set(g.toLowerCase(), g);
  }
  return {
    tags: distinctTags(rows),
    genders: Array.from(genders.values()).sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * How many duplicate GROUPS exist — the same number `/api/members/duplicates`
 * would show, because it runs the same `groupDuplicates`.
 *
 * Groups, not rows: "9 possible duplicates" means nine decisions to make, which
 * is what an owner is budgeting time against. Counting rows would say 18 for
 * the same nine pairs.
 *
 * Note the `where` deliberately matches the duplicates route (`deletedAt: null`,
 * no `isHistoricalOnly` filter) rather than the roster's — the card links to
 * that page, and the two must agree with each other.
 */
async function countDuplicateGroups(clubId: string): Promise<number> {
  const rows = await prisma.member.findMany({
    where: { clubId, deletedAt: null },
    select: {
      id: true, firstName: true, lastName: true, dateOfBirth: true,
      email: true, phone: true, guardianEmail: true, guardianPhone: true,
    },
  });
  // The guardianEmail COLUMN is not the whole guard — a stale one let a child
  // cluster with their own father. The duplicates route loads the confirmed
  // guardian links for the same reason, and this count has to load them too or
  // the card and the page it links to go back to disagreeing.
  const guardianContacts = await loadGuardianContacts(clubId, rows.map((r) => r.id));
  return groupDuplicates(
    rows.map((r) => ({ ...r, guardianContacts: guardianContacts.get(r.id) })),
  ).length;
}

/**
 * Resolve a query-scoped bulk selection into concrete member ids.
 *
 * The handoff is emphatic that "Select all N matching this filter" must send an
 * INTENT, not 500 ids — otherwise the client is bounded by what it has loaded,
 * which is exactly the bug that made bulk actions silently apply to page one.
 */
export async function resolveSelection(
  clubId: string,
  selection: { mode: "ids" | "allMatching"; ids?: string[]; filter?: Partial<MemberListFilters> },
): Promise<string[]> {
  if (selection.mode === "ids") {
    if (!selection.ids?.length) return [];
    // Re-scope to the club: an id list arrives from the client and must never
    // be trusted to be in-tenant.
    const rows = await prisma.member.findMany({
      where: { clubId, deletedAt: null, id: { in: selection.ids } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  const f: MemberListFilters = {
    search: "",
    personType: "everyone",
    setupState: null,
    membership: null,
    computedStatus: null,
    pastDueOnly: false,
    compOnly: false,
    plan: null,
    plans: [],
    attendedClassId: null,
    attendedWithinDays: null,
    tag: null,
    gender: null,
    ageMin: null,
    ageMax: null,
    customFieldId: null,
    customFieldValue: null,
    letter: null,
    queue: null,
    sort: "lastSeen",
    page: 1,
    pageSize: MAX_PAGE_SIZE,
    ...selection.filter,
  };

  const rows = await prisma.member.findMany({
    where: memberWhere(clubId, f),
    select: MEMBER_TRACK_SELECT,
  });
  const needsDerived = Boolean(f.membership || f.setupState || (f.personType && f.personType !== "everyone"));
  if (!needsDerived) return rows.map((r) => r.id);

  const ctx = await buildTrackContext(rows.map((m) => m.id));
  return rows
    .map((m) => serializeMemberForList(m, ctx))
    .filter((m) => matchesDerived(m, f))
    .map((m) => m.id);
}

/** Re-exported so route handlers do not need two imports. */
export { MEMBER_TRACK_SELECT, ACTIVE_GUARDIAN_LINK, membershipTrackFor, nextAction, rolesFor, toTrackInput };
export type { MemberTrackInput, SerializedMember, PersonTypeCounts };
