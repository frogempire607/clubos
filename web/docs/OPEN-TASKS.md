# AthletixOS — open tasks (one list)

Verified against `main` and production on **2026-12-13**. Order = do top to bottom.
`BACKLOG.md` keeps history; this file is what's actually left.
**Rule:** every session ends by ticking or adding lines here.

## 1. Julian in the app

- [ ] **November renewals** — the prior list (Weston, 14 Nov 13–29 memberships, Thaeden on Nov 27) is a month stale.
      Re-pull the "ends in next 30 days" view and work through it; the auto-renew-mismatches doc
      (`docs/AUTO-RENEW-MISMATCHES-2026-11-25.md`) is a starting point.
- [ ] **21 people trained 3+ times in the last 30 days with no membership** (from the Nov list). Re-pull; convert,
      charge drop-in, or archive. Biggest standing leak.
- [ ] Cash due: Hudson Reichard $175 (overdue since Oct 23), Aylen Grubusic $80 (Nov 12), Drew Telesky $110 (Nov 20) —
      re-check in app.
- [ ] 15-minute roster clean-ups still pending from the Nov list: John Doe test memberships, Dakota Mastrantonio,
      Wenhuan Wang's duplicate Tadpoles, Blake Decker (sync from Stripe), Paul Ortega + Barrett David → free-on-purpose,
      Jacob Vann guardian email, Zachary Lawell login split, 9 "Needs review" + 193 "Invited" migration rows.
- [ ] Jason Reynolds' team — add each athlete's real parent as guardian (Paid by stays Jason); create the "Team" group
      rate if you want the 10%.

## 2. Financials — start Jan 1, 2027

**Prep now (before Jan 1):**
- [ ] Amex Jul–Dec 2026 statements (PDF + CSV), one per month.
- [ ] Every payment to John, Jul–Dec 2026 (date / amount / loan repayment vs. pay).
- [ ] Every owner draw, Jul–Dec 2026 (date / amount).

**From Jan 1 (you + Claude):**
- [ ] Categorize uncategorized bank payments (185 as of Nov 10).
- [ ] Connect or import Amex; lump payments → Transfer.
- [ ] Receipts: none uploaded yet.

## 3. Decisions (only Julian)

- [ ] D-U-N-S for MC Technologies Group LLC → Apple Developer (team J5TSB958YP) + Google Play ($25).
- [ ] Later, for the branded Frog Empire app: Frog Empire's own D-U-N-S + Apple/Google accounts.
- [ ] COPPA switch (`FEATURE_PARENTAL_CONSENT`): 44 consents on file; check the minors who log in themselves first.
- [ ] Approve or reject the auto-renew redesign (3 modes instead of on/off — fixes "auto-renew on but ends").
- [ ] Coach-removed notices: in-app only today — say if they should also email (follow the coverage email setting?).
- [ ] Optional: setting to let group rate + sibling discount stack.
- [ ] Group rate "Team" for Jason Reynolds — build it or skip it.

## 4. After app approval (Julian)

Push + sign-in + push-notifications readiness — all built, waiting on keys and phone checks.
- [ ] Create Google / Apple / APNs / Firebase items; set the Netlify variables.
- [ ] `npm run cap:dev:prod` → Xcode: App target → Signing & Capabilities → + **Push Notifications**;
      put `google-services.json` in `web/android/app/`; rebuild both apps.
- [ ] Try on a real iPhone and Android: Google, Apple, link-with-password, Connect from My account, a push of each
      kind, a tap opening the right screen.
- [ ] Apply the store packet changes in `docs/STORE-SUBMISSION-PACKET.md` §11.
- [ ] Phone checks for packet §3, §7, §8: demo club + 3 demo logins, TestFlight / Play internal builds.

## 5. Claude code work still open

- [ ] **Cancelled class days in the ICS / `/cal` feed** — still left out; need a proper "cancelled" entry.
- [ ] **Member consent route** (`app/api/member/consent/route.ts`) — loose guardian check left intentionally
      (tightening it could block a parent whose link is still waiting). Revisit with the COPPA switch.
- [ ] Any new work Julian files from the Nov renewals / roster clean-ups above.

## 6. Housekeeping (Julian, one-off)

- [ ] Run the clean-up commands in `docs/BRANCH-CLEANUP-2026-11.md` (95 merged local, 77 merged remote, 7 unmerged to
      review — `claude/nifty-pasteur-1ecb47` CSP/security first). Nothing deleted yet.
- [ ] Move the stray `web/backfill-platform-fee-…json` out of the repo.

---

## What shipped since the last verification (2026-11-17)

All merged to `main`, deployed, and visible in production.

- **Refunds** — event Refund action; refused refund never removes anyone; refund policy set on the event and shown
  before anyone pays; a family's cancel stops a card charge that hasn't run yet (`25dc9e4`, `1b9ae68`, `ee6eb9a`).
- **Renewal display** — says what will happen, not what the flag says (`2f775b0`).
- **Crash audit + first-party client error reporting** — a crashed screen is recorded; sheets stay open until closed;
  three crashing screens fixed; local server default-deny (`42b808f`, `28dc552`). Full write-up:
  `docs/CRASH-AUDIT-2026-11-18.md`.
- **Dependency security** — 116 advisories → 46, critical 9 → 1, high 24 → 4; nodemailer 7 → 10 (`ef74f73`, `3253fb1`).
  Full write-up: `docs/DEPENDENCY-AUDIT-2026-11-18.md`.
- **Store & products permission** — its own key, one guard for every product route (`2b20da0`). And **Memberships**
  permission — its own key, one guard for every plan route (`829b78e`).
- **Email canvas editor** — one continuous canvas in place of block cards; browser fixes (`b3942bd`, `352f65b`).
- **New email flow** — pick recipients, write, preview, send or schedule (`f4c932c`).
- **Large sends queue fast** — a dead request never says "Send failed"; the queue worker finishes an email stuck in
  "sending" (`d968091`, `0faef68`).
- **Platform fee split** — every Stripe transaction records the AthletixOS platform fee; split-report tolerates rows
  with no txDate (`faa5fb6`, `d10dd2d`).
- **Member event details screen** — registration only after a confirm step (`caf25e2`).
- **Sign in with Google and Apple** on web and in the app (`16f8609`) — dark until keys are set.
- **Push notifications** for approvals, messages, cash/check memberships ending (`bb22d06`) — dark until keys are set.
- **Member errors in plain words**; remove a paid registrant with refund or keep (`32fecb6`).
- **RLS enabled on remaining 21 tables** (`521b949`).
- **Privacy policy draft** updated for crash diagnostics, mobile app, camera, push (`5777392`).
- **Audiences** refuses to save a status rule with no status picked (`e59d8c5`).
