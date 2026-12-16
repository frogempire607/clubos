# Members page redesign — plan for approval

_Written 2026-12-13. Audit of `/dashboard/members` list + the member profile at `/dashboard/members/[id]`._

**Status:** approved 2026-12-15, mid-build. Decisions below are now the decisions,
not open questions. Part A — computed statuses + the simpler list — shipped
in commit `454ca03`. Profile slices come next, behind a feature flag.

## 0. Decisions (2026-12-15, Julian)

The four open questions in §9 are now answered. Every one is reflected in the
build plan in §7 — read §7 for what actually gets built.

1. **Slice 0 — mockups first, and they show the Part A world.**  The static
   HTML mockups still come before any component change; they render against the
   computed statuses (Active / Trial / Prospect / Lead / Former + Past due +
   Comp flags), the simplified three tabs (Athletes / Parents / Everyone), the
   plan multi-select and the class-attended filter. Everything Part A shipped.
2. **Profile slices go behind a feature flag, on for Frog Empire only.** The
   ID card, the tab consolidation, and the mobile sticky summary all land
   behind the same flag; Frog Empire gets them first and we watch for a week
   before flipping it on for every club. The list surface does NOT re-use the
   flag — Part A is already live to everyone.
3. **"Email family" is on the profile, not on every roster row.**  The ID
   card gets the button; the roster stays row-light. Bulk email at the roster
   level keeps working exactly as today.
4. **Sibling chips switch profiles.**  One tap replaces the currently-viewed
   kid with the sibling. Browser back returns to the previous kid naturally —
   no custom drawer or tab stack to keep in sync with the page's own state.
5. **"Check in to today's class" is a profile button.**  Only shown when the
   athlete has an eligible class today (same day in the CLUB's timezone, class
   in the roster or open to drop-in). Hidden otherwise so it never reads as
   "check in to … what?".
6. **Skip slice 1 (list changes).**  Part A already landed the phone column,
   the three-tab segmented control, the status chips and the plan/class
   filters. The slice-1 steps in the original §7 are now redundant and should
   not be built.

## 1. The problems, ranked

The information is all there; the navigation isn't. A front-desk coach loses time on seven everyday questions.

1. **No sibling glance on the profile.** The Overview tab doesn't show the kid's brothers and sisters. Have to tap into the Family tab to see them. Frog Empire has lots of families — this is the single biggest "wait, why did you check me in without my brother?" moment.
2. **Phone number isn't on the mobile list.** Roster cards show name + role + membership + setup, no phone. Coach has to open the profile to get a guardian's number. At 375 px a card is already dense.
3. **Billing is split across three tabs.** Balance is on Overview, payment method is on Memberships, history is on Payments. "Can we charge this family right now?" takes two taps minimum.
4. **Waiver status is text-only, no deadline.** The Documents tab says "signed on Mar 15" but not "expires Dec 15" or "blocks check-in." So an about-to-expire waiver surprises staff at the door.
5. **Who the paying adult is lives behind a tab.** The profile header is the kid. Guardian with their number and card is one tap deeper. "Who do I call if the card declines?" should be on the header.
6. **11 tabs, no indicator that there are 11.** On mobile the tab strip scrolls horizontally with no "more →" affordance. Easy to assume Migration / Messages / Bookings don't exist.
7. **Approval queue + migration audit are separate.** A coach sets up a billing plan and has to leave the profile to see if it's approved. No "is this family unblocked?" signal.
8. **"Assign membership" is small on Overview.** For a prospect, the fastest conversion is right here, and it's buried in a dense card.
9. **Account setup meter shows step/N but not what's blocked.** Red dot means "someone has to do something", but who, and what, is in the Migration Activity tab.
10. **Email this family is a roster-level action.** From the profile, there is no "email this family" button. Have to back out, select, bulk-action.

## 2. What's missing (5)

- Sibling summary row on Overview.
- Waiver expiry on Overview (⚠ if < 14 days, red if expired).
- One-tap "call guardian" with the number visible.
- "Check in to today's class" from the profile.
- A single-line "family readiness" strip: payment method on file · waivers up-to-date · email verified.

## 3. Taps today

| Action | Desktop | Mobile | Where it fails |
|---|---|---|---|
| Who is this kid? | 1 | 1 | Fine. |
| Are they paid / overdue? | 2 | 3 | Small Money card on Overview; worse on mobile (scroll past 2×2 phone grid). |
| Who is the parent? | 2 | 3 | Hidden behind Family tab. No "call now". |
| Check in to class | 3 | 4 | Behind ⋯ menu, then modal, then search for the class. |
| Assign or renew membership | 2 | 3 | Dense Overview card. |
| Email this family | 3+ | 4+ | Not profile-level at all — go back to roster, select, bulk. |
| See siblings | 2 | 3 | Family tab, then scroll. |

Goal: every row is 1 tap desktop, 1–2 taps mobile.

## 4. Proposed list layout

Nothing here is an invention — all data already comes from `/api/members`.

### Header strip

Three tabs: **All members · Migration · Approvals** (unchanged — but the strip wraps on mobile; no horizontal scroll).

### Filters

- **Search** (name / email / phone) — primary field, always visible, clears to show the full list.
- **Three segmented buttons** instead of six tabs: **Athletes · Parents · Prospects**. "Inactive" and "Account holders" move into a filter chip set below, because they're less frequent and together they take six tabs that scroll.
- **Filter chip bar** below search: `Membership status`, `Account setup`, `Age`, `Tags`. Tap opens a bottom-sheet; the chip shows the picked value.
- **Work-queue strip** stays — it's the fast way to work "renewing soon", "missing contact" etc. Collapses to a kebab on < 375 px.

### Row

Desktop table, six columns:

| Person | Phone | Membership | Balance | Last seen | · |
|---|---|---|---|---|---|
| Avatar + name + roles | Guardian's primary phone, mono | Plan + renewal badge | $ (red if > 0) | Date | ⋯ |

**New: phone column.** A coach's most common action from the roster is "call the parent." Showing the number is one tap faster than clicking into the profile. Still obeys existing permission gate (members:view).

**New: tappable phone.** On mobile, phone is a `tel:` link. One tap to call.

Mobile card:

```
┌──────────────────────────────────────┐
│ ◯ Timmy Smith         ⋯             │
│   Athlete · Jr Frogs                 │
│                                       │
│ 📞 +1 716 555 0199  📧 mom@ex.com  │
│ Current · Renews Dec 23              │
│ Balance $120  ·  Last seen Nov 11    │
│                                       │
│ [Assign]  [Email family]              │
└──────────────────────────────────────┘
```

Row-level NextActionButton stays (green primary action resolves per-row based on state); `[Email family]` is new as a secondary button. The ⋯ menu stays as the catch-all.

Family grouping unchanged: "+3 more in family" expandable, with the paying adult icon on the head row. Rename "+3 more" to "**+3 siblings**" — plain English.

### Bulk toolbar

Unchanged — select checkbox, hover reveals bulk actions (email, message, archive, etc.). Already works; just needs the mobile count to show at 375 px without wrapping.

## 5. Proposed profile layout

The 11 tabs become **5** plus a `More` pill. The Overview is restructured as an **always-visible "ID card"** at the top, with the rest below.

### Top: ID card (always visible)

```
┌────────────────────────────────────────────────────────────┐
│  ◯ Timmy Smith              [⋯ edit · remove · archive]    │
│  Jr Frogs athlete · age 9 · DOB locked                     │
│                                                             │
│  ✅ Paid · Renews Dec 23       💳 Visa ·4242 (Mom's card)  │
│  Family: 👧 Timmy  ·  🧒 Alex  ·  👩 Mom  ·  👨 Dad       │
│  Guardians: 📞 +1 716 555 0199 · 📧 mom@example.com       │
│                                                             │
│  Readiness: Card ✓   Waiver ⚠ expires Dec 20   Email ✓     │
│                                                             │
│  [Email family]  [Check in to today's class]  [Assign]     │
└────────────────────────────────────────────────────────────┘
```

Fits on desktop and 375 px. The three CTAs replace walks through tabs for the top-3 jobs. The readiness strip is the one line of truth every coach asks ("is this family ready?"); each dot opens the relevant tab.

The sibling chips are tappable. One tap switches to sibling's profile with the same ID card shape — the family stays together visually.

### Tabs (five)

1. **Overview** — the recent-activity feed + staff notes + today's attendance / money summary.
2. **Billing** — plan, payment method, next charge, cancel/pause/transfer, offline balance, full history. _(Merges today's "Memberships" + "Payments" tabs.)_
3. **Attendance** — the table + figures.
4. **Family & access** — guardians, links, approvals, invitations, siblings. _(Merges today's "Family & access" + the Approvals-relevant slice of Migration Activity.)_
5. **Documents** — waivers, signatures, expiry.

### "More" pill

A single `More ⌄` at the right of the tab strip holds the long tail: **Personal info**, **Messages**, **Bookings**, **Migration activity**, **Notes**. On tap it opens a small sheet; on desktop it's a dropdown. None of these are used by a front-desk coach ten times a day; they're audit surfaces.

### Mobile

The ID card collapses to a sticky summary at the top (name + readiness strip + one primary CTA). Tabs scroll horizontally but a "More →" chip at the right end makes the overflow discoverable.

## 6. Mockups

Two static HTML mockups at throwaway paths behind `dev-local.sh` (not committed, not merged):

- `dev-only/members-list.html` — desktop + 375 px side-by-side.
- `dev-only/members-profile.html` — ID card + 5 tabs on both widths.

These will be shown in the next session; built from the current component palette so they look like the app, not a Figma frame.

_(The mockups are a slice-1 deliverable — I write them as part of the first PR, not on this plan page.)_

## 7. Build plan (slices)

Each slice is one PR, mergeable on its own. Permission gates and the Don't-break list in §8 are preserved end-to-end. **No migration is required for any slice.**

- **Slice 0 — mockups and sign-off.** Two throwaway HTML pages at `dev-only/`
  (not committed, not merged), rendered against the Part A world: computed
  statuses on every row, the simplified three tabs, the plan multi-select, the
  class-attended filter, the three top cards. Julian walks through them before
  any profile component changes. **Replaces the old slice-0.** When happy,
  slice 2 starts.
- **Slice 1 — DONE.** Covered by Part A (`454ca03`). Phone column, status
  chips, plan + class filters, tab trim, top cards, A–Z jump retirement.
- **Slice 2 — profile ID card. Feature flag on for Frog Empire only.** New
  `MemberIdCard.tsx` rendered above today's tab strip. Reads from
  `/api/members/[id]`. CTAs: **Email family · Check in to today's class ·
  Assign** (Email family lives HERE, not on every roster row). The
  "Check in" button fetches the day's eligible classes on open and is hidden
  entirely when the answer is none. Sibling chips tap-swap profiles via
  `<Link>`; browser back returns naturally. **No tab removal yet.**
  Test: readiness flags pin against the resolvers that compute them; the
  three CTAs preserve server-side permission gates (no client-side-only
  unlock); the flag parses from a club allowlist, not localStorage.
- **Slice 3 — tab consolidation. Same flag.** Merge Memberships + Payments
  → Billing; move Personal info, Messages, Bookings, Migration activity,
  Notes → `More ⌄`. Deep links keep working
  (`/members/[id]?tab=payments` → Billing with the history section open).
- **Slice 4 — mobile sticky summary + overflow chip. Same flag.** Header
  collapses to a sticky summary on scroll; tab strip gets a trailing "More →"
  chip when it overflows. No-text-under-12px guard runs on the output.
- **Slice 5 — flip the flag on for every club.** Release notes, remove the
  flag, retire dead paths.

Each slice gets a test. The ID-card-readiness slice gets the most tests because it's new UI showing status derived from four different sources.

## 8. Don't-break list

Lifted from the audit — these are the invariants a redesign must preserve:

1. **Permission gates.** Every button is server-gated (members / billing / finances / staff). The new ID card's three CTAs must honour them — no client-side-only unlock.
2. **Stripe consequence lines.** Every membership action shows a "Will charge $X on Date" line computed server-side. The Billing tab keeps those lines; the ID card's `Assign` button opens the same panel.
3. **Migration workflow.** The two-headed visibility (audit in profile, bulk actions in the Approvals / Migration pages) stays. The ID card surfaces "unblocked / step 3 of 5" status; it doesn't replace the detailed audit.
4. **Guardian / minor rules.** The sibling chips on the ID card route through `MemberGuardianUser` links — the existing path. No new way to expose account controls or login email to the wrong family member.
5. **Offline payment flow.** PENDING (amount due) vs SUCCEEDED (receipt) stays two separate states; the Billing tab shows both; the ID card readiness strip reads from the resolver that respects the distinction.
6. **Account setup meter.** The meter stays — it's the contract with staff about what "steps" mean. The ID card adds a short-form summary beside it; it doesn't remove the detailed step view.
7. **Family grouping on the roster.** "+3 siblings" is a relabel, not a de-dup. Every sibling row is still reachable from the list.
8. **Custom intake form fields.** Shown on Personal info (in `More`) unchanged. Club-specific data is not lost.

## 9. What I need from Julian — ANSWERED 2026-12-15

All four of these are decided (see §0). Keeping the original wording as an
audit trail of what was open before the owner call.

- ~~"Yes, land slice 0 mockups by <date>" or "no, redo the ID card to look like <reference>."~~
  **Yes.** And slice 0 shows the Part A world (computed statuses, simplified list).
- ~~Is the "**Email family**" button on each row OK, or should it stay roster-bulk-only?~~
  **Profile only.** Rosters stay row-light.
- ~~Do you want sibling chips to _switch profiles_ or _open a new tab / drawer_?~~
  **Switch profiles.** Browser back is the way back.
- ~~Is "**Check in to today's class**" a profile button, or is the current ⋯ menu entry fine?~~
  **Profile button, but only when there IS a class today.**

Slice 1 is retired — Part A shipped it in `454ca03`.
