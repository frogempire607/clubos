// 2026-12-16 — staff-side "Add attendee" flow can now attach a spot pick and
// per-athlete form answers at creation time. This file is the ONE server-side
// applicator that both /api/events/[id]/bookings and /charge call after they
// have persisted the booking / registration.
//
// "Skip for now" on the staff form just means: send no entries and no answers.
// The applicator then does nothing; the athlete lands in the Unplaced column
// on the coach's roster (Part C), where they're dragged into a weight.

import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { loadRosterDef, checkPicks, writeEntries } from "@/lib/eventRosterServer";
import { rosterActive } from "@/lib/eventRoster";
import { resolveEventPolicy } from "@/lib/eventPayments";
import { eventFormFields, validateFormResponses, type FormAnswers } from "@/lib/eventForm";

/** Zod shape for the optional staff-add extensions on the add endpoints. */
export const staffAddExtensionsSchema = z
  .object({
    // Spot pick. Either both or neither; the public register route uses the
    // same convention.
    entries: z
      .array(
        z
          .object({
            rosterId: z.string().min(1).nullable().optional(),
            positionId: z.string().min(1).nullable().optional(),
            answers: z.record(z.unknown()).optional(),
          })
          .strict(),
      )
      .max(50)
      .optional(),
    formResponses: z.record(z.unknown()).optional(),
    // Explicit skip for staff-adds. Cleaner than "entries === undefined":
    // the UI sends it when the coach clicks "Skip for now" so this
    // applicator can be strict about half-filled picks.
    skipRoster: z.boolean().optional(),
  })
  .partial();

export type StaffAddExtensions = z.infer<typeof staffAddExtensionsSchema>;

export type StaffAddApplyResult =
  | { ok: true }
  | { ok: false; code: string; message: string; status: number };

/**
 * Attach a staff-picked spot + answers to an already-created registration.
 *
 * Returns `{ ok: true }` when nothing to do (skipRoster / empty payload),
 * when entries wrote cleanly, when formResponses stored cleanly, or both.
 *
 * Returns a structured error when:
 *   · the event's roster has no live rosters/positions but the UI sent one
 *   · a pick is incomplete (rosterId xor positionId)
 *   · writeEntries' lock-aware check (checkPicks) refuses the cell
 *   · formResponses fail the event's form-schema validation
 *
 * All errors leave the caller's registration INTACT — the athlete is still
 * registered and billable, just without the spot or the answers. The staff
 * UI surfaces the message and offers "Skip for now" to move past it.
 */
export async function applyStaffAddExtensions(args: {
  clubId: string;
  eventId: string;
  registrationId: string;
  extensions: StaffAddExtensions;
}): Promise<StaffAddApplyResult> {
  const { clubId, eventId, registrationId, extensions } = args;

  // Nothing to apply → nothing to do. This is the Skip-for-now path.
  const noEntries = !extensions.entries || extensions.entries.length === 0;
  const noAnswers = !extensions.formResponses || Object.keys(extensions.formResponses).length === 0;
  if (extensions.skipRoster || (noEntries && noAnswers)) return { ok: true };

  const event = await prisma.event.findFirst({
    where: { id: eventId, clubId, deletedAt: null },
    select: {
      id: true,
      requiresCoachApproval: true,
      holdSpotDuringReview: true,
      registrationForm: true,
      publicFormIntro: true,
    },
  });
  if (!event) return { ok: false, code: "EVENT_NOT_FOUND", message: "Event not found.", status: 404 };

  const policy = resolveEventPolicy(event as unknown as Parameters<typeof resolveEventPolicy>[0]);

  // ── Form answers ──────────────────────────────────────────────────────────
  const fields = eventFormFields(event.registrationForm);
  const topFields = fields.filter((f) => !f.perEntry);
  const perEntryFields = fields.filter((f) => f.perEntry);

  if (!noAnswers) {
    const check = validateFormResponses(topFields, (extensions.formResponses ?? {}) as FormAnswers);
    if (!check.ok) {
      return { ok: false, code: "FORM_INVALID", message: check.message, status: 400 };
    }
    await prisma.eventRegistration.update({
      where: { id: registrationId },
      data: {
        formResponses: (extensions.formResponses ?? {}) as Prisma.InputJsonValue,
      },
    });
  }

  // ── Spot entries ──────────────────────────────────────────────────────────
  if (!noEntries) {
    const def = await loadRosterDef(eventId);
    const usesRoster = rosterActive(def.rosters, def.positions);
    if (!usesRoster) {
      // Staff sent picks for an event with no roster; treat as Skip (the row
      // is already a registration — nothing to attach).
      return { ok: true };
    }

    const normalized = (extensions.entries ?? []).map((e) => ({
      rosterId: e.rosterId ?? null,
      positionId: e.positionId ?? null,
      answers: (e.answers ?? {}) as FormAnswers,
    }));

    for (const entry of normalized) {
      if ((entry.rosterId === null) !== (entry.positionId === null)) {
        return {
          ok: false,
          code: "INCOMPLETE_PICK",
          message: "Pick a roster AND a position, or send no entry.",
          status: 400,
        };
      }
      if (perEntryFields.length > 0 && entry.rosterId && entry.positionId) {
        const check = validateFormResponses(perEntryFields, entry.answers);
        if (!check.ok) {
          return { ok: false, code: "FORM_INVALID", message: check.message, status: 400 };
        }
      }
    }

    const picks = normalized
      .filter((e): e is { rosterId: string; positionId: string; answers: FormAnswers } => !!e.rosterId && !!e.positionId)
      .map((e) => ({ rosterId: e.rosterId, positionId: e.positionId }));
    if (picks.length > 0) {
      const checked = await checkPicks({
        eventId,
        picks,
        approvalGated: policy.requiresCoachApproval,
        holdSpotDuringReview: policy.holdSpotDuringReview,
        excludeRegistrationId: registrationId,
      });
      if (!checked.ok) {
        return { ok: false, code: checked.code, message: checked.message, status: 409 };
      }
    }

    await writeEntries({
      eventId,
      clubId,
      registrationId,
      entries: normalized,
      approvalGated: policy.requiresCoachApproval,
      holdSpotDuringReview: policy.holdSpotDuringReview,
    });
  }

  return { ok: true };
}
