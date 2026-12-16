// Phase 4.5.2 — the members list.
//
// Reads GET /api/members?paginated=1 — server-side paging, search, filters and
// segment counts. Nothing here derives status: every track and every action
// arrives already resolved from lib/memberTracks.ts via the serializer, which
// is the whole point of 4.5.1.
//
// Filters, sort, segment and page live in the URL so a view is shareable, per
// the handoff's interaction rules.

"use client";

import { backdropDismiss, useEscapeToClose } from "@/lib/overlay";
import { alertDialog, confirmDialog, promptDialog } from "@/lib/dialogs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { SELECTION_STORAGE_PREFIX, newEmailHref } from "@/lib/emailRecipientPick";
import Link from "next/link";
import {
  AlertTriangle,
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  MoreHorizontal,
  Search,
  SearchX,
  SlidersHorizontal,
  Upload,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { SkeletonList } from "@/components/LoadingSkeleton";
import {
  AccountSetupCell,
  MemberAvatar,
  MembershipPill,
  NextActionButton,
  RoleChips,
} from "@/components/members/MemberTracks";
import { MemberActionsMenu } from "@/components/members/MemberActionsMenu";
import { PasswordResetDialog, type ResetState } from "@/components/members/PasswordResetDialog";
import { ArchiveMemberDialog } from "@/components/members/ArchiveMemberDialog";
import {
  BulkMessageModal,
  ImportCSVModal,
  MemberModal,
  PurchaseMembershipModal,
  type CustomField,
  type Member as FullMember,
} from "@/components/members/MemberModals";
import { DEFAULT_MEMBER_FORM_CONFIG, type MemberFormConfig } from "@/lib/memberForm";
import type { NextAction } from "@/lib/memberTracks";
import { SendResultPanel } from "@/components/members/SendResultPanel";
import { accumulateSendResult, emptySendResult, type SendResult } from "@/lib/migrationQueueModel";
import {
  AGE_BRACKETS,
  AZ_LETTERS,
  ageLabel,
  armedBulkAction,
  groupFamilies,
  type RosterBulkKind,
} from "@/lib/membersListB6";

// ─────────────────────────────────────────────────────────────────────────────
// Wire shape — mirrors SerializedMember from lib/memberDisplay.ts
// ─────────────────────────────────────────────────────────────────────────────

export type RosterMember = {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  initials: string;
  profileImageUrl: string | null;
  isMinor: boolean;
  email: string | null;
  /** 2026-12-15 — the roster's own Phone column. */
  phone: string | null;
  guardianEmail: string | null;
  guardianPhone: string | null;
  lastSeenAt: string | null;
  balanceOwed: number | null;
  sourceLabel: string | null;
  importedAt: string | null;
  tracks: {
    role: { role: string; label: string }[];
    membership: { track: string; label: string; detail: string | null };
    accountSetup: {
      track: string;
      label: string;
      dot: string;
      meter: {
        step: number;
        total: number;
        applicable: boolean;
        waitingOn: "NOBODY" | "STAFF" | "MEMBER" | "BLOCKED";
        steps: { index: number; label: string; done: boolean; current: boolean }[];
      };
    };
  };
  nextAction: NextAction;
  /** 2026-12-15 — the owner-approved computed status (Part A). */
  computedStatus: {
    status: "ACTIVE" | "TRIAL" | "PROSPECT" | "LEAD" | "FORMER" | "PAUSED" | null;
    pastDue: boolean;
    comp: boolean;
  };
  /** Membership plan ids this member currently holds (active or past-due). */
  activePlanIds: string[];
  /** B6 — household key from lib/membersListB6.familyKeyFor; null = stands alone. */
  familyKey?: string | null;
  /** On the renewal queues: what each live membership will actually do. */
  renewalLines?: string[];
};

type Counts = {
  everyone: number;
  athletes: number;
  parents: number;
  accountHolders: number;
  prospects: number;
  inactive: number;
  midMigration: number;
};

/** 2026-12-15 — the owner-approved computed-status chip counts. */
type ComputedCounts = {
  active: number;
  trial: number;
  prospect: number;
  lead: number;
  former: number;
  paused: number;
  parents: number;
  activePastDue: number;
  activeComp: number;
};

/** A per-user saved filter set (§1e). `filters` is the roster's own query string. */
type SavedView = {
  id: string;
  name: string;
  filters: Record<string, string>;
  sort: string | null;
  scope: string;
};

/** The work-queue strip's four numbers. Null past COUNT_CAP. */
type QueueCounts = {
  neverInvited: number;
  blocked: number;
  missingContact: number;
  duplicates: number;
  renewingSoon: number;
  paused: number;
  /** ISO date the next paused member resumes, when any pause has one. */
  pausedNextResume?: string | null;
};

type Payload = {
  members: RosterMember[];
  pagination: { total: number; page: number; pageSize: number; pages: number };
  counts: Counts | null;
  /** 2026-12-15 — computed-status chip counts. Null at the capped scale. */
  computedCounts?: ComputedCounts | null;
  countsCapped: boolean;
  /** Rows the roster deliberately never shows — see MemberListResult. */
  excluded?: { archived: number; historical: number };
  queueCounts?: QueueCounts | null;
  /** B6 — tag / gender values in use, for the Filters panel. */
  facets?: { tags: string[]; genders: string[] };
};

// 2026-12-15 — three tabs, not six. Inactive/Prospects/Account-holders move
// into the computed-status chip row (Former = the old Inactive) or a filter
// chip. Everyone first because "show me the whole roster" is still the most
// common entry — nothing moves silently when a staffer loads the page.
const PERSON_TYPES: { key: string; label: string; countKey: keyof Counts }[] = [
  { key: "everyone", label: "Everyone", countKey: "everyone" },
  { key: "athletes", label: "Athletes", countKey: "athletes" },
  { key: "parents", label: "Parents", countKey: "parents" },
];

/**
 * 2026-12-15 — the owner-approved computed-status chip row. Five chips, in
 * owner-preferred order; "Past due" and "Comp" narrow Active and are rendered
 * BESIDE the chip row (not inside it) so staff see they're flags, not statuses.
 */
const STATUS_CHIPS: {
  key: "ACTIVE" | "TRIAL" | "PROSPECT" | "LEAD" | "FORMER";
  label: string;
  countKey: keyof ComputedCounts;
}[] = [
  { key: "ACTIVE", label: "Active", countKey: "active" },
  { key: "TRIAL", label: "Trial", countKey: "trial" },
  { key: "PROSPECT", label: "Prospect", countKey: "prospect" },
  { key: "LEAD", label: "Lead", countKey: "lead" },
  { key: "FORMER", label: "Former", countKey: "former" },
];

const MEMBERSHIP_FILTERS = [
  { key: "ACTIVE", label: "Active" },
  { key: "PENDING", label: "Pending · not charged" },
  { key: "PROSPECT", label: "Prospect" },
  { key: "LEAD", label: "Lead" },
  { key: "PAUSED", label: "Paused" },
  { key: "INACTIVE", label: "Inactive" },
];

const SETUP_FILTERS = [
  { key: "NOT_INVITED", label: "Not invited" },
  { key: "INVITED", label: "Invited" },
  { key: "SETTING_UP", label: "Setting up" },
  { key: "PROFILE_CREATED", label: "Profile created" },
  { key: "COMPLETE", label: "Complete" },
  { key: "BLOCKED", label: "Blocked" },
  { key: "PROFILE_INCOMPLETE", label: "Profile incomplete" },
];

const SORTS = [
  { key: "lastSeen", label: "Last seen" },
  { key: "name", label: "Name" },
  { key: "joined", label: "Joined" },
];

function fmtDate(v: string | null): string {
  if (!v) return "—";
  return new Date(v).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// ─────────────────────────────────────────────────────────────────────────────

export default function MembersRoster({
  canEdit,
  canBill,
  isOwner = false,
  staffName = "you",
}: {
  canEdit: boolean;
  canBill: boolean;
  isOwner?: boolean;
  staffName?: string;
}) {
  const router = useRouter();
  const params = useSearchParams();

  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** Bumped to force a refetch after any modal writes. */
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  // ── What the modals need ────────────────────────────────────────────────
  // Fetched once. The Add/Edit member form is driven by the club's intake-form
  // config and custom fields, exactly as it was on the old page.
  const [customFields, setCustomFields] = useState<CustomField[]>([]);
  const [formConfig, setFormConfig] = useState<MemberFormConfig>(DEFAULT_MEMBER_FORM_CONFIG);
  useEffect(() => {
    fetch("/api/custom-fields")
      .then((r) => (r.ok ? r.json() : []))
      .then(setCustomFields)
      .catch(() => {});
    fetch("/api/club/member-form")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d?.config && setFormConfig(d.config))
      .catch(() => {});
  }, []);

  // ── Modal + dialog state ────────────────────────────────────────────────
  const [adding, setAdding] = useState(false);
  /** §1a mobile — the header's `⋯` overflow, which only exists below `sm`. */
  const [headerMenu, setHeaderMenu] = useState(false);
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<FullMember | null>(null);
  const [purchasing, setPurchasing] = useState<FullMember | null>(null);
  const [bulkMessaging, setBulkMessaging] = useState<string[] | null>(null);
  const [archiving, setArchiving] = useState<{ id: string; name: string } | null>(null);

  // Drafts used to reopen here (?draft=<id>). They open on New email now;
  // an old link or bookmark is forwarded there.
  useEffect(() => {
    const d = params.get("draft");
    if (d) router.replace(`/dashboard/communication/email/new?draft=${encodeURIComponent(d)}`);
  }, [params, router]);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [sendResult, setSendResult] = useState<SendResult | null>(null);
  const [reset, setReset] = useState<{
    member: RosterMember;
    state: ResetState;
    email: string | null;
    isGuardianEmail: boolean;
    sentAt?: Date;
    errorMessage?: string;
  } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Selection is query-scoped, not page-scoped. `allMatching` carries the
  // intent; the server re-resolves it. Sending the loaded ids would silently
  // cap every bulk action at one page — the exact bug the handoff calls out.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [selectAllMatching, setSelectAllMatching] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [density, setDensity] = useState<"comfortable" | "compact">("comfortable");

  // URL is the source of truth for every view parameter.
  const q = useMemo(
    () => ({
      search: params.get("search") ?? "",
      personType: params.get("personType") ?? "everyone",
      membership: params.get("membership") ?? "",
      // 2026-12-15 — the computed-status chip and its two flags.
      computedStatus: params.get("computedStatus") ?? "",
      pastDueOnly: params.get("pastDueOnly") === "1",
      compOnly: params.get("compOnly") === "1",
      // Every key here must also be in MEMBER_FILTER_PARAM_KEYS, and every key
      // THERE must be here — this list is what actually reaches the API, and a
      // param missing from it makes any link carrying it silently do nothing.
      plan: params.get("plan") ?? "",
      // 2026-12-15 — multi-select plans. Stored as a CSV in `plans=a,b,c`.
      plans: (params.get("plans") ?? "").split(",").filter(Boolean),
      attendedClassId: params.get("attendedClassId") ?? "",
      attendedWithinDays: params.get("attendedWithinDays") ?? "",
      tag: params.get("tag") ?? "",
      gender: params.get("gender") ?? "",
      // B6 — age range, custom field (`cf` id + `cfv` value), A–Z letter.
      ageMin: params.get("ageMin") ?? "",
      ageMax: params.get("ageMax") ?? "",
      cf: params.get("cf") ?? "",
      cfv: params.get("cfv") ?? "",
      letter: params.get("letter") ?? "",
      setupState: params.get("setupState") ?? "",
      queue: params.get("queue") ?? "",
      sort: params.get("sort") ?? "lastSeen",
      page: Number(params.get("page") ?? 1),
    }),
    [params],
  );

  const setQuery = useCallback(
    (patch: Record<string, string | number | null>) => {
      const next = new URLSearchParams(params.toString());
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === "" || v === "everyone") next.delete(k);
        else next.set(k, String(v));
      }
      // Any filter change resets to page 1 — staying on page 7 of a result set
      // that now has 2 pages shows an empty table and reads as a bug.
      if (!("page" in patch)) next.delete("page");
      router.replace(`?${next.toString()}`, { scroll: false });
      setSelected(new Set());
      setSelectAllMatching(false);
    },
    [params, router],
  );

  // Debounce only the search box; every other control is a discrete choice and
  // should feel instant.
  const [searchDraft, setSearchDraft] = useState(q.search);
  useEffect(() => setSearchDraft(q.search), [q.search]);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function onSearchChange(v: string) {
    setSearchDraft(v);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => setQuery({ search: v }), 250);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const sp = new URLSearchParams({ paginated: "1" });
    for (const [k, v] of Object.entries(q)) {
      if (v === null || v === "" || v === false) continue;
      if (Array.isArray(v)) {
        if (v.length === 0) continue;
        // Multi-select params ride in as a CSV — the server's parse accepts
        // that, and repeated getAll() keys would rebuild the URL object in
        // every setQuery call below.
        sp.set(k, v.join(","));
        continue;
      }
      if (typeof v === "boolean") {
        if (v) sp.set(k, "1");
        continue;
      }
      sp.set(k, String(v));
    }
    fetch(`/api/members?${sp.toString()}`)
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Failed (${r.status})`);
        return r.json();
      })
      .then((d: Payload) => {
        if (!cancelled) setData(d);
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Could not load members");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [q, reloadKey]);

  // `?add=1` opens the Add-member modal. Several places link here that way —
  // the dashboard quick-action bar, the empty state, the old page's own CTA —
  // so the deep link has to keep working after the cutover.
  useEffect(() => {
    if (params.get("add") === "1") {
      setAdding(true);
      const next = new URLSearchParams(params.toString());
      next.delete("add");
      router.replace(next.toString() ? `?${next.toString()}` : "?", { scroll: false });
    }
    // Only react to the flag appearing; `params` churns on every filter change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.get("add")]);

  /**
   * Load the FULL member record for a modal that needs one.
   *
   * The roster row is a lean projection (lib/memberDisplay.ts), not a Member —
   * it deliberately doesn't carry addresses, custom fields or subscriptions.
   * Edit and Assign-membership need those, so they fetch on open rather than
   * bloating every row of a 200-row page with fields almost nobody opens.
   */
  const loadFull = useCallback(async (id: string): Promise<FullMember | null> => {
    const r = await fetch(`/api/members/${id}`);
    if (!r.ok) return null;
    return (await r.json()) as FullMember;
  }, []);

  /** Resolve the current selection into ids the server agrees with. */
  const resolveIds = useCallback(async (): Promise<string[]> => {
    const body = selectAllMatching
      ? { mode: "allMatching" as const, filter: Object.fromEntries(params.entries()) }
      : { mode: "ids" as const, ids: Array.from(selected) };
    const r = await fetch("/api/members/selection", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Could not resolve the selection");
    return (await r.json()).ids as string[];
  }, [params, selected, selectAllMatching]);

  // ── Saved views (§1e) ───────────────────────────────────────────────────
  // Per user, not per club — a view is somebody's working set. The filter is
  // stored as the URL carries it, so applying one is just replaying its query
  // string; see app/api/members/views/route.ts for why that shape was chosen.
  const [views, setViews] = useState<SavedView[]>([]);
  const [savingView, setSavingView] = useState(false);
  const loadViews = useCallback(() => {
    fetch("/api/members/views?scope=MEMBERS")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setViews(d?.views ?? []))
      .catch(() => setViews([]));
  }, []);
  useEffect(() => { loadViews(); }, [loadViews]);

  const saveCurrentView = useCallback(async () => {
    const name = (await promptDialog("Name this view"));
    if (!name?.trim()) return;
    setSavingView(true);
    try {
      const r = await fetch("/api/members/views", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          scope: "MEMBERS",
          filters: Object.fromEntries(params.entries()),
        }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Could not save the view");
      loadViews();
    } catch (e) {
      void alertDialog(e instanceof Error ? e.message : "Could not save the view");
    } finally {
      setSavingView(false);
    }
  }, [params, loadViews]);

  const applyView = useCallback(
    (v: SavedView) => {
      const next = new URLSearchParams(v.filters as Record<string, string>);
      router.replace(next.toString() ? `?${next.toString()}` : "?", { scroll: false });
    },
    [router],
  );

  const deleteView = useCallback(
    async (v: SavedView) => {
      if (!(await confirmDialog(`Delete the view "${v.name}"? This removes the shortcut, not any member.`))) return;
      await fetch(`/api/members/views?id=${encodeURIComponent(v.id)}`, { method: "DELETE" });
      loadViews();
    },
    [loadViews],
  );

  const members = data?.members ?? [];
  const counts = data?.counts ?? null;
  const queueCounts = data?.queueCounts ?? null;
  const total = data?.pagination.total ?? 0;
  const archived = data?.excluded?.archived ?? 0;
  const historical = data?.excluded?.historical ?? 0;
  // One clause, however many reasons — "and 12 more you can't see" is the thing
  // to avoid, not the word count.
  const hiddenNote = [
    archived ? `${archived.toLocaleString()} archived` : null,
    historical ? `${historical.toLocaleString()} history-only` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  /**
   * The ⋯ menu's non-navigating items.
   *
   * Every key in MEMBER_MENU_ORDER either has an href (the menu routes it
   * itself) or lands here. Nothing falls through silently — that was the
   * complaint. `checkin` is the one item that still navigates, because
   * check-in belongs to the attendance surface and duplicating it here would
   * mean a second roster-shaped thing to keep in sync.
   */
  const onMenuAction = useCallback(
    async (key: string, m: { id: string; fullName: string }) => {
      const row = members.find((x) => x.id === m.id);
      try {
        switch (key) {
          case "resend": {
            setBusy(m.id);
            const r = await fetch(`/api/members/${m.id}/resend-invitation`, { method: "POST" });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || "Could not send the invitation");
            setToast({ kind: "ok", text: `${d.isReminder ? "Reminder" : "Invitation"} sent to ${m.fullName}.` });
            reload();
            break;
          }
          case "reset": {
            if (!row) break;
            // Ask the server who would receive it BEFORE showing the confirm —
            // the dialog's copy names the address, and naming the wrong one
            // (the child instead of the parent) is worse than not naming any.
            const r = await fetch(`/api/members/${m.id}/password-reset`);
            const d = await r.json().catch(() => ({}));
            // "No account yet" is not "no email on file", and the dialog only
            // knows how to say the second one. Sending someone a reset link for
            // an account that doesn't exist is a dead end — the real next step
            // is the invitation, so say that instead of opening a dialog whose
            // copy would be wrong.
            if (d.reason === "NO_LOGIN") {
              setToast({
                kind: "err",
                text: `${m.fullName} has no portal account yet — send an invitation instead of a password reset.`,
              });
              break;
            }
            setReset({
              member: row,
              state: d.canSend ? "confirm" : "no-email",
              email: d.email ?? null,
              isGuardianEmail: !!d.isGuardianEmail,
            });
            break;
          }
          case "assign":
            // B13 — the Membership panel's Assign dialog is the one place
            // a membership is assigned; the roster hands off to it.
            router.push(`/dashboard/members/${m.id}?assign=1`);
            break;
          case "relationship":
            // Family labels and access both live on the profile, under the
            // tabs that own them. Opening a third editor here would be a third
            // place the same rules could drift.
            router.push(`/dashboard/members/${m.id}?tab=family`);
            break;
          case "checkin":
            router.push(`/dashboard/attendance?member=${m.id}`);
            break;
          case "archive":
            // Full confirmation path — the dialog loads what is attached and
            // requires the name typed back. A one-line confirm() could not
            // say "this closes 2 approvals and disables their login".
            setArchiving({ id: m.id, name: m.fullName });
            break;
        }
      } catch (e) {
        setToast({ kind: "err", text: e instanceof Error ? e.message : "Something went wrong" });
      } finally {
        setBusy(null);
      }
    },
    [members, loadFull, reload, router],
  );

  /** Bulk bar. Resolves the selection server-side first, always. */
  const onBulk = useCallback(
    async (kind: RosterBulkKind) => {
      try {
        // Ask for the tag BEFORE resolving the selection — cancelling the
        // prompt should cost nothing.
        let tagName: string | null = null;
        if (kind === "tag") {
          tagName = (await promptDialog("Tag to add to the selected people"))?.trim() || null;
          if (!tagName) return;
        }
        setBusy(`bulk:${kind}`);
        const ids = await resolveIds();
        if (ids.length === 0) {
          setToast({ kind: "err", text: "Nothing is selected." });
          return;
        }
        if (kind === "message") {
          setBulkMessaging(ids);
          return;
        }
        // Email selected → New email, prefilled with these people. One compose
        // page serves every entry point, so the selection is handed over.
        //
        // The ids are the QUERY-SCOPED resolution, so "Select all N matching"
        // emails all N, not the page. They open New email as a "people" pick;
        // the list travels in sessionStorage (it can be thousands of ids, too
        // long for a URL) under a one-off key.
        if (kind === "email") {
          const key = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
          try {
            window.sessionStorage.setItem(SELECTION_STORAGE_PREFIX + key, JSON.stringify(ids));
          } catch {
            setToast({ kind: "err", text: "Couldn't hand the selection to New email. Try selecting fewer people." });
            return;
          }
          router.push(newEmailHref({ kind: "selection", key }));
          return;
        }
        if (kind === "assign") {
          // Assigning a plan is a per-person decision (option, price, dates).
          // A bulk version that picked one for everybody would be a billing
          // mistake at scale, so this deliberately routes rather than acts.
          setToast({
            kind: "err",
            text: "Assign a membership from each person's row — plan, price and start date differ per family.",
          });
          return;
        }
        if (kind === "tag") {
          // B6 — real bulk tag. Appends without duplicating; people who already
          // carry the tag are reported, not rewritten.
          const r = await fetch("/api/members/bulk", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "add_tag", memberIds: ids, tag: tagName }),
          });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(d.error || "Could not add the tag");
          const tagged = Number(d.tagged ?? 0);
          const already = Number(d.already ?? 0);
          setToast({
            kind: "ok",
            text: `Tagged ${tagged} ${tagged === 1 ? "person" : "people"} “${tagName}”${
              already ? ` · ${already} already had it` : ""
            }.`,
          });
          setSelected(new Set());
          setSelectAllMatching(false);
          reload();
          return;
        }
        // invite | resend — both go through the existing bulk sender, which
        // caps per request and dedupes by family.
        const r = await fetch("/api/members/migration/send", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ memberIds: ids, scope: "selected", reminder: kind === "resend" }),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.error || "Could not send");
        setSendResult(accumulateSendResult(emptySendResult(kind === "resend"), d));
        setSelected(new Set());
        setSelectAllMatching(false);
        reload();
      } catch (e) {
        setToast({ kind: "err", text: e instanceof Error ? e.message : "Something went wrong" });
      } finally {
        setBusy(null);
      }
    },
    [resolveIds, reload],
  );

  // ── Plans + classes for the Filters panel (fetched once per mount) ─────
  const [plansList, setPlansList] = useState<{ id: string; name: string }[]>([]);
  const [classesList, setClassesList] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    fetch("/api/memberships")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: Array<{ id: string; name: string }>) =>
        setPlansList(rows.map((r) => ({ id: r.id, name: r.name }))),
      )
      .catch(() => {});
    fetch("/api/classes")
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: { classes?: Array<{ id: string; name: string }> } | Array<{ id: string; name: string }>) => {
        const arr = Array.isArray(rows) ? rows : rows.classes ?? [];
        setClassesList(arr.map((r) => ({ id: r.id, name: r.name })));
      })
      .catch(() => {});
  }, []);

  const activeFilterChips = useMemo(() => {
    // `clear` lets one chip remove several params (age is ageMin + ageMax).
    const chips: { key: string; label: string; clear?: Record<string, null> }[] = [];
    if (q.search) chips.push({ key: "search", label: `“${q.search}”` });
    if (q.personType !== "everyone") {
      chips.push({ key: "personType", label: PERSON_TYPES.find((p) => p.key === q.personType)?.label ?? q.personType });
    }
    // 2026-12-15 — status chip and flags render chips of their own (no
    // "Filtered by: Active" label; Active is the chip itself).
    if (q.membership) {
      chips.push({ key: "membership", label: MEMBERSHIP_FILTERS.find((m) => m.key === q.membership)?.label ?? q.membership });
    }
    if (q.setupState) {
      chips.push({ key: "setupState", label: SETUP_FILTERS.find((s) => s.key === q.setupState)?.label ?? q.setupState });
    }
    if (q.queue) chips.push({ key: "queue", label: QUEUE_LABELS[q.queue] ?? q.queue });
    // B6 — the rest of the Filters panel, each with its own removable chip.
    if (q.tag) chips.push({ key: "tag", label: `Tag: ${q.tag}` });
    if (q.gender) chips.push({ key: "gender", label: `Gender: ${q.gender}` });
    if (q.plan) chips.push({ key: "plan", label: "On a plan" });
    if (q.plans.length > 0) {
      const names = q.plans.map((id) => plansList.find((p) => p.id === id)?.name).filter(Boolean);
      chips.push({
        key: "plans",
        label: `Plan: ${names.length > 2 ? `${names[0]} + ${names.length - 1} more` : names.join(", ") || "selected"}`,
      });
    }
    if (q.attendedClassId) {
      const name = classesList.find((c) => c.id === q.attendedClassId)?.name ?? "class";
      const win = q.attendedWithinDays ? ` · last ${q.attendedWithinDays}d` : "";
      chips.push({
        key: "attendedClassId",
        label: `Attended ${name}${win}`,
        clear: { attendedClassId: null, attendedWithinDays: null },
      });
    }
    const aMin = q.ageMin ? Number(q.ageMin) : null;
    const aMax = q.ageMax ? Number(q.ageMax) : null;
    const al = ageLabel(Number.isFinite(aMin) ? aMin : null, Number.isFinite(aMax) ? aMax : null);
    if (al) chips.push({ key: "age", label: al, clear: { ageMin: null, ageMax: null } });
    if (q.cf) {
      const field = customFields.find((f) => f.id === q.cf);
      chips.push({
        key: "cf",
        label: `${field?.label ?? "Custom field"}${q.cfv ? `: ${q.cfv}` : " answered"}`,
        clear: { cf: null, cfv: null },
      });
    }
    if (q.letter) chips.push({ key: "letter", label: `Last name ${q.letter.toUpperCase()}…` });
    return chips;
  }, [q, customFields, plansList, classesList]);

  // B6 — a work-queue card (or the Not invited / Invited setup filter) arms the
  // matching bulk action: it becomes the bar's primary button.
  const armed = armedBulkAction(q.queue, q.setupState);

  // B6 — family collapse, within the loaded page. Pagination is untouched.
  const groups = useMemo(() => groupFamilies(members), [members]);
  const hasFamilies = groups.some((g) => g.others.length > 0);
  const [expandedFamilies, setExpandedFamilies] = useState<Set<string>>(new Set());
  const toggleFamily = useCallback((key: string) => {
    setExpandedFamilies((prev) => {
      const n = new Set(prev);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }, []);

  const filterCount = activeFilterChips.length;
  const selectedCount = selectAllMatching ? total : selected.size;

  function toggleRow(id: string) {
    setSelectAllMatching(false);
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  const allOnPageSelected = members.length > 0 && members.every((m) => selected.has(m.id));

  type FamilyToggle = { count: number; expanded: boolean; onToggle: () => void };

  /** One table row. `child` rows sit under an expanded family head: 25px indent, 2px spine. */
  function renderTableRow(m: RosterMember, opts: { family?: FamilyToggle; child?: boolean } = {}) {
    return (
      <tr
        key={m.id}
        className="border-t transition-colors hover:bg-app-bg"
        style={{ borderColor: "var(--color-hairline)" }}
      >
        <td className="px-4">
          <input
            type="checkbox"
            aria-label={`Select ${m.fullName}`}
            checked={selectAllMatching || selected.has(m.id)}
            onChange={() => toggleRow(m.id)}
          />
        </td>
        <td className={density === "compact" ? "py-2 pr-3" : "py-3 pr-3"}>
          <div className="flex min-w-0 items-center">
            {hasFamilies && !opts.child && (
              opts.family ? (
                <button
                  onClick={opts.family.onToggle}
                  aria-expanded={opts.family.expanded}
                  aria-label={`${opts.family.expanded ? "Collapse" : "Expand"} family — ${opts.family.count} more`}
                  className="mr-1 inline-flex h-11 w-7 shrink-0 items-center justify-center rounded-md text-text-muted transition-colors hover:bg-app-bg hover:text-text-primary lg:h-7"
                >
                  <ChevronDown className={`h-4 w-4 transition-transform ${opts.family.expanded ? "" : "-rotate-90"}`} />
                </button>
              ) : (
                <span className="mr-1 inline-block w-7 shrink-0" aria-hidden />
              )
            )}
            {opts.child ? (
              <div
                className="ml-[45px] min-w-0 border-l-2 pl-[10px]"
                style={{ borderColor: "var(--color-border)" }}
              >
                <PersonCell m={m} avatarSize={30} />
              </div>
            ) : (
              <div className="min-w-0">
                <PersonCell m={m} />
                {opts.family && !opts.family.expanded && (
                  <div className="ml-[44px] text-[12px] text-text-muted">
                    +{opts.family.count} more in family
                  </div>
                )}
              </div>
            )}
          </div>
        </td>
        <td className="py-3 pr-3">
          <PhoneCell phone={phoneFor(m)} />
        </td>
        <td className="py-3 pr-3">
          <StatusPill cs={m.computedStatus} />
          <div className="mt-0.5 text-[12px] text-text-muted">{m.tracks.membership.detail ?? ""}</div>
          {(m.renewalLines ?? []).map((l, i) => <div key={i} className="mt-0.5 text-[12px] text-text-muted">{l}</div>)}
        </td>
        <td className="py-3 pr-3">
          <AccountSetupCell {...m.tracks.accountSetup} />
        </td>
        <td className="py-3 pr-3 text-right">
          {m.balanceOwed ? (
            <span className="text-[13px] font-semibold" style={{ color: "var(--color-warn-text)" }}>
              ${m.balanceOwed.toFixed(2)}
            </span>
          ) : (
            <span className="text-text-muted">—</span>
          )}
        </td>
        <td className="py-3 pr-3 text-[12.5px] text-text-muted">{fmtDate(m.lastSeenAt)}</td>
        <td className="py-3 pr-4">
          <div className="flex items-center justify-end gap-1.5">
            <NextActionButton
              action={m.nextAction}
              allowed={permitted(m.nextAction, canEdit, canBill)}
              requiredRoleLabel={roleLabelFor(m.nextAction)}
            />
            <MemberActionsMenu member={m} canEdit={canEdit} canBill={canBill} isOwner={isOwner} onAction={onMenuAction} />
          </div>
        </td>
      </tr>
    );
  }

  /** One phone card. A family head carries the "N more in family" chip (§1j). */
  function renderCard(m: RosterMember, opts: { family?: FamilyToggle; child?: boolean } = {}) {
    return (
      <li key={m.id} className={opts.child ? "py-2 pl-[25px] pr-3.5" : "p-3.5"}>
        <div
          className={`flex gap-3 ${opts.child ? "border-l-2 pl-3" : ""}`}
          style={opts.child ? { borderColor: "var(--color-border)" } : undefined}
        >
          <input
            type="checkbox"
            aria-label={`Select ${m.fullName}`}
            checked={selectAllMatching || selected.has(m.id)}
            onChange={() => toggleRow(m.id)}
            className="mt-1 h-4 w-4 shrink-0"
          />
          <MemberAvatar initials={m.initials} imageUrl={m.profileImageUrl} size={opts.child ? 36 : 44} />
          <div className="min-w-0 flex-1">
            <Link href={`/dashboard/members/${m.id}`} className="block truncate text-[14.5px] font-semibold text-text-primary">
              {m.fullName}
            </Link>
            <div className="mt-0.5">
              <RoleChips roles={m.tracks.role} max={2} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <StatusPill cs={m.computedStatus} />
              <AccountSetupCell {...m.tracks.accountSetup} showMeter={false} />
            </div>
            {/* 2026-12-15 — phone is 1 tap to call from the mobile card. */}
            {phoneFor(m) && (
              <div className="mt-1">
                <PhoneCell phone={phoneFor(m)} />
              </div>
            )}
            {(m.renewalLines ?? []).map((l, i) => <div key={i} className="mt-1 text-[12px] text-text-muted">{l}</div>)}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <NextActionButton
                action={m.nextAction}
                allowed={permitted(m.nextAction, canEdit, canBill)}
                requiredRoleLabel={roleLabelFor(m.nextAction)}
                className="min-h-[44px]"
              />
              {opts.family && (
                <button
                  onClick={opts.family.onToggle}
                  aria-expanded={opts.family.expanded}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 text-[12.5px] text-text-primary"
                  style={{ background: "var(--color-chip-surface)" }}
                >
                  {opts.family.expanded ? "Hide family" : `${opts.family.count} more in family`}
                  <ChevronDown className={`h-3.5 w-3.5 transition-transform ${opts.family.expanded ? "rotate-180" : ""}`} />
                </button>
              )}
            </div>
          </div>
          <MemberActionsMenu member={m} canEdit={canEdit} canBill={canBill} isOwner={isOwner} onAction={onMenuAction} size={44} />
        </div>
      </li>
    );
  }

  return (
    <div className="flex flex-col gap-[18px] px-4 pb-28 md:pb-10 pt-4 sm:px-6 lg:px-8">
      <PageHeader
        title="Members"
        description={
          // Say what the number counts. A bare "281 people" against 293 rows in
          // the table reads as a bug even when it isn't — so the header names
          // the exclusion instead of leaving it to be discovered.
          counts
            ? `${counts.everyone.toLocaleString()} active ${counts.everyone === 1 ? "record" : "records"} · ${counts.midMigration.toLocaleString()} mid-migration · ${counts.prospects.toLocaleString()} ${counts.prospects === 1 ? "prospect" : "prospects"}${
                hiddenNote ? ` · ${hiddenNote}, not shown` : ""
              }`
            : `${total.toLocaleString()} active ${total === 1 ? "record" : "records"}${
                hiddenNote ? ` · ${hiddenNote}, not shown` : ""
              }`
        }
        actions={
          // §1a mobile: below `sm`, Export / Import / Migrate collapse behind a
          // ⋯ overflow and only Add member — the primary — keeps its own pill.
          // Four wrapped buttons pushed the work-queue strip off the first
          // screen at 390, which is where the actual work is.
          <div className="flex items-center gap-2.5">
            <div className="hidden items-center gap-2.5 sm:flex">
              <Link
                href="/api/export/members"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-app-border bg-surface px-3 text-sm text-text-primary transition-colors hover:bg-app-bg lg:min-h-[38px]"
              >
                <Download className="h-4 w-4" /> Export
              </Link>
              <button
                onClick={() => setImporting(true)}
                disabled={!canEdit}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-app-border bg-surface px-3 text-sm text-text-primary transition-colors hover:bg-app-bg disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-[38px]"
              >
                <Upload className="h-4 w-4" /> Import CSV
              </button>
              <Link
                href="/dashboard/members/migration"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-app-border bg-surface px-3 text-sm text-text-primary transition-colors hover:bg-app-bg lg:min-h-[38px]"
              >
                Migrate
              </Link>
            </div>

            <div className="relative sm:hidden">
              <button
                onClick={() => setHeaderMenu((v) => !v)}
                aria-label="More member actions"
                aria-expanded={headerMenu}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-app-border bg-surface text-text-primary transition-colors hover:bg-app-bg"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {headerMenu && (
                <>
                  {/* Backdrop, so a tap anywhere closes it — a menu you can only
                      dismiss by hitting the same 44px button is a trap on a phone. */}
                  <button
                    aria-hidden
                    tabIndex={-1}
                    onClick={() => setHeaderMenu(false)}
                    className="fixed inset-0 z-40 cursor-default"
                  />
                  <div className="absolute right-0 z-50 mt-1 w-[220px] rounded-[10px] border border-app-border bg-surface p-[5px] shadow-lg">
                    <Link
                      href="/api/export/members"
                      onClick={() => setHeaderMenu(false)}
                      className="flex min-h-[44px] items-center gap-2.5 rounded-md px-2.5 text-[13px] text-text-primary hover:bg-app-bg"
                    >
                      <Download className="h-3.5 w-3.5" /> Export
                    </Link>
                    <button
                      onClick={() => { setHeaderMenu(false); setImporting(true); }}
                      disabled={!canEdit}
                      className="flex min-h-[44px] w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-text-primary hover:bg-app-bg disabled:opacity-50"
                    >
                      <Upload className="h-3.5 w-3.5" /> Import CSV
                    </button>
                    <Link
                      href="/dashboard/members/migration"
                      onClick={() => setHeaderMenu(false)}
                      className="flex min-h-[44px] items-center gap-2.5 rounded-md px-2.5 text-[13px] text-text-primary hover:bg-app-bg"
                    >
                      Migrate
                    </Link>
                  </div>
                </>
              )}
            </div>

            <button
              onClick={() => setAdding(true)}
              disabled={!canEdit}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-brand px-3 text-sm font-medium text-white transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50 lg:min-h-[38px]"
            >
              <UserPlus className="h-4 w-4" /> Add member
            </button>
          </div>
        }
      />

      {toast && (
        <div
          role="status"
          className="rounded-lg border px-3 py-2 text-[13px]"
          style={
            toast.kind === "ok"
              ? { background: "var(--color-success-surface)", borderColor: "var(--color-success-text)", color: "var(--color-success-text)" }
              : { background: "var(--color-danger-surface)", borderColor: "var(--color-danger-text)", color: "var(--color-danger-text)" }
          }
        >
          {toast.text}
        </div>
      )}

      {/* 2026-12-15 — the top cards shrink to three (Julian's Part A spec:
          renewing/ending this week, past due, possible duplicates) and any
          card at 0 is hidden entirely. The old six-card strip lived here. */}
      <TopCards
        renewingSoon={queueCounts?.renewingSoon ?? null}
        duplicates={queueCounts?.duplicates ?? null}
        pastDue={data?.computedCounts?.activePastDue ?? null}
        active={q.queue}
        onPickQueue={(k) => {
          const turningOn = k !== q.queue;
          setQuery({ queue: turningOn ? k : null });
          if (turningOn && armedBulkAction(k)) setSelectAllMatching(true);
        }}
        onPickPastDue={() => {
          // Narrows Active — flip computedStatus to ACTIVE and turn on the
          // Past due flag together, so the chip row and the cards agree.
          const on = !q.pastDueOnly;
          setQuery({
            computedStatus: on ? "ACTIVE" : "",
            pastDueOnly: on ? "1" : null,
          });
        }}
        pastDueActive={q.pastDueOnly}
      />

      {/* Saved views. Hidden entirely until the staffer has saved one — an
          empty row labelled "Your views" is noise on every other roster. */}
      {views.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[12px] text-text-muted">Your views</span>
          {views.map((v) => (
            <span
              key={v.id}
              className="inline-flex items-center rounded-md text-[12px]"
              style={{ background: "var(--color-chip-surface)" }}
            >
              <button
                onClick={() => applyView(v)}
                className="min-h-[44px] rounded-l-md py-1 pl-2.5 pr-1 text-text-primary transition-opacity hover:opacity-80 sm:min-h-[32px]"
              >
                {v.name}
              </button>
              <button
                onClick={() => deleteView(v)}
                aria-label={`Delete the view ${v.name}`}
                className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-r-md text-text-muted transition-colors hover:text-text-primary sm:min-h-[32px] sm:min-w-[28px]"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-app-border bg-surface">
        {/* ── Toolbar ─────────────────────────────────────────────────── */}
        <div className="flex flex-col gap-3 border-b border-app-border px-4 py-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center">
            <div
              role="tablist"
              aria-label="Person type"
              className="-mx-1 flex gap-1 overflow-x-auto rounded-lg bg-app-bg p-[3px] sm:mx-0"
            >
              {PERSON_TYPES.map((p) => {
                const active = q.personType === p.key;
                return (
                  <button
                    key={p.key}
                    role="tab"
                    aria-selected={active}
                    onClick={() => setQuery({ personType: p.key })}
                    className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[12.5px] transition-colors lg:min-h-0 ${
                      active ? "bg-surface font-medium text-text-primary shadow-sm" : "text-text-muted hover:text-text-primary"
                    }`}
                  >
                    {p.label}
                    {counts && <ChipCount n={counts[p.countKey]} />}
                  </button>
                );
              })}
            </div>

            {/* 2026-12-15 — the owner-approved computed-status chip row. One
                chip selected at a time; the two flag chips (Past due, Comp)
                only narrow Active and only appear when it makes sense. */}
            <StatusChipRow
              active={q.computedStatus}
              counts={data?.computedCounts ?? null}
              pastDueOnly={q.pastDueOnly}
              compOnly={q.compOnly}
              onPick={(key) => {
                const turningOff = key === q.computedStatus;
                setQuery({
                  computedStatus: turningOff ? "" : key,
                  // Flags only ever narrow Active; leaving them set on another
                  // status would show an empty list and read as broken.
                  pastDueOnly: null,
                  compOnly: null,
                });
              }}
              onPickPastDue={() =>
                setQuery({
                  computedStatus: q.pastDueOnly ? q.computedStatus : "ACTIVE",
                  pastDueOnly: q.pastDueOnly ? null : "1",
                  compOnly: null,
                })
              }
              onPickComp={() =>
                setQuery({
                  computedStatus: q.compOnly ? q.computedStatus : "ACTIVE",
                  compOnly: q.compOnly ? null : "1",
                  pastDueOnly: null,
                })
              }
            />

            <label className="relative block w-full max-w-[300px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted" />
              <input
                value={searchDraft}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Name, email, phone, guardian, plan, legacy ID"
                aria-label="Search members"
                className="h-[34px] w-full rounded-lg border border-app-border bg-surface pl-8 pr-3 text-[13px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand"
              />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setFiltersOpen(true)}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border px-2.5 text-[13px] transition-colors lg:min-h-[34px] ${
                filterCount ? "border-brand text-brand" : "border-app-border text-text-primary hover:bg-app-bg"
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" /> Filters
              {filterCount > 0 && (
                <span className="rounded-full bg-brand px-1.5 text-[12px] font-semibold text-white">{filterCount}</span>
              )}
            </button>
            <select
              value={q.sort}
              onChange={(e) => setQuery({ sort: e.target.value })}
              aria-label="Sort by"
              className="h-11 rounded-lg border border-app-border bg-surface px-2 text-[13px] text-text-primary lg:h-[34px]"
            >
              {SORTS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
            <button
              onClick={() => setDensity((d) => (d === "comfortable" ? "compact" : "comfortable"))}
              aria-label="Toggle row density"
              title={density === "comfortable" ? "Compact rows" : "Comfortable rows"}
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-app-border text-text-muted transition-colors hover:bg-app-bg lg:h-[34px] lg:w-[34px]"
            >
              <Users className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* ── Active filter bar ───────────────────────────────────────── */}
        {filterCount > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-app-border px-4 py-2.5" style={{ background: "var(--color-table-chrome)" }}>
            <span className="text-[12px] text-text-muted">Filtered by</span>
            {activeFilterChips.map((c) => (
              <button
                key={c.key}
                onClick={() => setQuery(c.clear ?? { [c.key]: null })}
                className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2 py-1 text-[12px] md:min-h-0 text-text-primary transition-colors hover:opacity-80"
                style={{ background: "var(--color-chip-surface)" }}
              >
                {c.label}
                <X className="h-3 w-3" />
              </button>
            ))}
            <button onClick={() => router.replace("?", { scroll: false })} className="text-[12px] text-brand hover:underline">
              Clear all
            </button>
            <button
              onClick={saveCurrentView}
              disabled={savingView}
              className="ml-auto inline-flex items-center gap-1 text-[12px] text-text-muted transition-colors hover:text-text-primary disabled:opacity-60"
              title="Save these filters as a shortcut. Views are yours alone."
            >
              <Bookmark className="h-3.5 w-3.5" /> {savingView ? "Saving…" : "Save as view"}
            </button>
          </div>
        )}

        {/* ── Bulk bar ────────────────────────────────────────────────── */}
        {selectedCount > 0 && (
          <div
            className="flex flex-col gap-2 border-b px-4 py-2.5 md:flex-row md:items-center md:justify-between"
            style={{ background: "var(--color-info-surface)", borderColor: "var(--color-info-border)" }}
          >
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              <span className="font-medium text-text-primary">{selectedCount.toLocaleString()} selected</span>
              {!selectAllMatching && total > selected.size && (
                <button onClick={() => setSelectAllMatching(true)} className="text-brand underline">
                  Select all {total.toLocaleString()} matching this filter
                </button>
              )}
              {selectAllMatching && (
                <button
                  onClick={() => {
                    setSelectAllMatching(false);
                    setSelected(new Set());
                  }}
                  className="text-brand underline"
                >
                  Clear selection
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {/* B6 — whichever action a work-queue card armed is the primary;
                  with nothing armed, Send invitations stays primary as before. */}
              {(
                [
                  { kind: "invite", label: "Send invitations", allowed: canEdit },
                  { kind: "resend", label: "Resend", allowed: canEdit },
                  { kind: "assign", label: "Assign membership", allowed: canBill },
                  { kind: "message", label: "Message", allowed: canEdit },
                  { kind: "email", label: "Email selected", allowed: canEdit },
                  { kind: "tag", label: "Add tag", allowed: canEdit },
                ] as { kind: RosterBulkKind; label: string; allowed: boolean }[]
              ).map((b) => (
                <BulkButton
                  key={b.kind}
                  primary={(armed ?? "invite") === b.kind}
                  armed={armed === b.kind}
                  disabled={!b.allowed}
                  busy={busy === `bulk:${b.kind}`}
                  label={b.label}
                  onClick={() => onBulk(b.kind)}
                />
              ))}
            </div>
          </div>
        )}

        {/* 2026-12-15 — the A–Z jump bar was retired per Julian's Part A spec.
            The `letter` URL param still parses for back-compat on old links,
            so a bookmark like `?letter=S` still filters the roster. */}
        {sendResult && <SendResultPanel result={sendResult} onDismiss={() => setSendResult(null)} />}

        {/* ── Table (md+) ─────────────────────────────────────────────── */}
        {loading ? (
          <div className="p-4">
            <SkeletonList rows={8} />
          </div>
        ) : error ? (
          <div className="flex flex-col items-center gap-2 p-10 text-center">
            <AlertTriangle className="h-7 w-7" style={{ color: "var(--color-danger-text)" }} />
            <p className="text-sm text-text-primary">{error}</p>
          </div>
        ) : members.length === 0 ? (
          <EmptyResult hasFilters={filterCount > 0} total={total} onClear={() => router.replace("?", { scroll: false })} />
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full">
                <thead>
                  <tr style={{ background: "var(--color-table-chrome)" }}>
                    <th className="w-[42px] px-4 py-2.5">
                      <input
                        type="checkbox"
                        aria-label="Select all on this page"
                        checked={allOnPageSelected}
                        onChange={() =>
                          setSelected(allOnPageSelected ? new Set() : new Set(members.map((m) => m.id)))
                        }
                      />
                    </th>
                    <Th>Person</Th>
                    {/* 2026-12-15 — Phone column: guardian for minors, member
                        for adults; tap-to-call via tel: link on mobile. */}
                    <Th width={150}>Phone</Th>
                    <Th width={190}>Membership</Th>
                    <Th width={210}>Account setup</Th>
                    <Th width={110} align="right">
                      Balance
                    </Th>
                    <Th width={120}>Last seen</Th>
                    <Th width={150} />
                  </tr>
                </thead>
                <tbody>
                  {groups.flatMap((g) => {
                    const expanded = !!g.key && expandedFamilies.has(g.key);
                    const head = renderTableRow(g.head, {
                      family:
                        g.key && g.others.length
                          ? { count: g.others.length, expanded, onToggle: () => toggleFamily(g.key as string) }
                          : undefined,
                    });
                    return expanded ? [head, ...g.others.map((o) => renderTableRow(o, { child: true }))] : [head];
                  })}
                </tbody>
              </table>
            </div>

            {/* ── Card list (<md) ──────────────────────────────────────── */}
            <ul className="divide-y md:hidden" style={{ borderColor: "var(--color-hairline)" }}>
              {groups.flatMap((g) => {
                const expanded = !!g.key && expandedFamilies.has(g.key);
                const head = renderCard(g.head, {
                  family:
                    g.key && g.others.length
                      ? { count: g.others.length, expanded, onToggle: () => toggleFamily(g.key as string) }
                      : undefined,
                });
                return expanded ? [head, ...g.others.map((o) => renderCard(o, { child: true }))] : [head];
              })}
            </ul>
          </>
        )}

        {/* ── Footer ──────────────────────────────────────────────────── */}
        {!loading && !error && members.length > 0 && data && (
          <div
            className="flex flex-col gap-2 border-t border-app-border px-4 py-2.5 text-[12.5px] text-text-muted sm:flex-row sm:items-center sm:justify-between"
            style={{ background: "var(--color-table-chrome)" }}
          >
            <span className="tabular-nums">
              Rows {(data.pagination.page - 1) * data.pagination.pageSize + 1}–
              {Math.min(data.pagination.page * data.pagination.pageSize, data.pagination.total)} of{" "}
              {data.pagination.total.toLocaleString()} · sorted by {SORTS.find((s) => s.key === q.sort)?.label.toLowerCase()}
              {data.countsCapped && " · counts unavailable at this roster size"}
            </span>
            <div className="flex items-center gap-1">
              <PageBtn disabled={data.pagination.page <= 1} onClick={() => setQuery({ page: data.pagination.page - 1 })}>
                <ChevronLeft className="h-4 w-4" /> Previous
              </PageBtn>
              <PageBtn
                disabled={data.pagination.page >= data.pagination.pages}
                onClick={() => setQuery({ page: data.pagination.page + 1 })}
              >
                Next <ChevronRight className="h-4 w-4" />
              </PageBtn>
            </div>
          </div>
        )}
      </div>

      {filtersOpen && (
        <FiltersSheet
          q={q}
          facets={data?.facets ?? { tags: [], genders: [] }}
          customFields={customFields}
          plansList={plansList}
          classesList={classesList}
          onClose={() => setFiltersOpen(false)}
          onApply={(patch) => {
            setQuery(patch);
            setFiltersOpen(false);
          }}
        />
      )}

      {/* ── Modals, all lifted from the old page in this cutover ───────────── */}
      {(adding || editing) && (
        <MemberModal
          member={editing}
          customFields={customFields}
          formConfig={formConfig}
          onClose={() => {
            setAdding(false);
            setEditing(null);
          }}
          onSaved={() => {
            setAdding(false);
            setEditing(null);
            reload();
          }}
        />
      )}

      {importing && (
        <ImportCSVModal
          customFields={customFields}
          formConfig={formConfig}
          onClose={() => setImporting(false)}
          onImported={() => {
            setImporting(false);
            reload();
          }}
        />
      )}

      {purchasing && <PurchaseMembershipModal member={purchasing} onClose={() => setPurchasing(null)} />}

      {bulkMessaging && (
        <BulkMessageModal
          memberIds={bulkMessaging}
          onClose={() => setBulkMessaging(null)}
          onSent={() => {
            setBulkMessaging(null);
            setSelected(new Set());
            setSelectAllMatching(false);
            setToast({ kind: "ok", text: "Message sent." });
          }}
        />
      )}

      {archiving && (
        <ArchiveMemberDialog
          memberId={archiving.id}
          onClose={() => setArchiving(null)}
          onArchived={(msg) => { setArchiving(null); setToast({ kind: "ok", text: msg }); reload(); }}
        />
      )}

      {reset && (
        <PasswordResetDialog
          state={reset.state}
          memberName={reset.member.fullName}
          email={reset.email}
          isGuardianEmail={reset.isGuardianEmail}
          staffName={staffName}
          sentAt={reset.sentAt}
          errorMessage={reset.errorMessage}
          onClose={() => setReset(null)}
          onSend={async () => {
            setReset((r) => (r ? { ...r, state: "sending" } : r));
            try {
              const res = await fetch(`/api/members/${reset.member.id}/password-reset`, { method: "POST" });
              const d = await res.json().catch(() => ({}));
              if (!res.ok) throw new Error(d.error || "Could not send the reset email");
              setReset((r) =>
                r ? { ...r, state: "sent", email: d.email ?? r.email, sentAt: new Date(d.sentAt ?? Date.now()) } : r,
              );
            } catch (e) {
              setReset((r) =>
                r ? { ...r, state: "error", errorMessage: e instanceof Error ? e.message : "Something went wrong" } : r,
              );
            }
          }}
          // Both of these are "the address is wrong" — and the only safe place
          // to change an address is the member record itself, never this dialog.
          onUseDifferentEmail={() => {
            const id = reset.member.id;
            setReset(null);
            router.push(`/dashboard/members/${id}?edit=1`);
          }}
          onAddEmail={() => {
            const id = reset.member.id;
            setReset(null);
            router.push(`/dashboard/members/${id}?edit=1`);
          }}
          onLinkGuardian={() => {
            const id = reset.member.id;
            setReset(null);
            router.push(`/dashboard/members/${id}?tab=family`);
          }}
        />
      )}
      {/* Phones: pill FAB above the bottom nav (B6 §1j) — a walk-in goes
          straight to the front desk, which adds them and applies the door
          rule (trial or drop-in). */}
      <Link
        href="/dashboard/front-desk?new=1"
        className="md:hidden fixed right-4 z-20 inline-flex min-h-[48px] items-center gap-2 rounded-full bg-charcoal px-5 text-[15px] font-semibold text-white shadow-lg"
        style={{ bottom: "calc(78px + env(safe-area-inset-bottom, 0px))" }}
      >
        <UserPlus className="h-4 w-4" /> Walk-in
      </Link>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Pieces
// ─────────────────────────────────────────────────────────────────────────────

const QUEUE_LABELS: Record<string, string> = {
  stalledCheckout: "Stuck at checkout",
  trainingUnbilled: "Attending, no active membership",
  neverInvited: "Never invited",
  blocked: "Blocked",
  missingContact: "Missing contact",
  renewingSoon: "Renewing or ending this week",
  paused: "Paused",
  endingSoon: "Membership ending soon",
};

/**
 * 2026-12-16 — the count badge next to a chip or tab label.
 *
 * Before this the count ran straight into the word ("Active61"); the fix is
 * a dedicated pill with its own padding and background. One component so
 * every tab and chip looks the same (person-type tabs, status chips, the
 * two Active-narrow flags).
 *
 * Styling: a soft neutral fill that works on both the active background
 * (bg-surface) and the muted background (bg-app-bg). 12px floor on the
 * font size — the ui-polish guard enforces it.
 */
function ChipCount({ n }: { n: number }) {
  return (
    <span
      className="ml-2 inline-flex items-center rounded-full px-1.5 py-[1px] text-[12px] font-medium tabular-nums"
      style={{ background: "rgba(17,17,17,0.08)", color: "inherit" }}
    >
      {n.toLocaleString()}
    </span>
  );
}

/**
 * 2026-12-15 — the phone shown on the roster.
 *
 * For minors (and adults with no own phone) we show the guardian's line,
 * because that is the number the coach actually calls. Adults with their own
 * phone keep their own.
 */
function phoneFor(m: RosterMember): string | null {
  if (m.isMinor) return m.guardianPhone ?? m.phone ?? null;
  return m.phone ?? m.guardianPhone ?? null;
}

function PhoneCell({ phone }: { phone: string | null }) {
  if (!phone) return <span className="text-[12.5px] text-text-muted">—</span>;
  const tel = `tel:${phone.replace(/[^\d+]/g, "")}`;
  return (
    <a
      href={tel}
      className="text-[12.5px] tabular-nums text-text-primary hover:text-brand"
      aria-label={`Call ${phone}`}
      onClick={(e) => e.stopPropagation()}
    >
      {phone}
    </a>
  );
}

/**
 * The owner-approved computed-status pill (Active / Trial / Prospect / Lead /
 * Former / Paused). Past-due and Comp narrow Active and appear as inline
 * pill-suffix dots so staff see they're flags on the status, not separate.
 *
 * The parents-filter null case is deliberately NOT rendered — those rows are
 * filtered by the Parents tab, never shown as "no status" in the pill column.
 */
function StatusPill({
  cs,
}: {
  cs: {
    status: "ACTIVE" | "TRIAL" | "PROSPECT" | "LEAD" | "FORMER" | "PAUSED" | null;
    pastDue: boolean;
    comp: boolean;
  };
}) {
  if (!cs.status) {
    return <span className="text-[12.5px] text-text-muted">Parent</span>;
  }
  const color = STATUS_PILL_COLOR[cs.status];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <span
        className="inline-flex items-center rounded-full px-2 py-0.5 text-[12px] font-medium"
        style={{ background: color.bg, color: color.fg }}
      >
        {STATUS_PILL_LABEL[cs.status]}
      </span>
      {cs.pastDue && (
        <span
          className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[12px] font-medium"
          style={{ background: "var(--color-warn-surface)", color: "var(--color-warn-text)" }}
          title="The latest card charge failed; the subscription is still live."
        >
          Past due
        </span>
      )}
      {cs.comp && (
        <span
          className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[12px] font-medium"
          style={{ background: "var(--color-info-surface)", color: "var(--color-info-text)" }}
          title="Deliberate $0 comp — the owner granted this membership."
        >
          Comp
        </span>
      )}
    </span>
  );
}

const STATUS_PILL_LABEL: Record<
  "ACTIVE" | "TRIAL" | "PROSPECT" | "LEAD" | "FORMER" | "PAUSED",
  string
> = {
  ACTIVE: "Active",
  TRIAL: "Trial",
  PROSPECT: "Prospect",
  LEAD: "Lead",
  FORMER: "Former",
  PAUSED: "Paused",
};

const STATUS_PILL_COLOR: Record<
  "ACTIVE" | "TRIAL" | "PROSPECT" | "LEAD" | "FORMER" | "PAUSED",
  { bg: string; fg: string }
> = {
  ACTIVE: { bg: "var(--color-success-surface)", fg: "var(--color-success-text)" },
  TRIAL: { bg: "var(--color-info-surface)", fg: "var(--color-info-text)" },
  PROSPECT: { bg: "var(--color-chip-surface)", fg: "var(--color-text-primary)" },
  LEAD: { bg: "var(--color-chip-surface)", fg: "var(--color-text-muted)" },
  FORMER: { bg: "var(--color-chip-surface)", fg: "var(--color-text-muted)" },
  PAUSED: { bg: "var(--color-warn-surface)", fg: "var(--color-warn-text)" },
};

/**
 * 2026-12-15 — the owner-approved computed-status chip row. One chip selected
 * at a time; two flag chips (Past due, Comp) only appear when they'd narrow
 * something (count > 0) and only ever stack on top of Active.
 */
function StatusChipRow({
  active,
  counts,
  pastDueOnly,
  compOnly,
  onPick,
  onPickPastDue,
  onPickComp,
}: {
  active: string;
  counts: ComputedCounts | null;
  pastDueOnly: boolean;
  compOnly: boolean;
  onPick: (key: string) => void;
  onPickPastDue: () => void;
  onPickComp: () => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Status"
      className="-mx-1 flex flex-wrap items-center gap-1 rounded-lg bg-app-bg p-[3px] sm:mx-0"
    >
      {STATUS_CHIPS.map((c) => {
        const on = active === c.key;
        const n = counts ? counts[c.countKey] : null;
        return (
          <button
            key={c.key}
            role="tab"
            aria-selected={on}
            onClick={() => onPick(c.key)}
            className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[12.5px] transition-colors lg:min-h-0 ${
              on ? "bg-surface font-medium text-text-primary shadow-sm" : "text-text-muted hover:text-text-primary"
            }`}
          >
            {c.label}
            {n !== null && <ChipCount n={n} />}
          </button>
        );
      })}

      {/* 2026-12-15 — the two flag narrows. Rendered beside, not inside, so
          staff see they modify Active rather than being statuses themselves.
          Hidden entirely when the club has zero of them. */}
      {counts && counts.activePastDue > 0 && (
        <button
          onClick={onPickPastDue}
          aria-pressed={pastDueOnly}
          className={`ml-2 min-h-[44px] rounded-md px-2.5 py-1.5 text-[12.5px] transition-colors lg:min-h-0 ${
            pastDueOnly
              ? "font-medium"
              : "text-text-muted hover:text-text-primary"
          }`}
          style={
            pastDueOnly
              ? { background: "var(--color-warn-surface)", color: "var(--color-warn-text)" }
              : undefined
          }
        >
          Past due <ChipCount n={counts.activePastDue} />
        </button>
      )}
      {counts && counts.activeComp > 0 && (
        <button
          onClick={onPickComp}
          aria-pressed={compOnly}
          className={`min-h-[44px] rounded-md px-2.5 py-1.5 text-[12.5px] transition-colors lg:min-h-0 ${
            compOnly ? "font-medium" : "text-text-muted hover:text-text-primary"
          }`}
          style={
            compOnly
              ? { background: "var(--color-info-surface)", color: "var(--color-info-text)" }
              : undefined
          }
        >
          Comp ($0) <ChipCount n={counts.activeComp} />
        </button>
      )}
    </div>
  );
}

/**
 * 2026-12-15 — the simplified top cards. Three deliberate ones (renewing or
 * ending this week · past due · possible duplicates). Any card at 0 is
 * hidden entirely — the strip is a to-do list, not a scoreboard, and a card
 * reading "0" is noise.
 */
function TopCards({
  renewingSoon,
  duplicates,
  pastDue,
  active,
  onPickQueue,
  onPickPastDue,
  pastDueActive,
}: {
  renewingSoon: number | null;
  duplicates: number | null;
  pastDue: number | null;
  active: string;
  onPickQueue: (key: string) => void;
  onPickPastDue: () => void;
  pastDueActive: boolean;
}) {
  const cards: {
    key: string;
    n: number | null;
    label: string;
    action: string;
    accent: string;
    kind: "queue" | "link" | "pastDue";
    isActive: boolean;
    href?: string;
  }[] = [];
  if (renewingSoon && renewingSoon > 0) {
    cards.push({
      key: "renewingSoon",
      n: renewingSoon,
      label: "renewing or ending this week",
      action: "Confirm payment is set →",
      accent: "#15803D",
      kind: "queue",
      isActive: active === "renewingSoon",
    });
  }
  if (pastDue && pastDue > 0) {
    cards.push({
      key: "pastDue",
      n: pastDue,
      label: "past due",
      action: "Reach out →",
      accent: "var(--color-warn-text)",
      kind: "pastDue",
      isActive: pastDueActive,
    });
  }
  if (duplicates && duplicates > 0) {
    cards.push({
      key: "duplicates",
      n: duplicates,
      label: "possible duplicates",
      action: "Review duplicates →",
      accent: "var(--color-brand)",
      kind: "link",
      isActive: false,
      href: "/dashboard/members/duplicates",
    });
  }
  // Every card at 0, or capped counts: render nothing — don't leave the gap.
  if (cards.length === 0) return null;
  return (
    <div
      aria-label="Needs you"
      className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 md:mx-0 md:grid md:snap-none md:grid-cols-3 md:overflow-visible md:px-0 md:pb-0"
    >
      {cards.map((c) => {
        const body = (
          <>
            <div className="text-[22px] font-semibold leading-none tabular-nums text-text-primary">
              {c.n!.toLocaleString()}
            </div>
            <div className="mt-1 text-[12.5px] text-text-primary">{c.label}</div>
            <div className="mt-1 text-[12px] font-medium" style={{ color: "var(--color-prospect-text)" }}>
              {c.action}
            </div>
          </>
        );
        const cls = `min-h-[44px] w-[calc(80%-6px)] shrink-0 snap-start rounded-[10px] border bg-surface px-[15px] py-[13px] text-left transition-colors hover:bg-app-bg md:w-auto ${
          c.isActive ? "ring-2 ring-brand" : ""
        }`;
        const style = { borderColor: "var(--color-border)", borderLeft: `3px solid ${c.accent}` };
        if (c.kind === "link") {
          return (
            <Link key={c.key} href={c.href!} className={cls} style={style}>
              {body}
            </Link>
          );
        }
        return (
          <button
            key={c.key}
            onClick={c.kind === "pastDue" ? onPickPastDue : () => onPickQueue(c.key)}
            className={cls}
            style={style}
          >
            {body}
          </button>
        );
      })}
    </div>
  );
}

function Th({
  children,
  width,
  align = "left",
}: {
  children?: React.ReactNode;
  width?: number;
  align?: "left" | "right";
}) {
  return (
    <th
      style={{ width }}
      className={`px-0 py-2.5 text-[12px] font-semibold uppercase tracking-[0.06em] text-text-muted ${
        align === "right" ? "pr-4 text-right" : "pr-3 text-left"
      }`}
    >
      {children}
    </th>
  );
}

function PersonCell({ m, avatarSize = 34 }: { m: RosterMember; avatarSize?: number }) {
  const meta = [
    m.tracks.role.map((r) => r.label).join(" · ") || null,
    m.importedAt ? (m.sourceLabel ? `imported from ${m.sourceLabel}` : `imported ${fmtDate(m.importedAt)}`) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <MemberAvatar initials={m.initials} imageUrl={m.profileImageUrl} size={avatarSize} />
      <div className="min-w-0">
        <Link href={`/dashboard/members/${m.id}`} className="block truncate text-sm font-medium text-text-primary hover:text-brand">
          {m.fullName}
        </Link>
        {meta && <div className="truncate text-[12px] text-text-muted">{meta}</div>}
      </div>
    </div>
  );
}

function WorkQueueStrip({
  queueCounts,
  active,
  onPick,
}: {
  queueCounts: QueueCounts | null;
  active: string;
  onPick: (key: string) => void;
}) {
  // Each card is a saved filter that also arms the matching bulk action — not a
  // statistic.
  //
  // D-3: three of these rendered a literal em-dash and the fourth borrowed
  // `midMigration` from the segment counts, so the one number on screen was not
  // even a count of never-invited people. All four now come from the server,
  // derived from the SAME predicates the filter uses (`QUEUE_CLAUSES`), so a
  // card and the list it opens cannot disagree. The duplicates count runs the
  // same `groupDuplicates` as the duplicates page and counts GROUPS — nine
  // decisions to make, not eighteen rows.
  //
  // Past COUNT_CAP the server sends null and the cards render an em-dash again.
  // That is deliberate: at that scale the honest answer is "not counted here",
  // never a number that is quietly wrong.
  const cards = [
    { key: "neverInvited", label: "never invited", accent: "var(--color-orange-accent)", action: "Send invitations" },
    { key: "blocked", label: "blocked", accent: "#DC2626", action: "Fix contact details" },
    { key: "missingContact", label: "missing contact", accent: "var(--color-warn-text)", action: "Add an address" },
    { key: "duplicates", label: "possible duplicates", accent: "var(--color-brand)", action: "Review duplicates" },
    // B14 — the two cards Julian asked for on 2026-09-22/23: the renewal
    // conversation for this week, and the people on a break who would otherwise
    // vanish into an expired row.
    { key: "renewingSoon", label: "renewing or ending this week", accent: "#15803D", action: "Confirm payment is set" },
    { key: "paused", label: "paused", accent: "var(--color-warn-text)", action: "Check in when they're back" },
  ] as const;

  return (
    // §1j — below md the strip is a 2-card horizontal snap scroller ("Needs
    // you"), not a stacked grid that pushes the roster off the first screen.
    <div
      aria-label="Needs you"
      className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 md:mx-0 md:grid md:snap-none md:grid-cols-3 md:overflow-visible md:px-0 md:pb-0 lg:grid-cols-6"
    >
      {cards.map((c) => {
        const isActive = active === c.key;
        const href = c.key === "duplicates" ? "/dashboard/members/duplicates" : null;
        const body = (
          <>
            <div className="text-[22px] font-semibold leading-none tabular-nums text-text-primary">
              {queueCounts ? Number(queueCounts[c.key as keyof QueueCounts] ?? 0).toLocaleString() : "—"}
            </div>
            <div className="mt-1 text-[12.5px] text-text-primary">{c.label}</div>
            {c.key === "paused" && queueCounts?.pausedNextResume && (
              <div className="text-[12px] text-text-muted">
                next back {new Date(queueCounts.pausedNextResume).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
              </div>
            )}
            <div className="mt-1 text-[12px] font-medium" style={{ color: "var(--color-prospect-text)" }}>
              {c.action} →
            </div>
          </>
        );
        const cls = `min-h-[44px] w-[calc(50%-6px)] shrink-0 snap-start rounded-[10px] border bg-surface px-[15px] py-[13px] text-left transition-colors hover:bg-app-bg md:w-auto ${
          isActive ? "ring-2 ring-brand" : ""
        }`;
        const style = { borderColor: "var(--color-border)", borderLeft: `3px solid ${c.accent}` };
        return href ? (
          <Link key={c.key} href={href} className={cls} style={style}>
            {body}
          </Link>
        ) : (
          <button key={c.key} onClick={() => onPick(c.key)} className={cls} style={style}>
            {body}
          </button>
        );
      })}
    </div>
  );
}

function BulkButton({
  label,
  primary,
  armed,
  disabled,
  busy,
  onClick,
}: {
  label: string;
  primary?: boolean;
  /** B6 — armed by the active work-queue card; gets a ring so the link is visible. */
  armed?: boolean;
  disabled?: boolean;
  busy?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      disabled={disabled || busy}
      onClick={onClick}
      aria-pressed={armed || undefined}
      title={disabled ? "You do not have permission for this action" : armed ? "Armed by the work-queue card you picked" : undefined}
      className={`inline-flex min-h-[44px] items-center rounded-lg px-2.5 text-[12.5px] font-medium transition-colors lg:min-h-[34px] ${
        armed && !disabled ? "ring-2 ring-brand ring-offset-1 " : ""
      }${
        disabled
          ? "cursor-not-allowed border border-app-border bg-surface text-[#9CA3AF]"
          : primary
            ? "bg-brand text-white hover:bg-brand-hover"
            : "border border-app-border bg-surface text-text-primary hover:bg-app-bg"
      }`}
    >
      {busy ? "Working…" : label}
    </button>
  );
}

/**
 * B6 — A–Z jump. Filters to last names starting with the letter (server-side,
 * `?letter=`). One horizontal strip at every width: on phones it scrolls
 * inside itself (44px targets), on desktop it fits in one line.
 */
function AZJump({ active, onPick }: { active: string; onPick: (letter: string | null) => void }) {
  const base =
    "inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md text-[12px] font-medium tabular-nums transition-colors md:min-h-[26px] md:min-w-[24px]";
  return (
    <div
      className="flex items-center gap-1 border-b border-app-border px-4 py-1.5"
      style={{ background: "var(--color-table-chrome)" }}
    >
      <span className="hidden shrink-0 pr-1 text-[12px] font-semibold uppercase tracking-[0.06em] text-text-muted sm:inline">
        Jump
      </span>
      <div role="toolbar" aria-label="Jump to last name" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        <button
          onClick={() => onPick(null)}
          aria-pressed={!active}
          className={`${base} px-2 ${!active ? "bg-brand text-white" : "text-text-muted hover:bg-app-bg hover:text-text-primary"}`}
        >
          All
        </button>
        {AZ_LETTERS.map((l) => {
          const on = active === l;
          return (
            <button
              key={l}
              onClick={() => onPick(on ? null : l)}
              aria-pressed={on}
              aria-label={`Last names starting with ${l}`}
              className={`${base} ${on ? "bg-brand text-white" : "text-text-muted hover:bg-app-bg hover:text-text-primary"}`}
            >
              {l}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PageBtn({
  children,
  disabled,
  onClick,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-app-border bg-surface px-2.5 text-[12.5px] text-text-primary transition-colors hover:bg-app-bg disabled:cursor-not-allowed disabled:opacity-40 lg:min-h-[32px] lg:px-2"
    >
      {children}
    </button>
  );
}

/** 1k states — empty roster vs empty search say different things. */
function EmptyResult({ hasFilters, total, onClear }: { hasFilters: boolean; total: number; onClear: () => void }) {
  if (hasFilters) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
        <div
          className="inline-flex h-14 w-14 items-center justify-center rounded-full"
          style={{ background: "rgba(163,230,53,.12)" }}
        >
          <SearchX className="h-7 w-7" style={{ color: "#5C8C1F" }} />
        </div>
        <p className="text-[15px] font-semibold text-text-primary">No one matches these filters</p>
        <p className="max-w-sm text-[13px] text-text-muted">
          Nothing in the roster matches every filter at once. Clearing one at a time usually finds the person faster than
          clearing them all.
        </p>
        <button onClick={onClear} className="mt-1 rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white">
          Clear filters
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
      <div className="inline-flex h-14 w-14 items-center justify-center rounded-full" style={{ background: "rgba(163,230,53,.12)" }}>
        <Users className="h-7 w-7" style={{ color: "#5C8C1F" }} />
      </div>
      <p className="text-[15px] font-semibold text-text-primary">No members yet</p>
      <p className="max-w-sm text-[13px] text-text-muted">
        Import a roster from your previous system or add one person by hand.{" "}
        <strong className="font-medium text-text-primary">Nobody is charged in AthletixOS until they activate.</strong>
      </p>
      <div className="mt-1 flex flex-wrap justify-center gap-2">
        <Link href="/dashboard/members/migration" className="rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white">
          Import a roster
        </Link>
        <Link href="/dashboard/members?add=1" className="rounded-lg border border-app-border px-3 py-2 text-sm text-text-primary">
          Add one member
        </Link>
      </div>
      {total > 0 && <p className="text-[12px] text-text-muted">({total} hidden by the current view)</p>}
    </div>
  );
}

/**
 * Full-screen sheet below md, panel above. All six legacy selects live here:
 * membership, account setup, and (B6) tag, gender, age and custom field.
 */
function FiltersSheet({
  q,
  facets,
  customFields,
  plansList,
  classesList,
  onClose,
  onApply,
}: {
  q: {
    membership: string;
    setupState: string;
    tag: string;
    gender: string;
    ageMin: string;
    ageMax: string;
    cf: string;
    cfv: string;
    plans: string[];
    attendedClassId: string;
    attendedWithinDays: string;
  };
  facets: { tags: string[]; genders: string[] };
  customFields: CustomField[];
  plansList: { id: string; name: string }[];
  classesList: { id: string; name: string }[];
  onClose: () => void;
  onApply: (patch: Record<string, string | null>) => void;
}) {
  const [membership, setMembership] = useState(q.membership);
  const [setupState, setSetupState] = useState(q.setupState);
  const [tag, setTag] = useState(q.tag);
  const [gender, setGender] = useState(q.gender);
  const [ageMin, setAgeMin] = useState(q.ageMin);
  const [ageMax, setAgeMax] = useState(q.ageMax);
  const [cf, setCf] = useState(q.cf);
  const [cfv, setCfv] = useState(q.cfv);
  // 2026-12-15 — new Part A filters.
  const [plans, setPlans] = useState<string[]>(q.plans);
  const [attendedClassId, setAttendedClassId] = useState(q.attendedClassId);
  const [attendedWithinDays, setAttendedWithinDays] = useState(q.attendedWithinDays);

  useEscapeToClose(onClose);

  const bracketKey =
    AGE_BRACKETS.find(
      (b) => String(b.min ?? "") === ageMin && String(b.max ?? "") === ageMax,
    )?.key ?? "";
  const field = customFields.find((f) => f.id === cf) ?? null;
  const fieldOptions: string[] = (() => {
    if (!field) return [];
    try {
      const o = JSON.parse(field.options || "[]");
      return Array.isArray(o) ? o.map((x) => String(typeof x === "object" && x && "label" in x ? (x as { label: unknown }).label : x)) : [];
    } catch {
      return [];
    }
  })();
  const inputCls =
    "h-11 w-full rounded-lg border border-app-border bg-surface px-3 text-[13px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand md:h-9";

  const clearAll = {
    membership: null,
    setupState: null,
    tag: null,
    gender: null,
    ageMin: null,
    ageMax: null,
    cf: null,
    cfv: null,
    plans: null,
    attendedClassId: null,
    attendedWithinDays: null,
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" {...backdropDismiss(onClose)}>
      <div
        className="max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-surface p-5 sm:max-w-md sm:rounded-[14px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-text-primary">Filters</h2>
          <button onClick={onClose} aria-label="Close" className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-app-bg">
            <X className="h-4 w-4" />
          </button>
        </div>

        <FilterGroup label="Membership" value={membership} onChange={setMembership} options={MEMBERSHIP_FILTERS} />
        <FilterGroup label="Account setup" value={setupState} onChange={setSetupState} options={SETUP_FILTERS} />

        {/* 2026-12-15 — plan multi-select. Scrolls when many plans; empty list
            when the club has none. */}
        {plansList.length > 0 && (
          <div className="mb-4">
            <div className="mb-1.5 text-[12px] font-medium text-text-primary">Membership plan</div>
            <div className="flex max-h-48 flex-col gap-1 overflow-y-auto rounded-lg border border-app-border bg-surface p-1.5">
              {plansList.map((p) => {
                const on = plans.includes(p.id);
                return (
                  <label
                    key={p.id}
                    className="flex min-h-[32px] cursor-pointer items-center gap-2 rounded px-2 py-1 text-[13px] text-text-primary hover:bg-app-bg"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() =>
                        setPlans(on ? plans.filter((x) => x !== p.id) : [...plans, p.id])
                      }
                    />
                    <span className="truncate">{p.name}</span>
                  </label>
                );
              })}
            </div>
            <p className="mt-1 text-[12px] text-text-muted">A member on any of the picked plans survives.</p>
          </div>
        )}

        {/* 2026-12-15 — class-attended filter. The window defaults to the
            last 30 days (the most common "did they show up recently" question);
            "Any time" is still available. */}
        {classesList.length > 0 && (
          <div className="mb-4">
            <label htmlFor="filter-attended-class" className="mb-1.5 block text-[12px] font-medium text-text-primary">
              Class attended
            </label>
            <select
              id="filter-attended-class"
              value={attendedClassId}
              onChange={(e) => setAttendedClassId(e.target.value)}
              className={inputCls}
            >
              <option value="">Any class</option>
              {classesList.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {attendedClassId && (
              <select
                value={attendedWithinDays}
                onChange={(e) => setAttendedWithinDays(e.target.value)}
                aria-label="Attendance window"
                className={`${inputCls} mt-2`}
              >
                <option value="">Any time</option>
                <option value="7">Last 7 days</option>
                <option value="30">Last 30 days</option>
                <option value="90">Last 90 days</option>
                <option value="180">Last 180 days</option>
              </select>
            )}
          </div>
        )}

        <div className="mb-4">
          <label htmlFor="filter-tag" className="mb-1.5 block text-[12px] font-medium text-text-primary">
            Tag
          </label>
          <input
            id="filter-tag"
            list="filter-tag-options"
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            placeholder={facets.tags.length ? `e.g. ${facets.tags.slice(0, 2).join(", ")}` : "Any tag"}
            className={inputCls}
          />
          <datalist id="filter-tag-options">
            {facets.tags.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
          {facets.tags.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {facets.tags.slice(0, 12).map((t) => (
                <FilterChip key={t} active={tag.toLowerCase() === t.toLowerCase()} onClick={() => setTag(tag === t ? "" : t)}>
                  {t}
                </FilterChip>
              ))}
            </div>
          )}
        </div>

        {facets.genders.length > 0 && (
          <FilterGroup
            label="Gender"
            value={gender}
            onChange={setGender}
            options={facets.genders.map((g) => ({ key: g, label: g }))}
          />
        )}

        <div className="mb-4">
          <div className="mb-1.5 text-[12px] font-medium text-text-primary">Age</div>
          <div className="flex flex-wrap gap-1.5">
            {AGE_BRACKETS.map((b) => (
              <FilterChip
                key={b.key}
                active={bracketKey === b.key}
                onClick={() => {
                  if (bracketKey === b.key) {
                    setAgeMin("");
                    setAgeMax("");
                  } else {
                    setAgeMin(b.min == null ? "" : String(b.min));
                    setAgeMax(b.max == null ? "" : String(b.max));
                  }
                }}
              >
                {b.label}
              </FilterChip>
            ))}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={130}
              value={ageMin}
              onChange={(e) => setAgeMin(e.target.value)}
              placeholder="Min"
              aria-label="Minimum age"
              className={inputCls}
            />
            <span className="text-[12px] text-text-muted">to</span>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={130}
              value={ageMax}
              onChange={(e) => setAgeMax(e.target.value)}
              placeholder="Max"
              aria-label="Maximum age"
              className={inputCls}
            />
          </div>
          <p className="mt-1 text-[12px] text-text-muted">People with no date of birth are left out of an age filter.</p>
        </div>

        {customFields.length > 0 && (
          <div className="mb-4">
            <label htmlFor="filter-cf" className="mb-1.5 block text-[12px] font-medium text-text-primary">
              Custom field
            </label>
            <select
              id="filter-cf"
              value={cf}
              onChange={(e) => {
                setCf(e.target.value);
                setCfv("");
              }}
              className={inputCls}
            >
              <option value="">Any</option>
              {customFields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </select>
            {field &&
              (fieldOptions.length > 0 ? (
                <select value={cfv} onChange={(e) => setCfv(e.target.value)} aria-label={`${field.label} value`} className={`${inputCls} mt-2`}>
                  <option value="">Any answer</option>
                  {fieldOptions.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  value={cfv}
                  onChange={(e) => setCfv(e.target.value)}
                  placeholder="Any answer (starts with…)"
                  aria-label={`${field.label} value`}
                  className={`${inputCls} mt-2`}
                />
              ))}
          </div>
        )}

        <div className="mt-5 flex gap-2">
          <button
            onClick={() =>
              onApply({
                membership: membership || null,
                setupState: setupState || null,
                tag: tag.trim() || null,
                gender: gender || null,
                ageMin: ageMin.trim() || null,
                ageMax: ageMax.trim() || null,
                cf: cf || null,
                cfv: cf && cfv.trim() ? cfv.trim() : null,
                plans: plans.length > 0 ? plans.join(",") : null,
                attendedClassId: attendedClassId || null,
                attendedWithinDays:
                  attendedClassId && attendedWithinDays ? attendedWithinDays : null,
              })
            }
            className="min-h-[44px] flex-1 rounded-lg bg-brand text-sm font-medium text-white"
          >
            Apply
          </button>
          <button
            onClick={() => {
              setMembership("");
              setSetupState("");
              setTag("");
              setGender("");
              setAgeMin("");
              setAgeMax("");
              setCf("");
              setCfv("");
              setPlans([]);
              setAttendedClassId("");
              setAttendedWithinDays("");
              onApply(clearAll);
            }}
            className="min-h-[44px] rounded-lg border border-app-border px-4 text-sm text-text-primary"
          >
            Reset
          </button>
        </div>
      </div>
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`min-h-[44px] rounded-lg border px-2.5 text-[12.5px] transition-colors md:min-h-[36px] ${
        active ? "border-brand bg-brand text-white" : "border-app-border text-text-primary hover:bg-app-bg"
      }`}
    >
      {children}
    </button>
  );
}

function FilterGroup({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { key: string; label: string }[];
}) {
  return (
    <div className="mb-4">
      <div className="mb-1.5 text-[12px] font-medium text-text-primary">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => {
          const active = value === o.key;
          return (
            <button
              key={o.key}
              onClick={() => onChange(active ? "" : o.key)}
              className={`min-h-[44px] rounded-lg border px-2.5 text-[12.5px] transition-colors md:min-h-[36px] ${
                active ? "border-brand bg-brand text-white" : "border-app-border text-text-primary hover:bg-app-bg"
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Permission helpers — the resolver names the key, the UI resolves the answer
// ─────────────────────────────────────────────────────────────────────────────

export function permitted(a: NextAction, canEdit: boolean, canBill: boolean): boolean {
  if (!a.permission) return true;
  if (a.permission.startsWith("billing")) return canBill;
  return canEdit;
}

export function roleLabelFor(a: NextAction): string | undefined {
  if (!a.permission) return undefined;
  return a.permission.startsWith("billing") ? "Billing" : "Members";
}
