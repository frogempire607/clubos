#!/usr/bin/env node
// B25 (2026-09-28) — the ONE list of checks that gate `npm run build`.
//
// Why this exists: for weeks the sport-terms guard was believed to gate the
// build and never ran in it; a wrestling-only email template reached every
// club. Only 4 of 45 test scripts were in the build line, and 21 test files
// were run by nothing at all. So:
//   1. Every test file under scripts/ must be listed below — GATED (runs on
//      every build) or MANUAL (with the reason it can't). A new test file that
//      isn't listed fails the build, so nothing can silently drop out again.
//   2. Tests run with DATABASE_URL pointed at a dead address. None of them
//      needs a database; if one ever starts querying, it fails loudly here
//      instead of reading production during a deploy.
//   3. They run in parallel (4 at a time) so the whole set adds seconds, not
//      a minute, to each build.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RENDER = ["--tsconfig", "scripts/tsconfig.render.json"];

// [file, extra tsx args, extra env]
export const GATED = [
  // guards
  ["scripts/sport-terms-guard.ts"],
  // pricing overhaul (2026-10-18): gross-up math + 1.4% platform floor + tier gates
  ["scripts/fee-math-tests.ts"],
  ["scripts/tier-gating-guard.ts"],
  ["scripts/subscription-truth-guard.ts"],
  ["scripts/permission-boundary-guard.ts"],
  // 2026-11-30: staff product routes are gated on Store & products only —
  // one helper (requireStoreAccess), never finances/events again; plus every
  // route × level, the no-data-write fallback for old profiles, and Sal.
  ["scripts/store-permission-guard.ts"],
  ["scripts/store-permission-tests.ts"],
  // Same for membership PLANS: requireMembershipAccess only, never finances/
  // events/members; every plan route x level, the fallback, Sal.
  ["scripts/membership-permission-guard.ts"],
  ["scripts/membership-permission-tests.ts"],
  // 2026-11-15: READ handlers too. Any signed-in parent could call the staff
  // roster export, member list, attendance rosters and exports directly —
  // middleware does not cover /api. Zero open handlers, and it stays zero.
  ["scripts/staff-route-role-guard.ts"],
  // Stored files never run as a page on our origin (SVG), and tax forms,
  // receipts and books attachments never reach a member login.
  ["scripts/file-response-tests.ts"],
  // 2026-11 speed work: fetch-once / time-budget / row-limit helpers, and a
  // source guard that keeps the fixes in place (no Stripe await in a loop on
  // a page read, no whole-roster download for a five-row card, loading and
  // error screens present, staff menu never falls back to the owner menu).
  ["scripts/async-memo-tests.ts"],
  ["scripts/perf-guard.ts"],
  // One payment counts once, one email goes once, one approval grants once,
  // one tap does one thing (2026-11 reliability pass).
  ["scripts/reliability-tests.ts"],
  // The seven "your call" audit items as the owner decided them 2026-11-16:
  // dates mean the club's day (discount expiry, spend limit, membership end,
  // first charge), one payment per visit, webhook retry on connection
  // failures, no charging from the Attendees screen, last event spot once.
  ["scripts/owner-decisions-tests.ts"],
  // App-store policy (Apple 5.1.1(v), Google User Data): every account type
  // can delete itself in the app; what goes, what stays, children, and a
  // membership still being charged are all spelled out before confirming.
  // Audit S2 (2026-11-15): an email address only links an account to a
  // record somebody else created once the person has proved they receive
  // mail there. Signup used to hand over a family on a typed address.
  ["scripts/email-verification-tests.ts"],
  // Event attendee screen (2026-11-17): each registrant's form answers under
  // the question's label, everyone's answers as one table / CSV, and "Email
  // registrants" (guests reached, cancelled skipped, one email per address,
  // unsubscribe rules). Also: the "Registered for event" audience no longer
  // includes cancelled registrations.
  ["scripts/event-attendee-answers-tests.ts"],
  // Class limits (2026-11-17): a class day with a capacity takes that many;
  // a full day reads "Full" to members and cannot be booked; staff are warned
  // and can still add; the last spot is taken once; no capacity = unlimited.
  ["scripts/class-capacity-tests.ts"],
  // Audit D3: event and lesson emails print the club's time with the zone
  // named ("6:00 PM EST"), never the server's UTC hour; class emails print the
  // class's own wall clock. The clock is a required argument.
  ["scripts/email-time-tests.ts"],
  // Member portal: dates and times always read the CLUB's day (2026-12-13,
  // reported after DST ended). A 7:30 PM wall-clock class at 7:31 PM EST
  // must say "Today", never "Yesterday"; events render the club's hour from
  // a traveling viewer. Run from TWO viewer zones, on both sides of DST,
  // and with a club that still has no timezone set (graceful fallback).
  ["scripts/member-time-tests.ts", [], { TZ: "UTC" }],
  ["scripts/member-time-tests.ts", [], { TZ: "America/Los_Angeles" }],
  // Audit U3/U4: every data load has a time limit, a failed load shows a
  // "can't reach the server" bar, and Try again re-runs the screen's loads.
  // Saves are never timed out or replayed.
  ["scripts/connection-guard-tests.ts"],
  // Audit R9: a double tap on cash-at-the-door books one payment, and on
  // "Create payout records" makes one payable per coach.
  ["scripts/double-tap-tests.ts"],
  ["scripts/account-deletion-tests.ts"],
  // The native app shell: a store build ships no debug logging, cleartext,
  // mixed content or open navigation; Android back, scanned codes and the
  // offline schedule copy behave as written.
  ["scripts/native-shell-tests.ts"],
  // Zero browser alert()/confirm()/prompt() in the product (they are what a
  // wrapped website looks like to an app reviewer), and the in-app
  // replacements keep the same meaning.
  ["scripts/no-native-dialogs-guard.ts"],
  // …and the one component all of those dialogs are drawn by, exercised as
  // rendered (jsdom): what is on screen, and that each button answers.
  ["scripts/dialog-host-tests.ts", RENDER],
  // Crash audit 2026-11-18: a sheet closes when the person closes it. The
  // guard reads every screen for the four shapes that closed sheets by
  // themselves (blank-on-reload around a sheet, backdrop click on the
  // container, a private Escape listener, a private scroll lock); the tests
  // exercise the shared pieces as rendered, including the reported case —
  // editing a guardian's name in the member drawer.
  ["scripts/sheet-stability-guard.ts"],
  ["scripts/sheet-stability-tests.ts", RENDER],
  // …and the one production 500 the audit found in Netlify's logs: the
  // audience preview with a status rule not yet filled in.
  ["scripts/audience-status-filter-tests.ts"],
  // Decision 2026-11-18: an audience with a status rule and no status picked
  // cannot be SAVED (it would mean "everyone"). Already-saved ones keep working.
  ["scripts/audience-save-rule-tests.ts"],
  // nodemailer 7 → 10 (dependency audit 2026-11-18): a real send through the
  // real library to an SMTP server on 127.0.0.1, read back off the wire. Also
  // pins what it found — a recipient string carrying a second address was
  // delivered to the second address; one plain address or nothing now.
  ["scripts/smtp-send-tests.ts"],
  // …and the hole the audit's own crawl fell into: scripts/dev-local.sh is a
  // default-deny environment now, and this asks it what a local server would
  // see for every variable the app reads. Nothing real, by name.
  ["scripts/dev-local-env-tests.ts"],
  // The staff profile and "My profile" crashed on every open: a hook written
  // under the loading returns. Every component and custom hook is parsed for
  // a hook call below an early return.
  ["scripts/hooks-order-guard.ts"],
  // The pages the crawl found crashing, pinned as rendered / as source.
  ["scripts/crash-audit-tests.ts"],
  // First-party client error reporting: a crashed screen is recorded (which
  // screen, the error, who by id and role) and nothing about a person is —
  // addresses lose ids and tokens, text loses emails, the server re-scrubs
  // everything and takes identity only from the session.
  ["scripts/client-errors-tests.ts"],
  ["scripts/members-grep-guards.ts"],
  ["scripts/reports-mobile-guard.ts", [], { TZ: "America/New_York" }],
  ["scripts/ui-polish-guard.ts"],
  ["scripts/tx-swallow-guard.ts"],
  // members & families
  ["scripts/family-accounts-tests.ts"],
  ["scripts/family-fixtures-tests.ts"],
  ["scripts/family-scope-tests.ts"],
  ["scripts/member-tracks-tests.ts"],
  // 2026-12-15 — owner-approved computed status (Active/Trial/Prospect/Lead/Former
  // + Past due + Comp flags). lib/computedMemberStatus.ts is the source.
  ["scripts/computed-member-status-tests.ts"],
  // 2026-12-15 — the roster-side surface around the computed status: URL
  // round-trip, derived filter, chip counts. The pure-fn tests above pin the
  // rules themselves.
  ["scripts/members-part-a-tests.ts"],
  // 2026-12-15 — event confirmation dispatch dedupe + sibling combine
  // (Part C of the Dec 15 batch). See lib/eventGuardianDispatch.
  ["scripts/event-guardian-dispatch-tests.ts"],
  // 2026-12-16 — the computed status reaches audiences, reports and the
  // dashboard summary. These tests pin that every caller tallies the same.
  ["scripts/status-swap-tests.ts"],
  // 2026-12-16 — staff add-to-event spot picker + questions + Skip for now.
  ["scripts/staff-add-entries-tests.ts"],
  // 2026-12-16 — slices 2/3/4 of the profile redesign behind the Frog
  // Empire flag. See lib/memberIdCard + lib/memberProfileRedesignFlag.
  ["scripts/member-profile-redesign-tests.ts", RENDER],
  ["scripts/member-ui-tests.ts", RENDER],
  ["scripts/member-duplicates-tests.ts"],
  ["scripts/member-deletion-tests.ts"],
  ["scripts/members-list-b6-tests.ts"],
  ["scripts/member-profile-b6-tests.ts"],
  ["scripts/migration-b6-tests.ts"],
  ["scripts/renewal-surfacing-tests.ts"],
  ["scripts/signup-intent-tests.ts"],
  ["scripts/parental-gate-tests.ts"],
  ["scripts/import-integrity-tests.ts"],
  // memberships & billing
  ["scripts/membership-options-tests.ts"],
  ["scripts/option-facts-tests.ts"],
  ["scripts/entitlements-tests.ts"],
  ["scripts/accepted-plans-tests.ts"],
  ["scripts/membership-panel-tests.ts"],
  ["scripts/membership-money-tests.ts"],
  ["scripts/membership-sibling-tests.ts"],
  ["scripts/membership-group-rate-tests.ts"],
  ["scripts/assign-discount-tests.ts"],
  ["scripts/charge-date-tests.ts"],
  ["scripts/membership-audit-tests.ts"],
  ["scripts/billing-admin-tests.ts"],
  ["scripts/billing-anchor-tests.ts"],
  ["scripts/bulk-price-change-tests.ts"],
  ["scripts/stripe-plan-change-tests.ts"],
  ["scripts/stripe-truth-tests.ts"],
  ["scripts/billing-data-tests.ts"],
  ["scripts/non-renewal-tests.ts"],
  // What a membership will actually do, whatever its stored flag says
  // (2026-11-25): every display case, on every screen.
  ["scripts/renewal-truth-tests.ts"],
  ["scripts/billing-retire-tests.ts"],
  ["scripts/invoice-period-tests.ts"],
  ["scripts/bank-reconciliation-tests.ts"],
  // accounting Phase 1 (2026-10-20): double-entry rules, chart template,
  // category mapping, tier gate, and the source guarantees (one write path,
  // every query club-scoped, RLS in the migration).
  ["scripts/ledger-tests.ts"],
  // accounting Phase 2 (2026-10-21): what each kind of money posts, the
  // double-count guard, reconciliation arithmetic, and the source guarantees
  // (one write path, immutable keys, FK-aware RLS, every route gated).
  ["scripts/gl-posting-tests.ts"],
  // accounting Phase 3 (2026-10-22): the statements. A trial balance whose
  // debits equal its credits, a balance sheet that balances as of EVERY date
  // in the fixture, and a cash flow statement that ties to the actual movement
  // in the cash accounts for every month — all to the cent, because integer
  // cents make an exact check possible and a tolerance check would hide the
  // drift these tests exist to catch.
  ["scripts/gl-reports-tests.ts"],
  // Phase 12.1 Part 1 (2026-10-27): server-renders every Books → Reports view.
  // Four of the five crashed in production because the statement on screen and
  // the payload in state were separate pieces of state, so a view could be
  // handed another report's data for one render. RENDER tests, so it needs the
  // react-jsx tsconfig override.
  ["scripts/gl-reports-ui-tests.ts", RENDER],
  // accounting Phase 3 (2026-10-22): depreciation schedules that total exactly
  // cost less salvage over 600+ parameter combinations, a disposal that
  // balances at every combination of proceeds and accumulated depreciation,
  // and a reopen that restores the PREVIOUS lock date rather than unlocking
  // the year.
  ["scripts/gl-close-tests.ts"],
  // accounting Phase 3 (2026-10-22): the 1099 threshold report. §1 is a
  // STANDING GUARD that no tax-identification field exists anywhere in the
  // schema without field-level encryption to protect it — the repo has no
  // encryption, so no TIN was stored, and this fails the build if one
  // appears without it.
  ["scripts/form1099-tests.ts"],
  // Phase 12.1 Part 2 (2026-10-27): AES-256-GCM field encryption and the
  // W-9. §1 proves there is NO plaintext path; §6 is the build guard that a
  // tax-id field may only exist while the encryption protecting it exists,
  // is the only way it is written, and is read in exactly one audited place.
  ["scripts/field-crypto-tests.ts"],
  // Phase 12.1 Part 4 (2026-10-27): staff documents and e-signatures. §6 is
  // the SEPARATION GUARD — Document.audience defaults to MEMBER, so a missed
  // filter on a member-facing read is invisible until a club creates its
  // first staff document. It enumerates every one of those reads.
  ["scripts/staff-documents-tests.ts"],
  // accounting Phase 3 (2026-10-22): the QuickBooks opening balance and the
  // read-only history archive. §6 greps the reports and posting modules to
  // prove the archive never feeds a report, a balance or a posting — the
  // whole promise it makes, and a property of the source tree rather than
  // of any one function.
  ["scripts/gl-opening-tests.ts"],
  // attendance, classes, front desk
  ["scripts/attendance-billing-tests.ts", RENDER],
  ["scripts/class-session-reconcile-tests.ts"],
  ["scripts/class-time-tests.ts"],
  ["scripts/client-bundle-guard.ts"],
  ["scripts/class-staff-tests.ts"],
  ["scripts/class-staff-ui-tests.ts"],
  ["scripts/class-staff-server-tests.ts"],
  ["scripts/class-topup-tests.ts"],
  ["scripts/class-staffing-api-tests.ts"],
  ["scripts/door-access-tests.ts"],
  ["scripts/app-links-tests.ts"],
  // events
  ["scripts/event-attendees-tests.ts"],
  ["scripts/event-attendees-actions-tests.ts"],
  ["scripts/member-errors-and-remove-paid-tests.ts"],
  // Event refunds (2026-11-25): how much, once only, plain words when Stripe
  // says no, and "Remove and refund" that leaves people registered when it does.
  ["scripts/event-refund-tests.ts"],
  // Event refund policy (2026-11-25): each policy's words and date, the
  // required checkbox, the staff warning, deadlines on the club's clock, and
  // a family's own cancel.
  ["scripts/event-refund-policy-tests.ts", [], { TZ: "UTC" }],
  ["scripts/event-refund-policy-tests.ts", [], { TZ: "America/Los_Angeles" }],
  ["scripts/event-details-tests.ts"],
  ["scripts/push-tests.ts"],
  ["scripts/social-auth-tests.ts"],
  ["scripts/event-attendees-extras-tests.ts"],
  ["scripts/event-pricing-model-tests.ts"],
  ["scripts/event-roster-tests.ts"],
  ["scripts/event-auto-discount-tests.ts"],
  ["scripts/event-confirmation-state-tests.ts"],
  ["scripts/event-payment-tests.ts"],
  ["scripts/registration-money-tests.ts"],
  ["scripts/registration-match-tests.ts"],
  ["scripts/event-repricing-tests.ts"],
  ["scripts/event-comp-tests.ts"],
  ["scripts/event-links-tests.ts"],
  ["scripts/event-share-link-tests.ts"],
  // products
  ["scripts/product-settings-tests.ts"],
  ["scripts/product-booking-tests.ts"],
  ["scripts/product-bulk-pricing-tests.ts"],
  // staff & pay
  ["scripts/staff-compensation-draft-tests.ts"],
  ["scripts/staff-profile-tests.ts"],
  ["scripts/staff-access-ui-tests.ts"],
  ["scripts/staff-schedule-fit-tests.ts"],
  ["scripts/staff-assignments-tests.ts"],
  ["scripts/pay-schedule-tests.ts"],
  ["scripts/pay-ledger-tests.ts"],
  // Run TWICE, in two zones. payrollRange() used to mix a UTC-parsed date with
  // local-time setters, which lost the payroll range's final day in any
  // negative-offset zone (B37). It now composes the range in UTC explicitly, so
  // the suite is zone-independent — and these two runs are what keeps it that
  // way. A regression fails the build instead of waiting to be noticed on
  // somebody's laptop. Netlify itself runs UTC.
  ["scripts/pay-ledger-server-tests.ts", [], { TZ: "UTC" }],
  ["scripts/pay-ledger-server-tests.ts", [], { TZ: "America/New_York" }],
  ["scripts/schedule-feeds-pay-tests.ts"],
  ["scripts/email-queue-tests.ts"],
  ["scripts/charge-timing-tests.ts"],
  ["scripts/retry-payment-tests.ts"],
  ["scripts/team-payer-tests.ts"],
  ["scripts/route-exports-tests.ts"],
  ["scripts/event-remove-scheduled-tests.ts"],
  ["scripts/finance-entities-tests.ts"],
  ["scripts/permission-behaviour-tests.ts"],
  ["scripts/staff-authz-tests.ts"],
  // 2026-11 follow-ups (docs/OPEN-TASKS.md §5) — one file per fix.
  // billing
  ["scripts/paid-another-way-past-due-tests.ts"],
  ["scripts/offline-supersede-tests.ts"],
  ["scripts/stale-checkouts-tests.ts"],
  ["scripts/payment-method-label-tests.ts"],
  ["scripts/term-cap-tests.ts"],
  ["scripts/guardian-check-tests.ts"],
  ["scripts/paid-with-tests.ts"],
  // events
  ["scripts/event-duplicate-child-tests.ts"],
  ["scripts/event-private-link-badge-tests.ts"],
  ["scripts/event-unavailable-tests.ts"],
  // schedule
  ["scripts/schedule-cancelled-day-tests.ts"],
  ["scripts/late-callout-format-tests.ts"],
  ["scripts/coach-removed-notice-tests.ts"],
  ["scripts/staff-review-role-tests.ts"],
  // communication, reports, nav, platform
  // Email canvas editor (2026-12-03): every stored body converts to the
  // editor and back unchanged, the renderer's bytes for every existing
  // template are identical before and after, markdown shortcuts, moving a
  // block (and undoing it), pasting an image, an unknown block surviving,
  // and the composer around it (image-setting notice by role, link box,
  // insert menu, real-renderer preview).
  ["scripts/email-doc-tests.ts"],
  ["scripts/email-editor-tests.ts"],
  ["scripts/email-composer-tests.ts", RENDER],
  ["scripts/email-drafts-tests.ts"],
  ["scripts/email-recipients-tests.ts"],
  ["scripts/email-recipient-pick-tests.ts"],
  ["scripts/email-send-progress-tests.ts"],
  ["scripts/email-results-tests.ts"],
  ["scripts/send-path-tests.ts"],
  ["scripts/personalization-catalog-tests.ts"],
  ["scripts/reports-tests.ts"],
  ["scripts/dashboard-nav-tests.ts"],
  ["scripts/production-hardening-tests.ts"],
  ["scripts/zod-errors-tests.ts"],
];

// Test files that deliberately do NOT run in the build, and why.
export const MANUAL = {
  "scripts/audience-filters-tests.ts": "needs the local throwaway Postgres on port 55432",
  "scripts/family-shapes-repair-tests.ts": "needs the local throwaway Postgres on port 55432",
  "scripts/signature-attribution-tests.ts": "needs the local throwaway Postgres on port 55432",
};

const isTestFile = (f) => /-(tests|guard|guards)\.ts$/.test(f);

function registryProblems() {
  const listed = new Set([...GATED.map((g) => g[0]), ...Object.keys(MANUAL)]);
  const onDisk = readdirSync(join(ROOT, "scripts")).filter(isTestFile).map((f) => `scripts/${f}`);
  const unlisted = onDisk.filter((f) => !listed.has(f));
  const missing = [...listed].filter((f) => !onDisk.includes(f));
  return { unlisted, missing };
}

function run([file, args = [], env = {}]) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tsx = process.env.TSX_BIN || join(ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
    const child = spawn(tsx, [...args, file], {
      cwd: ROOT,
      env: {
        ...process.env,
        // No test needs a database. A dead address makes any accidental
        // query fail here instead of reaching production during a deploy.
        DATABASE_URL: "postgresql://build-tests-no-db@127.0.0.1:1/none",
        DIRECT_URL: "postgresql://build-tests-no-db@127.0.0.1:1/none",
        // The SECOND database address (lib/tenantPrisma.ts). Left unset, the
        // database client fills it in from a developer's .env — production.
        APP_DATABASE_URL: "postgresql://build-tests-no-db@127.0.0.1:1/none",
        ...env,
      },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ file, code, ms: Date.now() - started, out }));
  });
}

async function main() {
  const { unlisted, missing } = registryProblems();
  if (unlisted.length || missing.length) {
    if (unlisted.length) console.log(`✗ test files not in scripts/run-build-tests.mjs (add to GATED or MANUAL):\n  ${unlisted.join("\n  ")}`);
    if (missing.length) console.log(`✗ listed but not on disk:\n  ${missing.join("\n  ")}`);
    process.exit(1);
  }
  const only = process.argv.slice(2);
  const queue = only.length ? GATED.filter((g) => only.some((o) => g[0].includes(o))) : [...GATED];
  const results = [];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) results.push(await run(queue.shift()));
  });
  const t0 = Date.now();
  await Promise.all(workers);
  const failed = results.filter((r) => r.code !== 0);
  for (const r of results.sort((a, b) => a.file.localeCompare(b.file))) {
    console.log(`${r.code === 0 ? "  ✓" : "  ✗"} ${r.file.replace("scripts/", "")} (${r.ms}ms)`);
  }
  for (const r of failed) {
    console.log(`\n──── ${r.file} (exit ${r.code}) ────\n${r.out.split("\n").slice(-40).join("\n")}`);
  }
  console.log(
    `\n${failed.length ? "✗" : "✓"} ${results.length - failed.length}/${results.length} build checks passed in ${((Date.now() - t0) / 1000).toFixed(1)}s` +
      ` · ${Object.keys(MANUAL).length} manual-only (need a local test database)`,
  );
  process.exit(failed.length ? 1 : 0);
}
main();
