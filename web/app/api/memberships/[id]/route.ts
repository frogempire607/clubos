import { NextResponse } from "next/server";
import { z } from "zod";
import {
  parseOptions,
  serializeOptions,
  validateOptionsForSave,
  type MembershipOption,
} from "@/lib/membershipOptions";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireMembershipAccess, requireStaff } from "@/lib/apiGuard";
import { writeBillingAudit } from "@/lib/billingAudit";
import { diffMembership, describeChanges } from "@/lib/membershipAudit";

// Accept the option objects loosely here and let lib/membershipOptions.parseOptions
// be the ONE validator, exactly as it is the one parser everywhere else.
//
// This used to be a closed z.object of three keys. Zod strips unknown keys, so
// it silently deleted `id`, `contractMonths`, `autoRenewDefault`, `entitlement`
// and `requiredDocumentIds` from every option on every write — the option
// identity that `member_subscriptions.optionId` resolves against. A second
// schema for a blob that already has a parser is exactly the drift the option
// model was consolidated to stop.
//
// Loose does not mean unvalidated: `readOptions` below rejects the request if
// the parser cannot make sense of any entry, so a malformed period still 400s
// rather than being quietly dropped.
const optionSchema = z.record(z.unknown());

// Validation lives in lib/membershipOptions.validateOptionsForSave — one gate,
// shared by both routes, with the message next to the rule. It rejects entries
// the parser cannot read AND two options that share a billing period and a
// price, which is the one shape that makes a subscription's option
// unidentifiable.


const updateSchema = z.object({
  name:                   z.string().min(1).optional(),
  description:            z.string().optional().nullable(),
  options:                z.array(optionSchema).optional(),
  active:                 z.boolean().optional(),
  purchaseAccess:         z.enum(["ANYONE", "STAFF_ONLY"]).optional(),
  autoRenewDefault:       z.boolean().optional(),
  allowCustomDates:       z.boolean().optional(),
  allowBillingDayOverride: z.boolean().optional(),
  defaultBillingDay:      z.number().int().min(1).max(28).optional().nullable(),
  contractMonths:         z.number().int().positive().optional().nullable(),
  trialEnabled:           z.boolean().optional(),
  trialDays:              z.number().int().positive().max(365).optional().nullable(),
  trialAppliesToReturning: z.boolean().optional(),
});

async function requireMembership(id: string, clubId: string) {
  return prisma.membership.findFirst({
    where: { id, clubId, deletedAt: null },
  });
}

export async function GET(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const staffOnly = requireStaff(session);
  if (staffOnly) return staffOnly;

  const membership = await requireMembership(params.id, session.user.clubId);
  if (!membership) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(membership);
}

export async function PATCH(req: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // 2026-10-07: was role-only — any staff login could change a plan's prices.
  // Memberships: edit (same as creating a plan). Turning a plan on or off is
  // archiving, which needs full — checked below once we know it changes.
  const denied = await requireMembershipAccess(session, "edit");
  if (denied) return denied;

  const membership = await requireMembership(params.id, session.user.clubId);
  if (!membership) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    const body = await req.json();
    const data = updateSchema.parse(body);
    if (data.active !== undefined && data.active !== membership.active) {
      const archive = await requireMembershipAccess(session, "archive");
      if (archive) return archive;
    }

    // undefined = the caller is not touching options at all; null = they sent
    // something the parser could not read, which must fail loudly.
    let options: MembershipOption[] | undefined;
    if (data.options) {
      const checked = validateOptionsForSave(data.options);
      if (!checked.ok) {
        return NextResponse.json({ error: checked.error, code: checked.code }, { status: 400 });
      }
      options = checked.options;
    }

    // Snapshot BEFORE the write — this is the only chance to know what it was.
    const beforeOptions = parseOptions(membership.options);

    const updated = await prisma.membership.update({
      where: { id: params.id },
      data: {
        name:                    data.name,
        description:             data.description,
        options:                 options ? serializeOptions(options) : undefined,
        active:                  data.active,
        purchaseAccess:          data.purchaseAccess,
        autoRenewDefault:        data.autoRenewDefault,
        // D5: no longer accepted or written. Prisma ignores an absent key, so
        // whatever value a plan already holds is preserved untouched.
        allowCustomDates:        data.allowCustomDates,
        allowBillingDayOverride: data.allowBillingDayOverride,
        defaultBillingDay:       data.defaultBillingDay,
        contractMonths:          data.contractMonths,
        trialEnabled:            data.trialEnabled,
        // Force trialDays to null when trial is disabled to keep state clean
        trialDays:               data.trialEnabled === false ? null : data.trialDays,
        trialAppliesToReturning: data.trialAppliesToReturning,
      },
    });

    // ── Audit ────────────────────────────────────────────────────────────
    //
    // A plan edit changes what every member on it is entitled to, and until now
    // it left no record at all — `memberships.updatedAt` moving was the entire
    // trail. When "Monthly 2 days (Tue/Thu)" gained a DAYS[2,4] entitlement on
    // 2026-08-25 and a paying member stopped being covered on Mondays, nobody
    // could say who had done it or when.
    //
    // memberId is null: this is a club-level change, not a member-level one.
    // Never let an audit failure fail the save — writeBillingAudit swallows its
    // own errors for exactly this reason.
    const changes = diffMembership(
      {
        scalars: {
          name: membership.name, active: membership.active,
          contractMonths: membership.contractMonths,
          autoRenewDefault: membership.autoRenewDefault,
          trialEnabled: membership.trialEnabled, trialDays: membership.trialDays,
          purchaseAccess: membership.purchaseAccess,
        },
        options: beforeOptions,
      },
      {
        scalars: {
          name: data.name, active: data.active,
          contractMonths: data.contractMonths,
          autoRenewDefault: data.autoRenewDefault,
          trialEnabled: data.trialEnabled,
          trialDays: data.trialEnabled === false ? null : data.trialDays,
          purchaseAccess: data.purchaseAccess,
        },
        options: options ?? beforeOptions,
      },
    );
    if (changes.length > 0) {
      const reaches = changes.filter((c) => c.affectsExistingMembers);
      await writeBillingAudit({
        clubId: session.user.clubId,
        memberId: null,
        actorUserId: session.user.id,
        action: "MEMBERSHIP_PLAN_UPDATED",
        before: { membershipId: params.id, name: membership.name, options: beforeOptions },
        after: { membershipId: params.id, name: updated.name, changes },
        note:
          `"${membership.name}" edited. ${describeChanges(changes)}` +
          (reaches.length
            ? `  — ${reaches.length} change(s) affect members who have already paid.`
            : ""),
      });
    }

    return NextResponse.json(updated);
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.errors }, { status: 400 });
    }
    console.error(err); return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}

export async function DELETE(_: Request, context: { params: Promise<{ id: string }> }) {
  const params = await context.params;
  const session = await getServerSession(authOptions);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  // Memberships: full — not owner-only.
  const denied = await requireMembershipAccess(session, "delete");
  if (denied) return denied;

  const membership = await requireMembership(params.id, session.user.clubId);
  if (!membership) return NextResponse.json({ error: "Not found" }, { status: 404 });

  await prisma.membership.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  });

  return NextResponse.json({ ok: true });
}
