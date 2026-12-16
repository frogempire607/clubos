/**
 * 2026-12-16 — Part F: staff add-to-event now shows the spot picker and the
 * event questions, with a "Skip for now" option.
 *
 * These tests pin the ZOD shape of the extensions payload that both /charge
 * and /bookings accept, and the per-field validation that
 * applyStaffAddExtensions runs on form answers and roster picks. They don't
 * touch Prisma — the applicator's DB writes are exercised by the roster
 * tests from Part C.
 *
 *   npx tsx scripts/staff-add-entries-tests.ts
 */
import {
  staffAddExtensionsSchema,
  type StaffAddExtensions,
} from "../lib/eventStaffAddEntries";
import { eventFormFields, validateFormResponses } from "../lib/eventForm";

let pass = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    pass++;
    console.log(`  ✓ ${label}`);
    return;
  }
  failures.push(detail ? `${label} — ${detail}` : label);
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}

const parse = (body: unknown) => staffAddExtensionsSchema.safeParse(body);

// ─────────────────────────────────────────────────────────────────────────────
// 1. The extension zod shape — what the API routes accept
// ─────────────────────────────────────────────────────────────────────────────

console.log("staffAddExtensionsSchema:");
{
  const r = parse({});
  check("empty extensions are valid (defaults)", r.success);
}
{
  const r = parse({ skipRoster: true });
  check("skipRoster: true parses", r.success && r.data.skipRoster === true);
}
{
  const r = parse({
    entries: [{ rosterId: "r1", positionId: "p1" }],
    formResponses: { color: "blue" },
  });
  check(
    "entries + formResponses parse",
    r.success &&
      Array.isArray(r.data.entries) &&
      r.data.entries[0].rosterId === "r1" &&
      r.data.formResponses?.color === "blue",
  );
}
{
  const r = parse({ entries: [{ rosterId: null, positionId: null }] });
  check("null rosterId/positionId pair parses (unplaced spot)", r.success);
}
{
  // Must not crash on arbitrary extra keys inside each entry — strict mode
  // rejects them so the server never silently accepts something it won't
  // persist.
  const r = parse({ entries: [{ rosterId: "r1", positionId: "p1", nonsense: true }] });
  check("strict entry object rejects stray keys", !r.success);
}
{
  const r = parse({ entries: new Array(51).fill({ rosterId: "r", positionId: "p" }) });
  check("entries over 50 refused (safety cap)", !r.success);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. The form validator — what the applicator runs per-field
// ─────────────────────────────────────────────────────────────────────────────

const FIELDS = eventFormFields([
  { id: "weight_class", label: "Weight class", type: "select", required: true, options: ["60", "66", "72"] },
  { id: "singlet_size", label: "Singlet size", type: "text", required: false },
  { id: "paid_in_advance", label: "Paid in advance?", type: "checkbox", required: false },
]);

console.log("\nvalidateFormResponses:");
{
  const r = validateFormResponses(FIELDS, { weight_class: "66" });
  check("required select answered: ok", r.ok && r.answers.weight_class === "66");
}
{
  const r = validateFormResponses(FIELDS, {});
  check("required missing: fails with field id", !r.ok && (r as { fieldId?: string }).fieldId === "weight_class");
}
{
  const r = validateFormResponses(FIELDS, { weight_class: "77" });
  check("off-list select answer: refused", !r.ok);
}
{
  const r = validateFormResponses(FIELDS, { weight_class: "60", paid_in_advance: "true" });
  check("checkbox true string normalized", r.ok && r.answers.paid_in_advance === true);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. "Skip for now" shape — the UI's second submit path
// ─────────────────────────────────────────────────────────────────────────────

console.log("\nSkip-for-now body shape:");
{
  // What AddAttendeeForm sends when the coach clicks Skip:
  const uiBody: StaffAddExtensions = { skipRoster: true };
  const r = staffAddExtensionsSchema.safeParse(uiBody);
  check("skip body parses", r.success);
}
{
  // When the coach picks a spot but then clicks Skip, the UI sends only
  // skipRoster — not the spot. The applicator then short-circuits.
  const picked: StaffAddExtensions = { skipRoster: true };
  const r = staffAddExtensionsSchema.safeParse(picked);
  check("skip takes precedence over spot in the UI-emitted shape", r.success && r.data.entries === undefined);
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.error("\nFailures:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
