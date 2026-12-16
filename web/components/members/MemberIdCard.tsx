"use client";

// Slice 2 — the always-visible ID card at the top of a member profile.
// Shown only when lib/memberProfileRedesignFlag says this club is in the
// rollout; on everyone else the existing header is untouched.
//
// Mirrors dev-only/members-profile.html (owner-approved slice-0 mockup),
// with these specific rules:
//   · Family line = parents + siblings ONLY. Coaches never render here.
//   · Coach line  = guardian links whose relationship is a coach/team
//                   label (isCoachRelationship in lib/memberIdCard). Hidden
//                   when there are no coach links on this member.
//   · Paid by     = Member.responsiblePayerUserId. When the live subscription's
//                   actual payer differs, a warning appears with a one-tap
//                   "Switch to Paid-by's card" that sends the member back to
//                   the Billing tab's existing card-swap flow.
//   · Check in    = the next class today. Button hidden when there is none
//                   so it never reads "Check in to … what?".

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Mail,
  Phone,
  CreditCard,
  Users,
} from "lucide-react";

export type MemberIdCardViewPayload = {
  memberId: string;
  firstName: string;
  lastName: string;
  initials: string;
  computedStatus: {
    status: "ACTIVE" | "TRIAL" | "PROSPECT" | "LEAD" | "FORMER" | "PAUSED" | null;
    pastDue: boolean;
    comp: boolean;
  };
  family: Array<{
    memberId: string;
    firstName: string;
    lastName: string;
    isCurrent: boolean;
    isMinor: boolean;
  }>;
  coach: Array<{ userId: string; name: string; relationship: string; teamLabel: string | null }>;
  guardian: { name: string | null; email: string | null; phone: string | null };
  paidBy: { userId: string; name: string } | null;
  charging: {
    payerUserId: string | null;
    payerName: string | null;
    cardBrand: string | null;
    cardLast4: string | null;
  };
  paidByMismatch: boolean;
  readiness: {
    cardOnFile: boolean;
    waiverExpiresAt: string | null;
    waiverExpiringSoon: boolean;
    waiverBlocking: boolean;
    emailVerified: boolean;
  };
  todayClass: { classSessionId: string; startsAt: string; name: string } | null;
};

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

export default function MemberIdCard({
  memberId,
  canBill,
  onFlagResolved,
}: {
  memberId: string;
  canBill: boolean;
  /** 2026-12-16 — the page lifts the flag outcome so slice 3 (tab
   *  consolidation) and slice 4 (sticky summary) can gate on the same
   *  answer without a second round trip. Called once with true/false
   *  once the id-card endpoint has replied. */
  onFlagResolved?: (on: boolean) => void;
}) {
  const [view, setView] = useState<MemberIdCardViewPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [disabled, setDisabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/members/${memberId}/id-card`)
      .then(async (r) => {
        // 403 with { disabled: true } means the flag is off for this club.
        // Render nothing — the existing profile header takes over.
        if (r.status === 403) {
          const d = await r.json().catch(() => ({}));
          if (!cancelled && d?.disabled) {
            setDisabled(true);
            onFlagResolved?.(false);
          }
          return null;
        }
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Failed (${r.status})`);
        return r.json();
      })
      .then((d: MemberIdCardViewPayload | null) => {
        if (!cancelled && d) {
          setView(d);
          onFlagResolved?.(true);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't load the ID card");
      });
    return () => {
      cancelled = true;
    };
    // onFlagResolved may change identity per parent render; only re-run when
    // memberId changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);

  // Feature flag off → render nothing. The existing profile header (which
  // still lives directly below this component in the page) is unchanged.
  if (disabled) return null;

  if (error) {
    // Deliberately low-visibility: the ID card failing shouldn't blow up the
    // rest of the profile. The old header + tabs render below as usual.
    return (
      <div className="rounded-xl border border-app-border bg-surface px-4 py-3 text-[12.5px] text-text-muted">
        ID card unavailable — {error}
      </div>
    );
  }
  if (!view) {
    return (
      <div className="animate-pulse rounded-xl border border-app-border bg-surface px-4 py-3">
        <div className="h-6 w-40 rounded bg-app-bg" />
        <div className="mt-2 h-4 w-72 rounded bg-app-bg" />
      </div>
    );
  }

  const status = view.computedStatus;
  const statusColor = status.status ? STATUS_PILL_COLOR[status.status] : null;

  return (
    <IdCardWithStickySummary view={view} memberId={memberId}>
      {/* Head row: avatar + name + status */}
      <div className="flex items-center gap-3 px-4 pt-4">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-brand text-[18px] font-semibold text-white">
          {view.initials}
        </div>
        <div className="min-w-0">
          <div className="truncate text-[20px] font-semibold text-text-primary">
            {view.firstName} {view.lastName}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {status.status && statusColor && (
              <span
                className="inline-flex items-center rounded-full px-2 py-0.5 text-[12px] font-medium"
                style={{ background: statusColor.bg, color: statusColor.fg }}
              >
                {STATUS_PILL_LABEL[status.status]}
              </span>
            )}
            {status.pastDue && (
              <span
                className="inline-flex items-center rounded-full px-2 py-0.5 text-[12px] font-medium"
                style={{ background: "var(--color-warn-surface)", color: "var(--color-warn-text)" }}
                title="The latest card charge failed; the subscription is still live."
              >
                Past due
              </span>
            )}
            {status.comp && (
              <span
                className="inline-flex items-center rounded-full px-2 py-0.5 text-[12px] font-medium"
                style={{ background: "var(--color-info-surface)", color: "var(--color-info-text)" }}
                title="Deliberate $0 comp — the owner granted this membership."
              >
                Comp
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Family — parents + siblings only. Coaches never render here. */}
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-[13px]">
        <span className="text-[12.5px] text-text-muted">Family:</span>
        {view.family.map((f) => {
          const classNames = f.isCurrent
            ? "inline-flex items-center gap-1 rounded-full bg-brand px-2.5 py-1 text-white"
            : "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-text-primary hover:opacity-80";
          const style = f.isCurrent
            ? undefined
            : { background: "var(--color-chip-surface)" };
          if (f.isCurrent) {
            return (
              <span key={f.memberId} className={classNames} aria-current="page">
                {f.firstName}
              </span>
            );
          }
          return (
            <Link
              key={f.memberId}
              href={`/dashboard/members/${f.memberId}`}
              className={classNames}
              style={style}
              prefetch={false}
            >
              {f.firstName}
            </Link>
          );
        })}
      </div>

      {/* Coach — hidden when there are no coach links. */}
      {view.coach.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-4 pt-2 text-[13px]">
          <span className="text-[12.5px] text-text-muted">Coach:</span>
          {view.coach.map((c) => (
            <span key={c.userId} className="text-text-primary">
              {c.name}
              {c.teamLabel && <span className="ml-1 text-text-muted">· {c.teamLabel}</span>}
              {!c.teamLabel && c.relationship && (
                <span className="ml-1 text-text-muted">· {c.relationship}</span>
              )}
            </span>
          ))}
        </div>
      )}

      {/* Guardian contact */}
      {(view.guardian.name || view.guardian.phone || view.guardian.email) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-2 text-[13px]">
          <span className="text-[12.5px] text-text-muted">Guardian:</span>
          {view.guardian.name && <span className="text-text-primary">{view.guardian.name}</span>}
          {view.guardian.phone && (
            <a
              className="inline-flex items-center gap-1 text-text-primary hover:text-brand"
              href={`tel:${view.guardian.phone.replace(/[^\d+]/g, "")}`}
            >
              <Phone className="h-3.5 w-3.5" />
              <span className="tabular-nums">{view.guardian.phone}</span>
            </a>
          )}
          {view.guardian.email && (
            <a
              className="inline-flex items-center gap-1 text-text-primary hover:text-brand"
              href={`mailto:${view.guardian.email}`}
            >
              <Mail className="h-3.5 w-3.5" />
              <span className="truncate">{view.guardian.email}</span>
            </a>
          )}
        </div>
      )}

      {/* Paid by + card on this subscription */}
      {(view.paidBy || view.charging.cardLast4) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pt-2 text-[13px]">
          <span className="text-[12.5px] text-text-muted">Paid by:</span>
          {view.paidBy ? (
            <span className="text-text-primary">{view.paidBy.name}</span>
          ) : (
            <span className="text-text-muted">Not set</span>
          )}
          {view.charging.cardLast4 && (
            <span className="inline-flex items-center gap-1 text-[12.5px] text-text-muted">
              <CreditCard className="h-3.5 w-3.5" />
              {view.charging.cardBrand ?? "Card"} ·{view.charging.cardLast4}
              {view.charging.payerName && <span>({view.charging.payerName})</span>}
            </span>
          )}
        </div>
      )}

      {/* Mismatch warning — shown only when Paid-by's user differs from the
          live sub's actual payer. Button jumps to the Billing tab's card-
          swap flow (the one place this is already wired). */}
      {view.paidByMismatch && (
        <div className="mx-4 mt-3 flex flex-col gap-2 rounded-lg border px-3 py-2 sm:flex-row sm:items-center"
          style={{ background: "var(--color-warn-surface)", borderColor: "var(--color-warn-text)" }}
        >
          <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: "var(--color-warn-text)" }} />
          <div className="flex-1 text-[12.5px]" style={{ color: "var(--color-warn-text)" }}>
            Billing goes to <strong>{view.charging.payerName ?? "another card"}&apos;s card</strong> but Paid by says{" "}
            <strong>{view.paidBy?.name ?? "someone else"}</strong>.
          </div>
          {canBill && (
            <Link
              href={`/dashboard/members/${memberId}?tab=billing&swap=paidby`}
              className="min-h-[44px] rounded-md px-3 py-2 text-[12.5px] font-medium text-white md:min-h-0"
              style={{ background: "var(--color-warn-text)" }}
            >
              Switch to {view.paidBy?.name ?? "Paid by"}&apos;s card
            </Link>
          )}
        </div>
      )}

      {/* Readiness strip */}
      <div className="mx-4 mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-app-bg px-3 py-2 text-[12.5px]">
        <ReadinessPill
          ok={view.readiness.cardOnFile}
          label={view.readiness.cardOnFile ? "Card ✓" : "Card missing"}
        />
        <ReadinessPill
          ok={!view.readiness.waiverBlocking && !view.readiness.waiverExpiringSoon}
          warn={view.readiness.waiverExpiringSoon}
          bad={view.readiness.waiverBlocking}
          label={
            view.readiness.waiverBlocking
              ? "Waiver blocking"
              : view.readiness.waiverExpiringSoon
                ? "Waiver expires soon"
                : "Waiver ✓"
          }
        />
        <ReadinessPill
          ok={view.readiness.emailVerified}
          label={view.readiness.emailVerified ? "Email ✓" : "Email unverified"}
        />
      </div>

      {/* CTAs */}
      <div className="flex flex-wrap items-center gap-2 px-4 py-4">
        <Link
          href={`/dashboard/communication/email/new?member=${memberId}&group=family`}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-brand px-3 text-[13px] font-medium text-white hover:bg-brand-hover md:min-h-0"
        >
          <Mail className="h-4 w-4" /> Email family
        </Link>
        {view.todayClass && (
          <Link
            href={`/dashboard/attendance?classSession=${view.todayClass.classSessionId}&member=${memberId}`}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-charcoal md:min-h-0"
            style={{ background: "var(--color-lime-accent)" }}
          >
            <Users className="h-4 w-4" /> Check in to {view.todayClass.name}
          </Link>
        )}
        {canBill && (
          <Link
            href={`/dashboard/members/${memberId}?tab=billing&assign=1`}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-app-border bg-surface px-3 text-[13px] font-medium text-text-primary hover:bg-app-bg md:min-h-0"
          >
            Assign
          </Link>
        )}
      </div>
    </IdCardWithStickySummary>
  );
}

/**
 * Slice 4 — the mobile sticky summary. Wraps the whole ID card. When the
 * card scrolls past the top of the viewport (IntersectionObserver), a
 * narrow sticky bar appears at the top with name + status + one primary
 * CTA. Desktop never shows the sticky bar — the full card is small
 * enough to live above the fold.
 */
function IdCardWithStickySummary({
  view,
  memberId,
  children,
}: {
  view: MemberIdCardViewPayload;
  memberId: string;
  children: React.ReactNode;
}) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [scrolledPast, setScrolledPast] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => {
        // Entry.boundingClientRect.bottom < 0 means the whole card is
        // above the viewport, so we show the sticky summary.
        if (entry) setScrolledPast(entry.boundingClientRect.bottom < 0);
      },
      { threshold: 0, rootMargin: "0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const statusLabel = view.computedStatus.status
    ? STATUS_PILL_LABEL[view.computedStatus.status]
    : "Parent";
  const statusColor = view.computedStatus.status
    ? STATUS_PILL_COLOR[view.computedStatus.status]
    : null;

  return (
    <>
      {/* Sticky summary — mobile only. Fixed at the top; room for the
          dashboard top bar is left to the layout's own sticky offset. */}
      {scrolledPast && (
        <div
          className="fixed inset-x-0 top-0 z-30 flex items-center gap-2 border-b border-app-border bg-surface px-4 py-2 shadow-sm md:hidden"
          role="banner"
          aria-label="Member summary"
        >
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand text-[12.5px] font-semibold text-white">
            {view.initials}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] font-semibold text-text-primary">
              {view.firstName} {view.lastName}
            </div>
            {statusColor ? (
              <span
                className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[12px] font-medium"
                style={{ background: statusColor.bg, color: statusColor.fg }}
              >
                {statusLabel}
              </span>
            ) : (
              <span className="text-[12px] text-text-muted">Parent</span>
            )}
          </div>
          {view.todayClass ? (
            <Link
              href={`/dashboard/attendance?classSession=${view.todayClass.classSessionId}&member=${memberId}`}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-md px-2.5 text-[12.5px] font-medium text-charcoal"
              style={{ background: "var(--color-lime-accent)" }}
            >
              <Users className="h-3.5 w-3.5" /> Check in
            </Link>
          ) : (
            <Link
              href={`/dashboard/communication/email/new?member=${memberId}&group=family`}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-md bg-brand px-2.5 text-[12.5px] font-medium text-white"
            >
              <Mail className="h-3.5 w-3.5" /> Email
            </Link>
          )}
        </div>
      )}
      <div ref={cardRef} className="rounded-xl border border-app-border bg-surface shadow-sm">
        {children}
      </div>
    </>
  );
}

function ReadinessPill({
  ok,
  warn,
  bad,
  label,
}: {
  ok: boolean;
  warn?: boolean;
  bad?: boolean;
  label: string;
}) {
  const color = bad
    ? { dot: "var(--color-danger-text)", fg: "var(--color-danger-text)" }
    : warn
      ? { dot: "var(--color-warn-text)", fg: "var(--color-warn-text)" }
      : ok
        ? { dot: "var(--color-success-text)", fg: "var(--color-success-text)" }
        : { dot: "var(--color-text-muted)", fg: "var(--color-text-muted)" };
  return (
    <span className="inline-flex items-center gap-1.5" style={{ color: color.fg }}>
      {ok && !warn && !bad ? (
        <CheckCircle2 className="h-3.5 w-3.5" />
      ) : (
        <span className="inline-block h-2 w-2 rounded-full" style={{ background: color.dot }} />
      )}
      {label}
    </span>
  );
}
