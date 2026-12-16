/**
 * 2026-12-15 — Part C of Julian's batch: event confirmation emails go per
 * guardian email, and when a guardian has two kids in the same event, the
 * email names both. These tests pin the dedupe + combine logic that lives
 * in lib/eventGuardianDispatch (the DB-touching function composes these
 * three helpers).
 *
 *   npx tsx scripts/event-guardian-dispatch-tests.ts
 */
import {
  composeDispatch,
  dedupeGuardianEmails,
  siblingsByEmailFrom,
} from "../lib/eventGuardianDispatch";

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

console.log("dedupeGuardianEmails:");
{
  const g = dedupeGuardianEmails([
    { recipientEmail: "Mom@Example.com", recipientDisplayName: "Mom", athleteMemberId: "a" },
    { recipientEmail: "mom@example.com", recipientDisplayName: "Mum", athleteMemberId: "b" },
    { recipientEmail: "dad@example.com", recipientDisplayName: "Dad", athleteMemberId: "a" },
  ]);
  check("case-insensitive dedupe", g.size === 2);
  check("first writer wins on display name", g.get("mom@example.com")?.displayName === "Mom");
}
{
  const g = dedupeGuardianEmails([
    { recipientEmail: "", recipientDisplayName: null, athleteMemberId: "a" },
    { recipientEmail: "not-an-email", recipientDisplayName: null, athleteMemberId: "a" },
    { recipientEmail: "  spaces@x.com ", recipientDisplayName: null, athleteMemberId: "a" },
  ]);
  check("rejects blanks and malformed addresses", g.size === 1);
  check("trims whitespace", g.has("spaces@x.com"));
}

console.log("\nsiblingsByEmailFrom:");
{
  const idx = siblingsByEmailFrom([
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "a" },
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "b" },
    { recipientEmail: "dad@ex.com", recipientDisplayName: "Dad", athleteMemberId: "a" },
  ]);
  check("mom reaches both kids", idx.get("mom@ex.com")?.size === 2);
  check("dad reaches one kid (so far)", idx.get("dad@ex.com")?.size === 1);
}

console.log("\ncomposeDispatch — the whole story:");
{
  // Setup: kid B just registered. Kid A is already registered to the same
  // event. Mom guards both; Dad guards only A.
  const guardians = dedupeGuardianEmails([
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "b" },
    { recipientEmail: "dad@ex.com", recipientDisplayName: "Dad", athleteMemberId: "b" },
  ]);
  // Mom reaches A + B (both registered). Dad reaches A (also registered).
  const siblingsByEmail = siblingsByEmailFrom([
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "a" },
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "b" },
    { recipientEmail: "dad@ex.com", recipientDisplayName: "Dad", athleteMemberId: "a" },
    { recipientEmail: "dad@ex.com", recipientDisplayName: "Dad", athleteMemberId: "b" },
  ]);
  const nameByMember = new Map([
    ["a", "Alex Smith"],
    ["b", "Jordan Smith"],
  ]);
  const dispatch = composeDispatch({
    triggerMemberId: "b",
    triggerFirstName: "Jordan",
    guardians,
    siblingsByEmail,
    nameByMember,
  });

  check("one dispatch per guardian email", dispatch.length === 2);
  const mom = dispatch.find((d) => d.email === "mom@ex.com")!;
  check(
    "mom's email lists triggering kid FIRST, then sibling",
    mom.allAthleteNames.length === 2 &&
      mom.allAthleteNames[0] === "Jordan Smith" &&
      mom.allAthleteNames.includes("Alex Smith"),
    JSON.stringify(mom.allAthleteNames),
  );
  const dad = dispatch.find((d) => d.email === "dad@ex.com")!;
  check(
    "dad's email lists both (dad guards both in this setup too)",
    dad.allAthleteNames.length === 2 && dad.allAthleteNames[0] === "Jordan Smith",
    JSON.stringify(dad.allAthleteNames),
  );
}

{
  // One kid, one guardian, no siblings — a lone registration case.
  const guardians = dedupeGuardianEmails([
    { recipientEmail: "lone@ex.com", recipientDisplayName: null, athleteMemberId: "a" },
  ]);
  const siblingsByEmail = siblingsByEmailFrom([
    { recipientEmail: "lone@ex.com", recipientDisplayName: null, athleteMemberId: "a" },
  ]);
  const nameByMember = new Map([["a", "Alex Smith"]]);
  const dispatch = composeDispatch({
    triggerMemberId: "a",
    triggerFirstName: "Alex",
    guardians,
    siblingsByEmail,
    nameByMember,
  });
  check("single-athlete send: one dispatch, one name", dispatch.length === 1 && dispatch[0].allAthleteNames.length === 1);
}

{
  // The dedupe guarantees we never send the same address twice. Simulate
  // mom guarding BOTH kids and divorced dad guarding only kid A, where kid B
  // is the one just registered. Dad should NOT be on the dispatch list.
  const guardians = dedupeGuardianEmails([
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "b" },
    // Dad is NOT in the guardian list for kid B — only mom guards B.
  ]);
  const siblingsByEmail = siblingsByEmailFrom([
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "a" },
    { recipientEmail: "mom@ex.com", recipientDisplayName: "Mom", athleteMemberId: "b" },
    { recipientEmail: "dad@ex.com", recipientDisplayName: "Dad", athleteMemberId: "a" },
  ]);
  const nameByMember = new Map([
    ["a", "Alex Smith"],
    ["b", "Jordan Smith"],
  ]);
  const dispatch = composeDispatch({
    triggerMemberId: "b",
    triggerFirstName: "Jordan",
    guardians,
    siblingsByEmail,
    nameByMember,
  });
  check(
    "guardians-of-THIS-kid gates the dispatch (dad of A is not notified about B)",
    dispatch.length === 1 && dispatch[0].email === "mom@ex.com",
  );
}

{
  // Fallback: if nameByMember has no entry, fall back to the trigger's
  // first name so the email still reads correctly.
  const guardians = dedupeGuardianEmails([
    { recipientEmail: "g@ex.com", recipientDisplayName: null, athleteMemberId: "x" },
  ]);
  const dispatch = composeDispatch({
    triggerMemberId: "x",
    triggerFirstName: "Robin",
    guardians,
    siblingsByEmail: new Map(),
    nameByMember: new Map(),
  });
  check(
    "falls back to the trigger first name when no full-name lookup exists",
    dispatch[0].allAthleteNames[0] === "Robin",
  );
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  console.error("\nFailures:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}
