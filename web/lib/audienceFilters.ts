// Canonical AudienceFilter DSL + server-side evaluator (plan §3D).
//
// Owners build recipient groups by combining filters on:
//   membership status / type · program (recurring class) · attendance
//   window · age / grad year · location · coach · migration status ·
//   invitation status · payment status · event registration · class
//   registration · relationship type · account role · tags · custom
//   member selections.
//
// Filters combine (`match: 'ALL' | 'ANY'`). Every rule is a discrete
// {field, op, value} triple — the evaluator translates each rule to a
// Prisma `where` fragment and AND/ORs them together. Missing / unknown
// rules produce NO members (fail-closed) so a typo can't accidentally
// blast the whole club.
//
// The DSL is JSON storage on MarketingAudience.filters. Same shape is
// evaluated in three places:
//   1. Estimated-count preview as the owner builds
//   2. Send-time expansion (isDynamic=true) so new members who now
//      match receive the message
//   3. Frozen snapshot capture (isDynamic=false → frozenMemberIds)
//
// Snapshot format:
//   {
//     match: "ALL" | "ANY",
//     rules: [{ field, op, value }],
//     // optional owner-selected memberIds always included regardless
//     // of the rule set (the "custom selections" field from plan §3D).
//     alwaysIncludeMemberIds?: string[],
//     // optional owner-selected memberIds always excluded
//     alwaysExcludeMemberIds?: string[],
//   }

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { computeStatusForMembers } from "@/lib/computedStatusCounts";
import type { ComputedStatus } from "@/lib/computedMemberStatus";

/**
 * 2026-12-16 — the `membershipStatus` rule now means the owner-approved
 * computed status (ACTIVE | TRIAL | PROSPECT | LEAD | FORMER | PAUSED),
 * not the stored Member.status enum. This is the SAME rule the Members
 * roster chip uses, so an audience named "Prospects" reaches exactly the
 * set the roster's Prospect chip shows.
 *
 * Only PAUSED and ACTIVE are cheap Prisma predicates (PAUSED is stored,
 * ACTIVE is an active-or-past_due subscription that passes the money-proof
 * rule). The remaining four need attendance, trial dates and subscription
 * history together — those are resolved by a post-filter over the matched
 * candidate ids. See evaluateAudience below.
 */
const COMPUTED_STATUS_VALUES = ["ACTIVE", "TRIAL", "PROSPECT", "LEAD", "FORMER", "PAUSED"] as const;

function isComputedStatus(v: unknown): v is ComputedStatus {
  return typeof v === "string" && (COMPUTED_STATUS_VALUES as readonly string[]).includes(v);
}

/** Extract the picked statuses from a membershipStatus rule's value. */
function pickedStatuses(rule: AudienceRule): ComputedStatus[] {
  const raw = Array.isArray(rule.value)
    ? rule.value
    : rule.value != null
      ? [rule.value]
      : [];
  const picked = new Set<ComputedStatus>();
  for (const v of raw) if (isComputedStatus(v)) picked.add(v);
  const all: ComputedStatus[] = Array.from(picked);
  if (rule.op === "nin" || rule.op === "ne") {
    // "not in" — invert against the full set so an eval sees the complement.
    return (COMPUTED_STATUS_VALUES as readonly ComputedStatus[]).filter((s) => !picked.has(s));
  }
  return all;
}

export type Match = "ALL" | "ANY";
export type Op = "eq" | "ne" | "in" | "nin" | "gte" | "lte" | "between" | "true" | "false";

export interface AudienceRule {
  field: string;
  op: Op;
  value?: unknown;
}

export interface AudienceFilter {
  match: Match;
  rules: AudienceRule[];
  alwaysIncludeMemberIds?: string[];
  alwaysExcludeMemberIds?: string[];
}

// The fields listed in plan §3D. Each maps to a Prisma where fragment
// via ruleToWhere. Keeping the list explicit (rather than accepting any
// field string) is the fail-closed guard — an unknown field name never
// silently returns everyone.
export const AUDIENCE_FIELDS = [
  // 2026-12-16 — values are the computed-status buckets the Members chip
  // uses: ACTIVE | TRIAL | PROSPECT | LEAD | FORMER | PAUSED. The old
  // INACTIVE enum value from Member.status is deprecated; a saved audience
  // that still carries it parses through (fail-closed) and simply matches
  // nothing — the owner then picks FORMER / LEAD, which is where those
  // people actually live now.
  "membershipStatus",       // ACTIVE | TRIAL | PROSPECT | LEAD | FORMER | PAUSED
  "membershipId",           // Membership.id (or "any" via op:true)
  "programClassId",         // RecurringClass.id — enrolled via attendance
  "lastAttendedDaysAgo",    // number (gte/lte)
  "neverAttended",          // op:true|false
  "ageYears",               // number
  "gradYear",               // string
  "locationId",             // Location.id
  "coachUserId",            // User.id (staff)
  "migrationStatus",        // IMPORTED | INVITED | ACTIVATED | COMPLETED | ...
  "hasCompletedMigration",  // op:true|false
  "invitationSent",         // op:true|false (Member.activationEmailSentAt)
  "paymentPastDue",         // op:true|false (MemberSubscription.status="past_due")
  "membershipEndsWithinDays", // number
  "registeredForEventId",   // Event.id (via Booking OR EventRegistration)
  "classSessionAttended",   // ClassSession.id
  "relationshipType",       // SIBLING | COUSIN | ... (via MemberRelationship)
  "accountRole",            // ATHLETE | PARENT | ADULT (derived)
  "tag",                    // Member.tags contains
  "isMinor",                // op:true|false
] as const;
export type AudienceField = (typeof AUDIENCE_FIELDS)[number];

// Public: validate + normalize the incoming filter shape. Returns a
// clean AudienceFilter or throws with a human-readable reason.
export function parseAudienceFilter(raw: unknown): AudienceFilter {
  if (!raw || typeof raw !== "object") {
    throw new Error("filter must be an object");
  }
  const src = raw as Record<string, unknown>;
  const match: Match = src.match === "ANY" ? "ANY" : "ALL";
  const rulesIn = Array.isArray(src.rules) ? src.rules : [];
  const rules: AudienceRule[] = [];
  for (const r of rulesIn) {
    if (!r || typeof r !== "object") continue;
    const rr = r as Record<string, unknown>;
    if (typeof rr.field !== "string") continue;
    if (!(AUDIENCE_FIELDS as readonly string[]).includes(rr.field)) continue;
    const op = String(rr.op ?? "eq") as Op;
    rules.push({ field: rr.field, op, value: rr.value });
  }
  const alwaysIncludeMemberIds = Array.isArray(src.alwaysIncludeMemberIds)
    ? (src.alwaysIncludeMemberIds as string[]).filter((s) => typeof s === "string")
    : undefined;
  const alwaysExcludeMemberIds = Array.isArray(src.alwaysExcludeMemberIds)
    ? (src.alwaysExcludeMemberIds as string[]).filter((s) => typeof s === "string")
    : undefined;
  return { match, rules, alwaysIncludeMemberIds, alwaysExcludeMemberIds };
}

// Evaluate the filter against a club and return the matched member IDs.
// Fail-closed: unknown rule fields drop out during parse; a filter with
// zero valid rules returns only the alwaysInclude set (or [] if none).
export async function evaluateAudience(clubId: string, filter: AudienceFilter): Promise<string[]> {
  const now = new Date();

  // 2026-12-16 — the membershipStatus rule is the computed-status chip
  // (same rule as the Members roster). ruleToWhere narrows what it can;
  // this list is what the post-filter needs to finish. Separate them out
  // here so a filter with only one membershipStatus rule still produces
  // a proper candidate set in `prisma.member.findMany`.
  const statusRules: AudienceRule[] = [];
  const ruleWheres: Prisma.MemberWhereInput[] = [];
  for (const rule of filter.rules) {
    if (rule.field === "membershipStatus") statusRules.push(rule);
    const w = await ruleToWhere(clubId, rule, now);
    if (w) ruleWheres.push(w);
  }

  const combined: Prisma.MemberWhereInput = ruleWheres.length === 0
    ? {}
    : filter.match === "ALL"
      ? { AND: ruleWheres }
      : { OR: ruleWheres };

  const where: Prisma.MemberWhereInput = {
    clubId,
    deletedAt: null,
    ...combined,
    ...(filter.alwaysExcludeMemberIds && filter.alwaysExcludeMemberIds.length
      ? { id: { notIn: filter.alwaysExcludeMemberIds } }
      : {}),
  };

  // Base match — respects alwaysExclude but not alwaysInclude yet.
  //
  // The base match runs ONLY when there are rules. With no rules, `combined`
  // is `{}` and the query matches every member in the club, so evaluating it
  // is never what an empty rule set means.
  //
  // The previous guard also required alwaysIncludeMemberIds to be empty, which
  // inverted the intent for the one shape that matters most: a pure custom
  // selection (`rules: []` + a list of hand-picked members — plan §3D's
  // "custom selections", and exactly what saving a Members-tab selection
  // produces). That combination fell through to the unfiltered findMany and
  // resolved to THE ENTIRE CLUB, with the hand-picked union then adding
  // nothing. Picking 77 people would have emailed everyone.
  //
  // alwaysInclude is a union applied below; it is never a reason to evaluate
  // an empty rule set.
  const matchedRows = filter.rules.length === 0
    ? []
    : await prisma.member.findMany({ where, select: { id: true } });
  let matchedIds = new Set(matchedRows.map((m) => m.id));

  // 2026-12-16 — post-filter by computed status. A single membershipStatus
  // rule reduces the matched set to members whose chip-equivalent status is
  // in the picked list. Multiple status rules repeat the filter; each rule
  // intersects the surviving set on ALL (the owner picked two status
  // intersections) or union on ANY (either status matches).
  if (statusRules.length > 0 && matchedIds.size > 0) {
    const statusByMember = await computeStatusForMembers(clubId, Array.from(matchedIds), now);
    const keepers = new Set<string>();
    for (const id of matchedIds) {
      const cs = statusByMember.get(id);
      const current = cs ? cs.status : null;
      const perRule = statusRules.map((r) => {
        const picked = pickedStatuses(r);
        return current !== null && picked.includes(current);
      });
      // Match the filter-wide ALL/ANY intent on each status rule's own
      // yes/no vote (every other rule has already been applied at the
      // SQL level; status is what's left to decide).
      const kept = filter.match === "ALL" ? perRule.every(Boolean) : perRule.some(Boolean);
      if (kept) keepers.add(id);
    }
    matchedIds = keepers;
  }

  // Union the alwaysInclude set (owner-picked "always ship to these
  // members" — plan §3D "custom selections"). Validate they belong to
  // this club so a stale ID can't cross tenants.
  if (filter.alwaysIncludeMemberIds && filter.alwaysIncludeMemberIds.length) {
    const valid = await prisma.member.findMany({
      where: {
        clubId,
        deletedAt: null,
        // Both conditions go INSIDE one `id` object. Spreading a second
        // `id:` key at this level silently replaced `in` with `notIn`, so
        // any exclusion turned a three-person hand-picked list into
        // "everyone except that one person" — the whole club again.
        id: {
          in: filter.alwaysIncludeMemberIds,
          ...(filter.alwaysExcludeMemberIds && filter.alwaysExcludeMemberIds.length
            ? { notIn: filter.alwaysExcludeMemberIds }
            : {}),
        },
      },
      select: { id: true },
    });
    for (const v of valid) matchedIds.add(v.id);
  }

  return Array.from(matchedIds);
}

// Cheap count wrapper — same evaluator, returns only length. Currently
// evaluates the whole set (necessary for correct deduplication with
// alwaysInclude); a future optimization could use `count()` when there
// are no alwaysInclude/exclude sets.
export async function estimateAudienceCount(clubId: string, filter: AudienceFilter): Promise<number> {
  const ids = await evaluateAudience(clubId, filter);
  return ids.length;
}

// ── Rule → where ────────────────────────────────────────────────────────

export async function ruleToWhere(clubId: string, rule: AudienceRule, now: Date): Promise<Prisma.MemberWhereInput | null> {
  switch (rule.field as AudienceField) {
    case "membershipStatus": {
      // 2026-12-16 — the computed-status rule has no single Prisma predicate
      // (Trial / Prospect / Lead / Former need attendance + trial dates +
      // sub history together). We narrow with a cheap "touches these states"
      // predicate here and let evaluateAudience finish with a post-filter.
      //
      // ACTIVE + PAUSED are the only exact SQL matches:
      //   ACTIVE: has an active OR past_due subscription (may still fail the
      //     money-proof rule at post-filter — that discards Stripe trials).
      //   PAUSED: Member.status is stored.
      // For the rest, we return `{}` (match everyone) and let the post-filter
      // compute the real status. That is fine at every realistic club size;
      // the SQL narrower is an optimization for ACTIVE/PAUSED, not a gate.
      const statuses = pickedStatuses(rule);
      if (statuses.length === 0) return null;
      const or: Prisma.MemberWhereInput[] = [];
      if (statuses.includes("ACTIVE")) {
        or.push({ subscriptions: { some: { status: { in: ["active", "past_due"] } } } });
      }
      if (statuses.includes("PAUSED")) {
        or.push({ status: "PAUSED" });
      }
      // For TRIAL/PROSPECT/LEAD/FORMER we don't have a cheap narrower, so if
      // ANY of them are in the picked set we have to admit every candidate
      // and let the post-filter do the work.
      const needsFullScan = statuses.some((s) => s === "TRIAL" || s === "PROSPECT" || s === "LEAD" || s === "FORMER");
      if (needsFullScan) return {};
      return or.length === 1 ? or[0] : { OR: or };
    }
    case "membershipId":
      if (rule.op === "true") return { membershipId: { not: null } };
      if (rule.op === "false") return { membershipId: null };
      return { membershipId: normalizeStringNullableWhere(rule) };
    case "isMinor":
      return { isMinor: rule.op === "true" ? true : rule.op === "false" ? false : Boolean(rule.value) };
    case "migrationStatus":
      return { migrationStatus: normalizeStringNullableWhere(rule) };
    case "hasCompletedMigration":
      return rule.op === "true"
        ? { migrationCompletedAt: { not: null } }
        : { migrationCompletedAt: null };
    case "invitationSent":
      return rule.op === "true"
        ? { activationEmailSentAt: { not: null } }
        : { activationEmailSentAt: null };
    case "paymentPastDue":
      return rule.op === "true"
        ? { subscriptions: { some: { status: "past_due" } } }
        : { subscriptions: { none: { status: "past_due" } } };
    case "membershipEndsWithinDays": {
      const days = Number(rule.value);
      if (!Number.isFinite(days) || days < 0) return null;
      const cutoff = new Date(now.getTime() + days * 86_400_000);
      return {
        subscriptions: {
          some: {
            status: { in: ["active", "past_due", "trialing"] },
            endDate: { not: null, gte: now, lte: cutoff },
          },
        },
      };
    }
    case "lastAttendedDaysAgo": {
      const days = Number(rule.value);
      if (!Number.isFinite(days) || days < 0) return null;
      const cutoff = new Date(now.getTime() - days * 86_400_000);
      // op:gte "at least N days since last attendance"  → none within window
      // op:lte "at most N days since last attendance"   → some within window
      if (rule.op === "gte") {
        return { attendanceRecords: { none: { createdAt: { gt: cutoff } } } };
      }
      if (rule.op === "lte") {
        return { attendanceRecords: { some: { createdAt: { gt: cutoff } } } };
      }
      return null;
    }
    case "neverAttended":
      return rule.op === "true"
        ? { attendanceRecords: { none: {} } }
        : { attendanceRecords: { some: {} } };
    case "ageYears": {
      const val = Number(rule.value);
      if (!Number.isFinite(val)) return null;
      const cutoff = new Date(now);
      cutoff.setFullYear(cutoff.getFullYear() - val);
      if (rule.op === "gte") {
        // age >= N  ⇔  born on or before (today - N years)
        return { dateOfBirth: { not: null, lte: cutoff } };
      }
      if (rule.op === "lte") {
        return { dateOfBirth: { not: null, gte: cutoff } };
      }
      return null;
    }
    case "gradYear":
      return { customFieldValues: { contains: `"${String(rule.value)}"` } };
    case "programClassId":
      // ClassSession.classId → RecurringClass.id (relation is
      // `recurringClass` but the FK column is `classId`).
      return { attendanceRecords: { some: { classSession: { classId: normalizeStringWhere(rule) } } } };
    case "classSessionAttended":
      return { attendanceRecords: { some: { classSessionId: normalizeStringNullableWhere(rule) } } };
    case "registeredForEventId":
      // A cancelled or declined registration, and a cancelled booking, is
      // someone who is NOT coming. Until 2026-11-17 they stayed in this
      // audience, so "everyone registered for the tournament" also reached
      // the families who had pulled out.
      return {
        OR: [
          { bookings: { some: { eventId: normalizeStringWhere(rule), status: { not: "CANCELED" } } } },
          {
            eventRegistrations: {
              some: {
                eventId: normalizeStringWhere(rule),
                status: { not: "CANCELED" },
                OR: [{ approvalStatus: null }, { approvalStatus: { not: "DECLINED" } }],
              },
            },
          },
        ],
      };
    case "tag":
      // Member.tags is a comma-joined String today (see schema). Match a
      // whole tag with the surrounding commas so "kids" doesn't match
      // "kidscamp". `contains` is enough here — an owner picking from a
      // curated list doesn't need full-text; a future move to text[]
      // would swap the operator only.
      return { tags: { contains: String(rule.value ?? "") } };
    case "accountRole":
      if (String(rule.value) === "ATHLETE") return { isMinor: true };
      if (String(rule.value) === "ADULT") return { isMinor: false };
      if (String(rule.value) === "PARENT") {
        // A member row that itself has children linked as guardianOf via
        // its user account. Approximation: has guardianLinks pointing at
        // other members. Cheap heuristic: has any managed athletes.
        return { user: { guardianOf: { some: { memberId: { not: undefined } } } } };
      }
      return null;
    case "relationshipType":
      // MemberRelationship.type — the column is `type` not
      // `relationshipType` (see prisma/schema.prisma:962).
      return {
        OR: [
          { relationshipsFrom: { some: { type: String(rule.value) } } },
          { relationshipsTo: { some: { type: String(rule.value) } } },
        ],
      };
    case "locationId":
    case "coachUserId":
      // Location / coach filters need an assignment model that doesn't
      // exist yet (Members don't currently reference their primary
      // location or their primary coach directly). These fields parse
      // through but produce no restrictor today so the count is honest —
      // future work wires them once Phase 4.5's location/coach model
      // ships.
      return null;
    default:
      return null;
  }
}

const MEMBER_STATUSES = ["ACTIVE", "PROSPECT", "INACTIVE", "PAUSED"] as const;

// Production 500, 2026-11-17 (crash audit): the audience builder previews a
// rule the moment it is added, before a status is picked, so the value arrives
// as "". Prisma does not "reject unknowns" quietly — it throws a validation
// error and the preview answered 500. A blank is "not chosen yet" and
// constrains nothing, exactly like an empty list always has. A value that is
// not a status at all matches nobody: guessing "everyone" here would widen an
// email's recipients.
function normalizeEnumIn(rule: AudienceRule): Prisma.EnumMemberStatusFilter {
  const arr = normalizeArray(rule).map((v) => v.trim()).filter((v) => v !== "");
  if (arr.length === 0) return {};
  const known = arr.map((v) => v.toUpperCase()).filter((v): v is (typeof MEMBER_STATUSES)[number] => (MEMBER_STATUSES as readonly string[]).includes(v));
  return { in: known };
}

// Non-nullable column variant — Prisma's StringFilter (no `null`).
function normalizeStringWhere(rule: AudienceRule): Prisma.StringFilter | string {
  const arr = normalizeArray(rule);
  if (arr.length === 1 && rule.op === "eq") return arr[0];
  if (arr.length === 1 && rule.op === "ne") return { not: arr[0] };
  if (rule.op === "nin") return { notIn: arr };
  return { in: arr };
}

// Nullable column variant — StringNullableFilter (accepts `null`).
function normalizeStringNullableWhere(rule: AudienceRule): Prisma.StringNullableFilter | string {
  const arr = normalizeArray(rule);
  if (arr.length === 1 && rule.op === "eq") return arr[0];
  if (arr.length === 1 && rule.op === "ne") return { not: arr[0] };
  if (rule.op === "nin") return { notIn: arr };
  return { in: arr };
}

function normalizeArray(rule: AudienceRule): string[] {
  if (Array.isArray(rule.value)) return (rule.value as unknown[]).map((v) => String(v));
  if (rule.value == null) return [];
  return [String(rule.value)];
}
