// Tests for the New email recipient picker (lib/emailRecipientPick.ts) and
// the wiring around it: every quick option's count rules (guests, removed
// registrations, duplicates, unsubscribes), the shortcuts that open the page
// prefilled, the coach limits, and the menu (Campaigns hidden but its pages
// still there). Pure + source checks — no database.
//   npx tsx scripts/email-recipient-pick-tests.ts

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseRecipientPick,
  storedPickAudience,
  readStoredPick,
  readStoredPickDisplay,
  describePick,
  eventRowsForStatus,
  classPickMemberIds,
  membershipPickMemberIds,
  finalizeRecipients,
  contactPersonalization,
  pickAllowedForRestrictedSender,
  restrictToCoachAudience,
  newEmailHref,
  pickFromSearchParams,
  newEmailEntry,
  MAX_PEOPLE,
  type ExtraContact,
} from "../lib/emailRecipientPick";
import type { RecipientResolution, ResolvedRecipient } from "../lib/emailRecipients";
import { readPickedAudience } from "../lib/emailDrafts";
import { NAV } from "../lib/dashboardNav";

const ROOT = join(__dirname, "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

let pass = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (ok) { pass++; console.log(`  ✓ ${label}`); return; }
  failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const params = (q: string) => new URLSearchParams(q.split("?")[1] ?? "");

// ── Parsing ─────────────────────────────────────────────────────────────
console.log("parse");
{
  check("event pick parses", same(parseRecipientPick({ kind: "event", eventId: "e1", status: "paid" }), { kind: "event", eventId: "e1", status: "paid" }));
  check("unknown event status is refused", parseRecipientPick({ kind: "event", eventId: "e1", status: "cancelled" }) === null);
  check("unknown kind is refused", parseRecipientPick({ kind: "anyone" }) === null);
  check("non-object is refused", parseRecipientPick("event") === null);
  const people = parseRecipientPick({ kind: "people", memberIds: ["b", "a", "b"] });
  check("people ids are de-duplicated and sorted", same(people, { kind: "people", memberIds: ["a", "b"] }));
  check("an empty people pick is refused", parseRecipientPick({ kind: "people", memberIds: [] }) === null);
  check(
    `more than ${MAX_PEOPLE} people is refused`,
    parseRecipientPick({ kind: "people", memberIds: Array.from({ length: MAX_PEOPLE + 1 }, (_, i) => `m${i}`) }) === null,
  );
  check("membership with no plan is refused", parseRecipientPick({ kind: "membership", membershipIds: [], standings: ["active"] }) === null);
  check("membership with no standing is refused", parseRecipientPick({ kind: "membership", membershipIds: ["p"], standings: [] }) === null);
  check("everyone/staff parses", same(parseRecipientPick({ kind: "everyone", group: "staff" }), { kind: "everyone", group: "staff" }));
  check("everyone/visitors is refused", parseRecipientPick({ kind: "everyone", group: "visitors" }) === null);
  const cls = parseRecipientPick({ kind: "class", classId: "c", basis: "recent", days: 14 });
  check("class recent pick keeps its window", same(cls, { kind: "class", classId: "c", basis: "recent", days: 14 }));
}

// ── Storage on a draft / saved audience ────────────────────────────────
console.log("storage");
{
  const pick = parseRecipientPick({ kind: "event", eventId: "e1", status: "all" })!;
  const stored = storedPickAudience(pick, { label: "Spring Camp · Everyone registered", count: 12 });
  check("stored pick round-trips", same(readStoredPick(stored), pick));
  check("stored label and count read back", same(readStoredPickDisplay(stored), { label: "Spring Camp · Everyone registered", count: 12 }));
  check("stored pick has no filter rules", same(stored.rules, []));
  check("stored pick has no always-include ids", same(stored.alwaysIncludeMemberIds, []));
  check(
    "an older reader sees no hand-picked list (fails closed, emails nobody)",
    readPickedAudience(stored) === null,
  );
  check("a rules-only audience is not a stored pick", readStoredPick({ match: "ALL", rules: [{ field: "status", op: "eq", value: "ACTIVE" }] }) === null);
  check("garbage is not a stored pick", readStoredPick({ pick: { kind: "nope" } }) === null);
}

// ── Labels ──────────────────────────────────────────────────────────────
console.log("labels");
{
  check("event label names the event and status", describePick({ kind: "event", eventId: "e", status: "unpaid" }, { event: "Spring Camp" }).includes("Spring Camp"));
  check("people label counts", /3/.test(describePick({ kind: "people", memberIds: ["a", "b", "c"] })));
}

// ── Event: guests, removed registrations, paid / not paid ──────────────
console.log("event");
type Row = { id: string; removed: boolean; status: string; memberId: string | null; name: string; email: string | null };
const rows: Row[] = [
  { id: "1", removed: false, status: "PAID", memberId: "m1", name: "Ava Lee", email: "lee@x.com" },
  { id: "2", removed: false, status: "COVERED", memberId: "m2", name: "Ben Lee", email: "lee@x.com" },     // sibling, same family address
  { id: "3", removed: false, status: "OWES", memberId: null, name: "Guest Gail", email: "gail@y.com" },     // guest, no profile
  { id: "4", removed: true, status: "PAID", memberId: "m4", name: "Cancelled Carl", email: "carl@z.com" }, // cancelled
  { id: "5", removed: false, status: "AWAITING_CASH", memberId: "m5", name: "Dee", email: null },
];
{
  const all = eventRowsForStatus(rows, "all");
  check("all keeps everyone not removed", same(all.map((r) => r.id), ["1", "2", "3", "5"]));
  check("cancelled registrations are never included", !all.some((r) => r.removed));
  check("paid = PAID or COVERED", same(eventRowsForStatus(rows, "paid").map((r) => r.id), ["1", "2"]));
  check("unpaid = everything not settled", same(eventRowsForStatus(rows, "unpaid").map((r) => r.id), ["3", "5"]));

  const extras: ExtraContact[] = all.map((r) => ({ email: r.email, name: r.name, memberId: r.memberId, userId: null, kind: r.memberId ? "registrant" : "guest" }));
  const res = finalizeRecipients({ members: null, extras, optOutSet: new Set(), onePerAddress: true });
  check("event: guest without a profile is included", res.send.some((s) => s.email === "gail@y.com" && s.kind === "guest"));
  check("event: one email per address (siblings share one)", res.send.filter((s) => s.email === "lee@x.com").length === 1);
  check("event: sibling counted as duplicate", res.counts.duplicate === 1);
  check("event: no-email registrant is skipped with a reason", res.skipped.some((s) => s.name === "Dee" && s.reason === "NO_EMAIL"));
  check("event: count is 2 addresses", res.counts.send === 2, String(res.counts.send));

  const unsub = finalizeRecipients({ members: null, extras, optOutSet: new Set(["gail@y.com"]), onePerAddress: true });
  check("event: unsubscribed guest is skipped", !unsub.send.some((s) => s.email === "gail@y.com") && unsub.counts.unsubscribed === 1);
}

// ── Final list: members + extras ───────────────────────────────────────
console.log("final list");
{
  const r = (memberId: string, email: string, key = `${email}|${memberId}`): ResolvedRecipient => ({
    memberId, memberFirstName: memberId.toUpperCase(), memberLastName: "X", isMinor: false,
    recipientEmail: email, recipientUserId: null, recipientMemberId: memberId, recipientDisplayName: null,
    dedupeKey: key, athleteMemberId: null,
  });
  const members = {
    send: [r("a", "fam@x.com"), r("b", "fam@x.com"), r("c", "c@x.com")],
    skipped: [
      { memberId: "d", memberFirstName: "D", memberLastName: "X", reason: "OPTED_OUT", attemptedEmail: "d@x.com" },
      { memberId: "e", memberFirstName: "E", memberLastName: "X", reason: "NO_EMAIL", attemptedEmail: null },
      { memberId: "f", memberFirstName: "F", memberLastName: "X", reason: "INVALID_ADDRESS", attemptedEmail: "f@" },
    ],
    counts: { selectedMembers: 6, uniqueAddresses: 2, willSendRows: 3, noEmail: 1 },
  } as unknown as RecipientResolution;

  const one = finalizeRecipients({ members, extras: [], optOutSet: new Set(), onePerAddress: true });
  check("one per address folds a family to one row", one.counts.send === 2);
  check("the folded sibling shows as a duplicate", one.counts.duplicate === 1);
  check("opted-out member → Unsubscribed", one.skipped.some((s) => s.reason === "UNSUBSCRIBED" && s.email === "d@x.com"));
  check("no-email member → No email", one.counts.noEmail === 1);
  check("invalid address member → Invalid", one.counts.invalid === 1);

  const per = finalizeRecipients({ members, extras: [], optOutSet: new Set(), onePerAddress: false });
  check("per-member mode keeps each member's own row", per.counts.send === 3);

  const staff: ExtraContact[] = [
    { email: "C@X.com", name: "Coach C", memberId: null, userId: "u1", kind: "staff" },
    { email: "not-an-email", name: "Bad", memberId: null, userId: "u2", kind: "staff" },
    { email: "  ", name: "Blank", memberId: null, userId: "u3", kind: "staff" },
  ];
  const mixed = finalizeRecipients({ members, extras: staff, optOutSet: new Set(), onePerAddress: false });
  check("an extra whose address is already on the list is a duplicate (case-insensitive)", mixed.skipped.some((s) => s.name === "Coach C" && s.reason === "DUPLICATE"));
  check("an extra with a malformed address is invalid", mixed.skipped.some((s) => s.name === "Bad" && s.reason === "INVALID"));
  check("an extra with a blank address has no email", mixed.skipped.some((s) => s.name === "Blank" && s.reason === "NO_EMAIL"));

  const p = contactPersonalization("Gail Guest", "Frog Empire");
  check("guest personalization uses their first name", p.member_first_name === "Gail" && p.athlete_first_name === "Gail" && p.club_name === "Frog Empire");
}

// ── Class ───────────────────────────────────────────────────────────────
console.log("class");
{
  const now = new Date("2026-12-03T12:00:00Z");
  const d = (days: number) => new Date(now.getTime() + days * 86_400_000);
  const recs = [
    { memberId: "upcoming", status: "PRESENT", sessionDate: d(2), sessionCanceled: false },        // booked next session
    { memberId: "upcomingAbsent", status: "ABSENT", sessionDate: d(2), sessionCanceled: false },
    { memberId: "came10", status: "PRESENT", sessionDate: d(-10), sessionCanceled: false },
    { memberId: "came45", status: "LATE", sessionDate: d(-45), sessionCanceled: false },
    { memberId: "came90", status: "PRESENT", sessionDate: d(-90), sessionCanceled: false },
    { memberId: "absent5", status: "ABSENT", sessionDate: d(-5), sessionCanceled: false },
    { memberId: "cancelled", status: "PRESENT", sessionDate: d(-3), sessionCanceled: true },
    { memberId: "came10", status: "PRESENT", sessionDate: d(-3), sessionCanceled: false },        // repeat visit
  ];
  const reg = classPickMemberIds(recs, "regulars", 30, now).sort();
  check("regulars = booked upcoming + came in the last 60 days", same(reg, ["came10", "came45", "upcoming"]), reg.join(","));
  const recent = classPickMemberIds(recs, "recent", 30, now).sort();
  check("recent 30 days = actually came in, no absences, no cancelled sessions", same(recent, ["came10"]), recent.join(","));
  check("recent window widens with N", classPickMemberIds(recs, "recent", 50, now).includes("came45"));
  check("a member is counted once however often they came", classPickMemberIds(recs, "recent", 30, now).length === 1);
}

// ── Membership (reads subscriptions, never Member.membershipId) ─────────
console.log("membership");
{
  const now = new Date("2026-12-03T12:00:00Z");
  const d = (days: number) => new Date(now.getTime() + days * 86_400_000);
  const subs = [
    { memberId: "act", membershipId: "p1", status: "active", endDate: null },
    { memberId: "trial", membershipId: "p1", status: "trialing", endDate: null },
    { memberId: "due", membershipId: "p1", status: "past_due", endDate: null },
    { memberId: "ending", membershipId: "p1", status: "active", endDate: d(10) },
    { memberId: "later", membershipId: "p1", status: "active", endDate: d(90) },
    { memberId: "ended", membershipId: "p1", status: "canceled", endDate: d(-5) },
    { memberId: "other", membershipId: "p2", status: "active", endDate: null },
  ];
  check("active includes trialing, not past due or canceled",
    same(membershipPickMemberIds(subs, ["p1"], ["active"], now).sort(), ["act", "ending", "later", "trial"]));
  check("past due only", same(membershipPickMemberIds(subs, ["p1"], ["past_due"], now), ["due"]));
  check("ending soon = live and ends within 30 days", same(membershipPickMemberIds(subs, ["p1"], ["ending_soon"], now), ["ending"]));
  check("a canceled subscription is never reached", !membershipPickMemberIds(subs, ["p1"], ["active", "past_due", "ending_soon"], now).includes("ended"));
  check("several plans at once", membershipPickMemberIds(subs, ["p1", "p2"], ["active"], now).includes("other"));
  check("other plans stay out", !membershipPickMemberIds(subs, ["p1"], ["active"], now).includes("other"));
}

// ── Permission limits (coaches) ─────────────────────────────────────────
console.log("permissions");
{
  check("a restricted coach cannot pick Everyone", !pickAllowedForRestrictedSender({ kind: "everyone", group: "members" }).ok);
  check("a restricted coach may pick an event", pickAllowedForRestrictedSender({ kind: "event", eventId: "e", status: "all" }).ok);

  const unrestricted = restrictToCoachAudience(["a", "b"], [], null, false);
  check("unrestricted sender keeps everyone", unrestricted.dropped === 0 && unrestricted.memberIds.length === 2);

  const allowed = new Set(["a"]);
  const guests: ExtraContact[] = [
    { email: "g@x.com", name: "Guest", memberId: null, userId: null, kind: "guest" },
    { email: "a@x.com", name: "A", memberId: "a", userId: null, kind: "registrant" },
    { email: "z@x.com", name: "Z", memberId: "z", userId: null, kind: "registrant" },
  ];
  const notCoaching = restrictToCoachAudience(["a", "b"], guests, allowed, false);
  check("coach keeps only their own athletes", same(notCoaching.memberIds, ["a"]));
  check("coach not on the event loses its guests", !notCoaching.extras.some((c) => c.kind === "guest"));
  check("dropped count covers members and extras", notCoaching.dropped === 3, String(notCoaching.dropped));
  const coaching = restrictToCoachAudience([], guests, allowed, true);
  check("coach on the event keeps its guests", coaching.extras.some((c) => c.kind === "guest"));
  check("coach on the event still loses other coaches' athletes", !coaching.extras.some((c) => c.memberId === "z"));

  // Route gates (source): every recipient route checks messages:send + bulk,
  // save-as-audience also needs edit + marketing, and resolvePick applies the
  // coach limit for every caller including the send-time dispatch.
  const guard = src("lib/emailPageGuard.ts");
  check("page guard checks messages:send", /requirePermission\w*\(\s*session,\s*"messages",\s*"send"\)/.test(guard));
  check("page guard checks the bulk sub-scope", /requireMessagesSubScope\w*\([^)]*"bulk"\)/.test(guard));
  for (const r of [
    "app/api/emails/recipients/route.ts",
    "app/api/emails/recipients/options/route.ts",
    "app/api/emails/send-draft/route.ts",
    "app/api/emails/scheduled/route.ts",
    "app/api/emails/scheduled/[id]/route.ts",
  ]) {
    check(`${r} uses the page guard`, src(r).includes("emailPageSession("));
  }
  const save = src("app/api/emails/recipients/save-audience/route.ts");
  check("save as audience needs messages:edit", /"messages",\s*"edit"/.test(save));
  check("save as audience needs the marketing sub-scope", save.includes('"marketing"'));
  const server = src("lib/emailRecipientPickServer.ts");
  check("resolvePick applies the coach gate", server.includes("pickAllowedForRestrictedSender(") && server.includes("restrictToCoachAudience("));
  check("member rows honour marketing opt-outs", /respectMarketingOptOut:\s*true/.test(server));
  check("membership pick reads subscriptions, not Member.membershipId", server.includes("memberSubscription.findMany") && !/member\.findMany\([^)]*membershipId/.test(server));
  check("a missing sender at send time fails closed", /if \(!userId\)[\s\S]{0,200}permissions: \{\}/.test(server));
  const dispatch = src("lib/announcementDispatch.ts");
  check("send-time dispatch re-resolves the pick", dispatch.includes("resolvePick(") && dispatch.includes("readStoredPick("));
  check("send-time dispatch uses the recorded sender's current permissions", dispatch.includes("loadSenderContext("));
}

// ── Shortcuts → prefilled pick ─────────────────────────────────────────
console.log("shortcuts");
{
  const ev = newEmailHref({ kind: "event", eventId: "e 1" });
  check("event shortcut URL", ev === "/dashboard/communication/email/new?event=e%201");
  check("event shortcut opens Everyone registered", same(pickFromSearchParams(params(ev)), { kind: "event", eventId: "e 1", status: "all" }));
  const evPaid = newEmailHref({ kind: "event", eventId: "e1", status: "paid" });
  check("event shortcut carries the paid choice", same(pickFromSearchParams(params(evPaid)), { kind: "event", eventId: "e1", status: "paid" }));

  const cls = newEmailHref({ kind: "class", classId: "c1" });
  check("class shortcut opens the class regulars", same(pickFromSearchParams(params(cls)), { kind: "class", classId: "c1", basis: "regulars", days: 30 }));

  const plan = newEmailHref({ kind: "membership", membershipId: "p1" });
  check("plan shortcut opens active members on that plan", same(pickFromSearchParams(params(plan)), { kind: "membership", membershipIds: ["p1"], standings: ["active"] }));

  const aud = newEmailHref({ kind: "audience", audienceId: "a1" });
  check("audience shortcut opens that audience", same(pickFromSearchParams(params(aud)), { kind: "audience", audienceId: "a1" }));

  const sel = newEmailHref({ kind: "selection", key: "k1" });
  const store: Record<string, string[]> = { k1: ["m2", "m1"] };
  check("members selection opens those people", same(pickFromSearchParams(params(sel), (k) => store[k] ?? null), { kind: "people", memberIds: ["m1", "m2"] }));
  check("a lost selection opens an empty picker, not an empty list", pickFromSearchParams(params(newEmailHref({ kind: "selection", key: "gone" })), (k) => store[k] ?? null) === null);
  check("no params → no pick", pickFromSearchParams(new URLSearchParams("")) === null);

  // The screens actually use them.
  check("event attendees sheet links to New email", src("components/events/attendees/EmailRegistrantsSheet.tsx").includes('newEmailHref({ kind: "event"'));
  check("class list links to New email", src("app/dashboard/classes/page.tsx").includes('newEmailHref({ kind: "class"'));
  check("attendance roster links to New email", src("app/dashboard/attendance/page.tsx").includes('newEmailHref({ kind: "class"'));
  check("membership plan card links to New email", src("app/dashboard/memberships/page.tsx").includes('newEmailHref({ kind: "membership"'));
  const roster = src("components/members/MembersRoster.tsx");
  check("members selection hands off to New email", roster.includes('newEmailHref({ kind: "selection"') && roster.includes("SELECTION_STORAGE_PREFIX"));
  check("members list no longer mounts the old bulk-email modal", !/<BulkEmailModal\b/.test(roster));
  check("saved pick audiences send from New email", src("app/dashboard/communication/audiences/page.tsx").includes('newEmailHref({ kind: "audience"'));
}

// ── Re-entering the page ───────────────────────────────────────────────
console.log("page entry");
{
  const start = { at: "", gen: 0 };
  const saved = newEmailEntry(start, "draft=d1", "d1", "d1");
  check("its own first autosave (?draft=) keeps the page open", saved.gen === 0 && saved.at === "draft=d1");
  const menu = newEmailEntry(saved, "", null, "d1");
  check("New email from the menu while a draft is open opens fresh", menu.gen === 1);
  const other = newEmailEntry(menu, "draft=d9", "d9", "d1");
  check("opening a different draft opens fresh", other.gen === 2);
  const shortcut = newEmailEntry(start, "class=c1", null, null);
  check("arriving by a shortcut opens fresh", shortcut.gen === 1);
  check("same URL keeps the page", newEmailEntry(saved, "draft=d1", "d1", "d1") === saved);
  check("Write another is an in-app link", !/<a href="\/dashboard\/communication\/email\/new"/.test(src("app/dashboard/communication/email/new/page.tsx")));
}

// ── Menu ───────────────────────────────────────────────────────────────
console.log("menu");
{
  const comm = NAV.find((n) => n.id === "communication");
  const kids = comm && "children" in comm && comm.children ? comm.children : [];
  check("New email is first in Communication", kids[0]?.href === "/dashboard/communication/email/new");
  check("menu order", same(kids.map((k) => k.label), ["New email", "Messaging", "Announcements", "Sent", "Drafts", "Templates", "Audiences", "Unsubscribes"]), kids.map((k) => k.label).join(","));
  check("Campaigns is hidden", !kids.some((k) => k.href.includes("/campaigns")));
  check("old Campaigns page still opens", existsSync(join(ROOT, "app/dashboard/communication/campaigns/page.tsx")));
  check("per-email Campaigns result page still opens", existsSync(join(ROOT, "app/dashboard/communication/campaigns/[id]/page.tsx")));
  check("New email page exists", existsSync(join(ROOT, "app/dashboard/communication/email/new/page.tsx")));
  for (const p of ["audiences", "templates", "unsubscribes"]) {
    check(`${p}: back link no longer points at hidden Campaigns`, !src(`app/dashboard/communication/${p}/page.tsx`).includes('href="/dashboard/communication/campaigns"'));
  }
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  ✗ ${f}`);
  process.exit(1);
}
