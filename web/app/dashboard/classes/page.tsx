"use client";

import { confirmDialog } from "@/lib/dialogs";
import Link from "next/link";
import { useEffect, useState } from "react";
import { CalendarDays } from "lucide-react";
import PageHeader from "@/components/PageHeader";
import { newEmailHref } from "@/lib/emailRecipientPick";
import { SkeletonList } from "@/components/LoadingSkeleton";
import { todayLocalISO } from "@/lib/datetime";
import { parseOptions, describeDays } from "@/lib/membershipOptions";
import { pricingRowFor } from "@/lib/acceptedPlans";
import ClassDaySheet from "@/components/staff/schedule/ClassDaySheet";
import { currentStaffSummary, nextClassDay } from "@/lib/classStaffUi";
import { addDaysYmd } from "@/lib/classStaff";

// ─── Types ────────────────────────────────────────────────────────────────────

type PricingOption =
  | { type: "member" | "nonmember" | "dropin"; price: number }
  | { type: "membership"; membershipId: string; optionIds?: string[] };

type DayOverride = { dayOfWeek: number; startTime: string; endTime: string };

type RecurringClass = {
  id: string;
  name: string;
  description: string | null;
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  dayOverrides?: DayOverride[];
  capacity: number | null;
  recurrenceStartDate: string;
  recurrenceEndDate: string | null;
  pricingOptions: PricingOption[];
  assignedStaffIds?: string[];
  // New coach scheduling (GET /api/classes): true once the club is switched on.
  // Coaches then come from `currentStaff` and are changed in the class-day sheet.
  switchedOn?: boolean;
  assignmentsStartOn?: string | null;
  currentStaff?: { userId: string; name: string; roleName: string | null; dayOfWeek: number | null }[];
  color?: string | null;
  textColor?: string | null;
  visibility?: string | null;
  active: boolean;
  locationId: string | null;
  location: { name: string } | null;
  _count: { sessions: number };
};

type Location = { id: string; name: string };
type Membership = { id: string; name: string; active: boolean; options?: unknown };
type Staff = { id: string; firstName: string; lastName: string };

type ClassSession = {
  id: string;
  date: string;
  startsAt: string;
  endsAt: string;
  canceled: boolean;
  _count: { attendance: number };
};

function clearClassDeepLinkParams() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.delete("session");
  url.searchParams.delete("edit");
  window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

// ─── Constants ───────────────────────────────────────────────────────────────

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function fmtDays(days: number[]) {
  return [...days].sort().map((d) => DAYS[d]).join(", ");
}

function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  const ampm = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  return `${h12}:${m.toString().padStart(2, "0")} ${ampm}`;
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

// ─── New/Edit Class Modal ─────────────────────────────────────────────────────

// Expanded badge palette — used both here for per-class color and by the
// Events page color picker. Kept in sync between the two files by hand.
const CLASS_COLOR_PRESETS: { name: string; bg: string; fg: string }[] = [
  { name: "Violet", bg: "#6D5DF6", fg: "#ffffff" },
  { name: "Indigo", bg: "#4F46E5", fg: "#ffffff" },
  { name: "Blue",   bg: "#2563EB", fg: "#ffffff" },
  { name: "Teal",   bg: "#0D9488", fg: "#ffffff" },
  { name: "Lime",   bg: "#A3E635", fg: "#1F1F23" },
  { name: "Yellow", bg: "#F59E0B", fg: "#1F1F23" },
  { name: "Orange", bg: "#FF6A00", fg: "#ffffff" },
  { name: "Red",    bg: "#DC2626", fg: "#ffffff" },
  { name: "Pink",   bg: "#DB2777", fg: "#ffffff" },
  { name: "Slate",  bg: "#475569", fg: "#ffffff" },
  { name: "Charcoal", bg: "#1F1F23", fg: "#ffffff" },
];

type FormData = {
  name: string;
  description: string;
  locationId: string;
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  // Map of dayOfWeek -> override times. Days without an entry use the
  // base startTime/endTime. UI lets the owner expand any selected day and
  // set custom times for that day only.
  dayOverrides: Record<number, { startTime: string; endTime: string }>;
  capacity: string;
  recurrenceStartDate: string;
  recurrenceEndDate: string;
  memberPriceEnabled: boolean;
  memberPrice: string;
  nonmemberPriceEnabled: boolean;
  nonmemberPrice: string;
  dropinPriceEnabled: boolean;
  dropinPrice: string;
  allowedMembershipIds: string[];
  /** B7 — per accepted plan: null = every option, else only these option ids. */
  optionSelections: Record<string, string[] | null>;
  assignedStaffIds: string[];
  color: string;
  textColor: string;
  visibility: "PUBLIC" | "MEMBERS_ONLY" | "PRIVATE";
};

const emptyForm = (): FormData => ({
  name: "",
  description: "",
  locationId: "",
  daysOfWeek: [],
  startTime: "18:00",
  endTime: "19:30",
  dayOverrides: {},
  capacity: "",
  recurrenceStartDate: todayLocalISO(),
  recurrenceEndDate: "",
  memberPriceEnabled: false,
  memberPrice: "",
  nonmemberPriceEnabled: false,
  nonmemberPrice: "",
  dropinPriceEnabled: false,
  dropinPrice: "",
  allowedMembershipIds: [],
  optionSelections: {},
  assignedStaffIds: [],
  color: "",
  textColor: "",
  visibility: "MEMBERS_ONLY",
});

function formFromClass(c: RecurringClass): FormData {
  const opts = c.pricingOptions ?? [];
  const member = opts.find((o) => o.type === "member") as ({ price: number } | undefined);
  const nonmember = opts.find((o) => o.type === "nonmember") as ({ price: number } | undefined);
  const dropin = opts.find((o) => o.type === "dropin") as ({ price: number } | undefined);
  return {
    name: c.name,
    description: c.description ?? "",
    locationId: c.locationId ?? "",
    daysOfWeek: c.daysOfWeek ?? [],
    startTime: c.startTime,
    endTime: c.endTime,
    dayOverrides: (c.dayOverrides ?? []).reduce((acc, o) => {
      acc[o.dayOfWeek] = { startTime: o.startTime, endTime: o.endTime };
      return acc;
    }, {} as Record<number, { startTime: string; endTime: string }>),
    capacity: c.capacity?.toString() ?? "",
    recurrenceStartDate: c.recurrenceStartDate.split("T")[0],
    recurrenceEndDate: c.recurrenceEndDate?.split("T")[0] ?? "",
    memberPriceEnabled: !!member,
    memberPrice: member?.price.toString() ?? "",
    nonmemberPriceEnabled: !!nonmember,
    nonmemberPrice: nonmember?.price.toString() ?? "",
    dropinPriceEnabled: !!dropin,
    dropinPrice: dropin?.price.toString() ?? "",
    allowedMembershipIds: opts.filter((o) => o.type === "membership").map((o) => o.membershipId),
    optionSelections: Object.fromEntries(
      opts.flatMap((o) => (o.type === "membership" ? [[o.membershipId, o.optionIds?.length ? o.optionIds : null] as const] : [])),
    ),
    assignedStaffIds: c.assignedStaffIds ?? [],
    color: c.color ?? "",
    textColor: c.textColor ?? "",
    visibility:
      (c.visibility as "PUBLIC" | "MEMBERS_ONLY" | "PRIVATE") ?? "MEMBERS_ONLY",
  };
}

function ClassModal({
  editing,
  locations,
  memberships,
  staffList,
  onSave,
  onClose,
  coachSummary,
  onChangeCoaches,
}: {
  editing: RecurringClass | null;
  locations: Location[];
  memberships: Membership[];
  staffList: Staff[];
  onSave: () => void;
  onClose: () => void;
  /** New coach scheduling, existing class: who coaches it now, in words. null = the checkbox list is used. */
  coachSummary: string | null;
  onChangeCoaches: () => void;
}) {
  const [form, setForm] = useState<FormData>(editing ? formFromClass(editing) : emptyForm());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  function set<K extends keyof FormData>(k: K, v: FormData[K]) {
    setForm((prev) => ({ ...prev, [k]: v }));
  }

  function toggleDay(d: number) {
    set(
      "daysOfWeek",
      form.daysOfWeek.includes(d)
        ? form.daysOfWeek.filter((x) => x !== d)
        : [...form.daysOfWeek, d]
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (form.daysOfWeek.length === 0) { setError("Select at least one day."); return; }
    setSaving(true);
    setError("");

    const pricingOptions: PricingOption[] = [];
    if (form.memberPriceEnabled && form.memberPrice)
      pricingOptions.push({ type: "member", price: parseFloat(form.memberPrice) });
    if (form.nonmemberPriceEnabled && form.nonmemberPrice)
      pricingOptions.push({ type: "nonmember", price: parseFloat(form.nonmemberPrice) });
    if (form.dropinPriceEnabled && form.dropinPrice)
      pricingOptions.push({ type: "dropin", price: parseFloat(form.dropinPrice) });
    for (const membershipId of form.allowedMembershipIds) {
      // B7 — "every option" saves the plain plan row, so options added to the
      // plan later are included; a subset saves optionIds.
      const plan = memberships.find((m) => m.id === membershipId);
      const planOptionIds = parseOptions(plan?.options).map((o) => o.id).filter((x): x is string => !!x);
      const sel = form.optionSelections[membershipId] ?? null;
      if (sel && sel.filter((id) => planOptionIds.includes(id)).length === 0) {
        setSaving(false);
        setError(`Pick at least one ${plan?.name ?? "membership"} option, or untick the plan.`);
        return;
      }
      pricingOptions.push(pricingRowFor(membershipId, sel, planOptionIds));
    }

    // Only send overrides for currently-selected days; drop empty/invalid rows.
    const dayOverrides = Object.entries(form.dayOverrides)
      .filter(([d, t]) => form.daysOfWeek.includes(Number(d)) && t.startTime && t.endTime)
      .map(([d, t]) => ({ dayOfWeek: Number(d), startTime: t.startTime, endTime: t.endTime }));

    const payload = {
      name: form.name,
      description: form.description || null,
      locationId: form.locationId || null,
      daysOfWeek: form.daysOfWeek,
      startTime: form.startTime,
      endTime: form.endTime,
      dayOverrides,
      capacity: form.capacity ? parseInt(form.capacity) : null,
      recurrenceStartDate: form.recurrenceStartDate,
      recurrenceEndDate: form.recurrenceEndDate || null,
      pricingOptions,
      // New coach scheduling: an existing class's coaches are changed in the
      // class-day sheet, never by this form — so the list is not sent.
      ...(coachSummary === null ? { assignedStaffIds: form.assignedStaffIds } : {}),
      color: form.color || null,
      textColor: form.textColor || null,
      visibility: form.visibility,
    };

    const url = editing ? `/api/classes/${editing.id}` : "/api/classes";
    const method = editing ? "PATCH" : "POST";
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      const fieldErrs = d.error?.fieldErrors as Record<string, string[]> | undefined;
      const firstField = fieldErrs ? Object.keys(fieldErrs)[0] : null;
      const firstFieldErr = firstField && fieldErrs ? `${firstField}: ${fieldErrs[firstField][0]}` : null;
      const formErr = d.error?.formErrors?.[0];
      setError(formErr || firstFieldErr || (typeof d.error === "string" ? d.error : null) || "Failed to save class.");
      return;
    }
    onSave();
    onClose();
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4">
      <div className="bg-surface rounded-t-2xl sm:rounded-xl w-full max-w-lg max-h-[90dvh] overflow-y-auto shadow-xl">
        <div className="px-6 py-4 border-b border-app-border flex items-center justify-between">
          <h2 className="font-semibold text-text-primary">{editing ? "Edit Class" : "New Class"}</h2>
          <button onClick={onClose} className="text-text-muted hover:text-text-muted text-xl leading-none">×</button>
        </div>
        <form onSubmit={submit} className="p-6 space-y-5">
          {/* Name */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-1">Class Name *</label>
            <input
              required
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="e.g. Beginner Jiu-Jitsu"
              className="w-full border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            />
          </div>

          {/* Description */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-1">Description</label>
            <textarea
              rows={2}
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              className="w-full border border-app-border rounded-lg px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-brand"
            />
          </div>

          {/* Location */}
          {locations.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-text-primary mb-1">Location</label>
              <select
                value={form.locationId}
                onChange={(e) => set("locationId", e.target.value)}
                className="w-full border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
              >
                <option value="">No location</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
          )}

          {/* Days of week */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-2">Days of Week *</label>
            <div className="flex gap-1.5 flex-wrap">
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((label, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => toggleDay(i)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                    form.daysOfWeek.includes(i)
                      ? "bg-brand text-white border-brand"
                      : "bg-surface text-text-muted border-app-border hover:border-app-border"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Default times (used for any day that doesn't have its own override) */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-1">
              Default times <span className="text-text-muted font-normal">(apply to every selected day unless overridden below)</span>
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                type="time"
                value={form.startTime}
                onChange={(e) => set("startTime", e.target.value)}
                className="w-full border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
              />
              <input
                required
                type="time"
                value={form.endTime}
                onChange={(e) => set("endTime", e.target.value)}
                className="w-full border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
          </div>

          {/* Per-day overrides */}
          {form.daysOfWeek.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-text-primary mb-1">
                Different times for specific days? <span className="text-text-muted font-normal">(optional)</span>
              </label>
              <p className="text-[12px] text-text-muted mb-2">
                Toggle a day to set custom times for just that day. Unset days keep the defaults above.
              </p>
              <div className="space-y-1.5">
                {[...form.daysOfWeek].sort((a, b) => a - b).map((d) => {
                  const dayName = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d];
                  const override = form.dayOverrides[d];
                  const enabled = !!override;
                  return (
                    <div key={d} className="border border-app-border rounded-lg p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-sm text-text-primary">{dayName}</span>
                        <button
                          type="button"
                          onClick={() => {
                            const next = { ...form.dayOverrides };
                            if (enabled) {
                              delete next[d];
                            } else {
                              next[d] = { startTime: form.startTime, endTime: form.endTime };
                            }
                            set("dayOverrides", next);
                          }}
                          className={`text-xs px-2 py-1 rounded-md border ${
                            enabled
                              ? "border-brand text-brand bg-brand/10"
                              : "border-app-border text-text-muted hover:bg-app-bg"
                          }`}
                        >
                          {enabled ? "Custom times" : "Use defaults"}
                        </button>
                      </div>
                      {enabled && (
                        <div className="grid grid-cols-2 gap-2 mt-2">
                          <input
                            type="time"
                            value={override.startTime}
                            onChange={(e) => {
                              const next = { ...form.dayOverrides, [d]: { ...override, startTime: e.target.value } };
                              set("dayOverrides", next);
                            }}
                            className="w-full border border-app-border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
                          />
                          <input
                            type="time"
                            value={override.endTime}
                            onChange={(e) => {
                              const next = { ...form.dayOverrides, [d]: { ...override, endTime: e.target.value } };
                              set("dayOverrides", next);
                            }}
                            className="w-full border border-app-border rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Capacity */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-1">Capacity</label>
            <input
              type="number"
              min="1"
              value={form.capacity}
              onChange={(e) => set("capacity", e.target.value)}
              placeholder="No limit"
              className="w-full border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            />
          </div>

          {/* Recurrence */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-text-primary mb-1">Starts On *</label>
              <input
                required
                type="date"
                value={form.recurrenceStartDate}
                onChange={(e) => set("recurrenceStartDate", e.target.value)}
                className="w-full border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-text-primary mb-1">Ends On</label>
              <input
                type="date"
                value={form.recurrenceEndDate}
                onChange={(e) => set("recurrenceEndDate", e.target.value)}
                placeholder="Ongoing"
                className="w-full border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
              />
              <p className="text-xs text-text-muted mt-1">Leave blank for ongoing</p>
            </div>
          </div>

          {/* Pricing options */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-2">Pricing Options</label>
            <div className="space-y-2">
              {(
                [
                  { key: "memberPriceEnabled" as const, priceKey: "memberPrice" as const, label: "Member Pricing" },
                  { key: "nonmemberPriceEnabled" as const, priceKey: "nonmemberPrice" as const, label: "Non-Member Pricing" },
                  { key: "dropinPriceEnabled" as const, priceKey: "dropinPrice" as const, label: "Drop-In / Per Session" },
                ] as const
              ).map(({ key, priceKey, label }) => (
                <div key={key} className="flex items-center gap-3">
                  <label className="flex items-center gap-2 cursor-pointer min-w-[160px]">
                    <input
                      type="checkbox"
                      checked={form[key]}
                      onChange={(e) => set(key, e.target.checked)}
                      className="rounded"
                    />
                    <span className="text-sm text-text-primary">{label}</span>
                  </label>
                  {form[key] && (
                    <div className="flex items-center gap-1">
                      <span className="text-sm text-text-muted">$</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={form[priceKey]}
                        onChange={(e) => set(priceKey, e.target.value)}
                        placeholder="0.00"
                        className="w-24 border border-app-border rounded px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Accepted memberships */}
          <div className="border-t border-app-border pt-4">
            <label className="block text-xs font-medium text-text-primary mb-1">
              Accepted Memberships / Purchase Options
            </label>
            <p className="text-[12px] text-text-muted mb-2">
              Members on any selected plan can register at no extra cost. Others pay the prices above. For a plan with several options you can include only some of them (e.g. the full membership but not the 2-day one).
            </p>
            {memberships.length === 0 ? (
              <div className="border border-dashed border-app-border rounded-lg p-3 text-xs text-text-muted">
                No active memberships yet.{" "}
                <Link href="/dashboard/memberships" className="text-brand hover:underline">
                  Create a membership →
                </Link>
              </div>
            ) : (
              <div className="border border-app-border rounded-lg p-3 space-y-1.5 max-h-72 overflow-y-auto">
                {memberships.map((m) => {
                  const on = form.allowedMembershipIds.includes(m.id);
                  const planOpts = parseOptions(m.options).filter((o) => !!o.id);
                  const sel = form.optionSelections[m.id] ?? null;
                  const setSel = (next: string[] | null) =>
                    set("optionSelections", { ...form.optionSelections, [m.id]: next });
                  return (
                    <div key={m.id}>
                      <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() => set("allowedMembershipIds", on ? form.allowedMembershipIds.filter((id) => id !== m.id) : [...form.allowedMembershipIds, m.id])}
                        />
                        {m.name}
                        {on && planOpts.length > 1 && (
                          <span className="text-[12px] text-text-muted">
                            · {sel ? `${sel.filter((id) => planOpts.some((o) => o.id === id)).length} of ${planOpts.length} options` : "all options"}
                          </span>
                        )}
                      </label>
                      {/* B7 — which of this plan's options get in. Day limits on an
                          option (e.g. Tue/Thu) still apply on top of this. */}
                      {on && planOpts.length > 1 && (
                        <div className="ml-6 mt-1 mb-1.5 space-y-1">
                          <div className="flex gap-3 text-[12px]">
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input type="radio" name={`opts-${m.id}`} checked={sel === null} onChange={() => setSel(null)} />
                              Every option
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input type="radio" name={`opts-${m.id}`} checked={sel !== null} onChange={() => setSel(planOpts.map((o) => o.id!))} />
                              Only some
                            </label>
                          </div>
                          {sel !== null && planOpts.map((o) => (
                            <label key={o.id} className="flex items-center gap-2 text-[12.5px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={sel.includes(o.id!)}
                                onChange={() => setSel(sel.includes(o.id!) ? sel.filter((x) => x !== o.id) : [...sel, o.id!])}
                              />
                              <span>{o.label}</span>
                              <span className="text-text-muted">${o.price}{o.entitlement.kind === "DAYS" ? ` · ${describeDays(o.entitlement.days)} only` : ""}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {form.allowedMembershipIds.length > 0 && (
              <p className="text-[12px] text-text-muted mt-1">
                {form.allowedMembershipIds.length} membership{form.allowedMembershipIds.length === 1 ? "" : "s"} selected
              </p>
            )}
          </div>

          {coachSummary !== null ? (
            <div>
              <p className="block text-xs font-medium text-text-primary mb-2">Coaches</p>
              <div className="rounded-lg border border-app-border px-3 py-2.5">
                <p className="text-sm text-text-primary">{coachSummary}</p>
                <button
                  type="button"
                  onClick={onChangeCoaches}
                  className="mt-2 inline-flex min-h-[44px] items-center justify-center rounded-lg border border-app-border px-3.5 text-[13px] font-medium text-text-primary hover:bg-app-bg md:min-h-[36px]"
                >
                  Change coaches
                </button>
                <p className="mt-1.5 text-xs text-text-muted">
                  Opens the next class day. There you pick the coaches, their roles, and whether the change is for one day, one weekday, or every class day. It saves on its own — not with this form.
                </p>
              </div>
            </div>
          ) : staffList.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-text-primary mb-2">Assigned staff / coaches</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto">
                {staffList.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 text-sm cursor-pointer border border-app-border rounded-lg px-3 py-2">
                    <input
                      type="checkbox"
                      checked={form.assignedStaffIds.includes(s.id)}
                      onChange={() => set("assignedStaffIds", form.assignedStaffIds.includes(s.id) ? form.assignedStaffIds.filter((id) => id !== s.id) : [...form.assignedStaffIds, s.id])}
                    />
                    {s.firstName} {s.lastName}
                  </label>
                ))}
              </div>
            </div>
          )}

          {/* Calendar color — shows on the unified Calendar so owners can
              eyeball different classes at a glance. Empty = default grey. */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-2">Calendar color</label>
            <div className="flex flex-wrap gap-2">
              {CLASS_COLOR_PRESETS.map((p) => {
                const selected = form.color === p.bg;
                return (
                  <button
                    key={p.name}
                    type="button"
                    onClick={() => { set("color", p.bg); set("textColor", p.fg); }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                      selected ? "border-text-primary ring-2 ring-text-primary/20" : "border-app-border hover:border-text-muted"
                    }`}
                    style={{ background: p.bg, color: p.fg }}
                    title={p.name}
                  >
                    {p.name}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => { set("color", ""); set("textColor", ""); }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                  !form.color ? "border-text-primary ring-2 ring-text-primary/20" : "border-app-border text-text-muted hover:border-text-muted"
                }`}
              >
                Default
              </button>
            </div>
          </div>

          {/* Visibility — controls who sees this class on the member portal
              schedule. PRIVATE = invite/roster only. */}
          <div>
            <label className="block text-xs font-medium text-text-primary mb-2">
              Who can see this class
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {([
                { v: "PUBLIC", title: "Public", desc: "Anyone signed in can see it (members + future public discovery)." },
                { v: "MEMBERS_ONLY", title: "Members only", desc: "Visible to your members on their schedule." },
                { v: "PRIVATE", title: "Private", desc: "Hidden from the member schedule — invite/roster only." },
              ] as const).map((opt) => {
                const selected = form.visibility === opt.v;
                return (
                  <button
                    key={opt.v}
                    type="button"
                    onClick={() => set("visibility", opt.v)}
                    className={`text-left px-3 py-2 rounded-lg border transition ${
                      selected ? "border-brand bg-brand/10" : "border-app-border hover:bg-app-bg"
                    }`}
                  >
                    <p className={`text-xs font-semibold ${selected ? "text-brand" : "text-text-primary"}`}>{opt.title}</p>
                    <p className="text-[12px] text-text-muted mt-0.5">{opt.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {error && <p className="text-red-600 text-sm">{error}</p>}

          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-4 py-2 rounded-lg border border-app-border text-sm text-text-muted hover:bg-app-bg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex-1 px-4 py-2 rounded-lg bg-brand text-white text-sm font-medium hover:bg-brand-hover disabled:opacity-50"
            >
              {saving ? "Saving…" : editing ? "Save Changes" : "Create Class"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Sessions Modal ───────────────────────────────────────────────────────────

function SessionsModal({
  cls,
  onClose,
}: {
  cls: RecurringClass;
  onClose: () => void;
}) {
  const [sessions, setSessions] = useState<ClassSession[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch(`/api/classes/${cls.id}/sessions?upcoming=true&limit=20`)
      .then((r) => r.json())
      .then((d) => { setSessions(d); setLoading(false); })
      .catch(() => setLoading(false));
  }, [cls.id]);

  return (
    <div className="fixed inset-0 bg-black/40 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4">
      <div className="bg-surface rounded-t-2xl sm:rounded-xl w-full max-w-md max-h-[80dvh] overflow-y-auto shadow-xl">
        <div className="px-6 py-4 border-b border-app-border flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-text-primary">{cls.name}</h2>
            <p className="text-xs text-text-muted mt-0.5">
              {fmtDays(cls.daysOfWeek)} · {fmtTime(cls.startTime)}–{fmtTime(cls.endTime)}
            </p>
          </div>
          <button onClick={onClose} className="text-text-muted hover:text-text-muted text-xl leading-none">×</button>
        </div>
        <div className="p-4">
          {loading ? (
            <p className="text-sm text-text-muted text-center py-8">Loading sessions…</p>
          ) : sessions.length === 0 ? (
            <p className="text-sm text-text-muted text-center py-8">No upcoming sessions.</p>
          ) : (
            <div className="space-y-1.5">
              {sessions.map((s) => (
                <Link
                  key={s.id}
                  href={`/dashboard/attendance?session=${s.id}&date=${s.date.split("T")[0]}`}
                  className="flex items-center justify-between px-3 py-2.5 rounded-lg hover:bg-app-bg border border-app-border group"
                >
                  <div>
                    <div className="text-sm font-medium text-text-primary">{fmtDate(s.date)}</div>
                    <div className="text-xs text-text-muted">
                      {fmtTime(s.startsAt.split("T")[1]?.slice(0, 5) || cls.startTime)}–
                      {fmtTime(s.endsAt.split("T")[1]?.slice(0, 5) || cls.endTime)}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-text-muted">
                      {s._count.attendance} checked in
                      {cls.capacity ? ` / ${cls.capacity}` : ""}
                    </span>
                    <span className="text-xs text-text-muted group-hover:text-text-muted">→</span>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
        <div className="px-4 pb-4">
          <Link
            href={`/dashboard/attendance`}
            className="block text-center text-xs text-text-muted hover:text-text-primary"
          >
            Go to Attendance →
          </Link>
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function ClassesPage() {
  const [classes, setClasses] = useState<RecurringClass[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [staffList, setStaffList] = useState<Staff[]>([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<RecurringClass | null>(null);
  const [viewingSessions, setViewingSessions] = useState<RecurringClass | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [occurrenceSuccess, setOccurrenceSuccess] = useState("");
  // New coach scheduling: the class-day sheet, opened over the class editor or the one-day editor.
  const [daySheet, setDaySheet] = useState<{ classId: string; date: string; start?: "edit" } | null>(null);

  /** Re-read the class list without the page-level loading state (a sheet is open on top). */
  async function refreshClasses() {
    const cRes = await fetch("/api/classes");
    if (cRes.ok) setClasses(await cRes.json());
  }
  async function openCoachEditor(cls: RecurringClass) {
    const today = todayLocalISO();
    const from = cls.assignmentsStartOn && cls.assignmentsStartOn > today ? cls.assignmentsStartOn : today;
    let date = nextClassDay(cls.daysOfWeek, from);
    // The coach editor needs a class day that can carry a recurring change: a
    // canceled day has no editor at all and a day that is already over only
    // offers "this day". Step forward to the next class day that is neither
    // (the server says which — it knows the club's clock).
    for (let i = 0; i < 8; i++) {
      const res = await fetch(`/api/classes/${cls.id}/staffing?date=${date}`, { cache: "no-store" }).catch(() => null);
      const d = res && res.ok ? await res.json().catch(() => null) : null;
      if (!d?.day || !(d.day.canceled || d.day.hasEnded)) break;
      const next = nextClassDay(cls.daysOfWeek, addDaysYmd(date, 1));
      if (next === date) break;
      date = next;
    }
    setDaySheet({ classId: cls.id, date, start: "edit" });
  }

  async function load() {
    setLoading(true);
    const cRes = await fetch("/api/classes");
    if (cRes.ok) setClasses(await cRes.json());
    const lRes = await fetch("/api/club/locations").catch(() => null);
    if (lRes && lRes.ok) setLocations(await lRes.json().catch(() => []));
    const mRes = await fetch("/api/memberships").catch(() => null);
    if (mRes && mRes.ok) setMemberships((await mRes.json().catch(() => [])).filter((m: Membership) => m.active));
    const sRes = await fetch("/api/staff?includeOwners=true").catch(() => null);
    if (sRes && sRes.ok) setStaffList(await sRes.json().catch(() => []));
    setLoading(false);
  }

  useEffect(() => { load(); }, []);

  // Calendar day-detail deep links:
  //   ?session=<classSessionId> → opens the per-occurrence session editor
  //                               (DEFAULT — edits just this day).
  //   ?edit=<classId>           → opens the full recurring-class editor
  //                               ("Edit entire series").
  useEffect(() => {
    if (loading) return;
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get("session");
    if (sessionId) {
      setEditingSessionId(sessionId);
      return;
    }
    if (classes.length === 0) return;
    const editId = params.get("edit");
    if (editId) {
      const c = classes.find((x) => x.id === editId);
      if (c) { setEditing(c); setShowModal(true); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  async function deleteClass(id: string) {
    if (!(await confirmDialog("Archive this class? Sessions already generated will remain."))) return;
    await fetch(`/api/classes/${id}`, { method: "DELETE" });
    load();
  }

  const filtered = classes.filter(
    (c) =>
      !search ||
      c.name.toLowerCase().includes(search.toLowerCase()) ||
      (c.location?.name ?? "").toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <PageHeader
        title="Classes"
        description="Manage your recurring classes. Events have their own tab under Classes & Events."
        actions={
          <button
            onClick={() => { setEditing(null); setShowModal(true); }}
            className="px-4 py-2 bg-brand text-white text-sm font-medium rounded-lg hover:bg-brand-hover w-full sm:w-auto"
          >
            + New Class
          </button>
        }
      />

      {occurrenceSuccess && (
        <div className="mb-4 rounded-lg border border-lime-accent/40 bg-lime-accent/15 px-4 py-3 text-sm text-text-primary">
          {occurrenceSuccess}
        </div>
      )}

      {/* Classes */}
      <>
          {/* Search */}
          <div className="mb-4">
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search classes…"
              className="w-72 border border-app-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
            />
          </div>

          {loading ? (
            <div className="text-sm text-text-muted py-16 text-center">Loading classes…</div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-20 border border-dashed border-app-border rounded-xl">
              <div className="mx-auto mb-3 inline-flex h-14 w-14 items-center justify-center rounded-full bg-lime-accent/20 text-charcoal">
                <CalendarDays className="h-7 w-7" strokeWidth={2} />
              </div>
              <p className="text-text-muted font-medium mb-1">
                {search ? "No classes match your search" : "No classes yet"}
              </p>
              {!search && (
                <>
                  <p className="text-text-muted text-sm mb-4">
                    Create recurring weekly classes with automatic session generation.
                  </p>
                  <button
                    onClick={() => { setEditing(null); setShowModal(true); }}
                    className="px-4 py-2 bg-brand text-white text-sm rounded-lg hover:bg-brand-hover"
                  >
                    Create your first class
                  </button>
                </>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto border border-app-border rounded-xl">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-app-bg border-b border-app-border">
                    <th className="text-left px-4 py-3 text-xs font-medium text-text-muted uppercase tracking-wide">Name</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-text-muted uppercase tracking-wide">Schedule</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-text-muted uppercase tracking-wide">Location</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-text-muted uppercase tracking-wide">Capacity</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-text-muted uppercase tracking-wide">Sessions</th>
                    <th className="text-left px-4 py-3 text-xs font-medium text-text-muted uppercase tracking-wide">Status</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-app-border">
                  {filtered.map((cls) => (
                    <tr key={cls.id} className="hover:bg-app-bg transition-colors">
                      <td className="px-4 py-3">
                        <button
                          onClick={() => setViewingSessions(cls)}
                          className="font-medium text-text-primary hover:underline text-left"
                        >
                          {cls.name}
                        </button>
                        {cls.description && (
                          <div className="text-xs text-text-muted truncate max-w-[200px]">{cls.description}</div>
                        )}
                        <div className="text-[12px] text-text-muted mt-0.5">
                          {cls.switchedOn
                            ? `Coaches: ${currentStaffSummary(cls.currentStaff ?? [])}`
                            : cls.assignedStaffIds?.length
                            ? `Staff: ${cls.assignedStaffIds.map((id) => staffList.find((s) => s.id === id)).filter(Boolean).map((s) => `${s!.firstName} ${s!.lastName}`).join(", ")}`
                            : "No staff assigned"}
                        </div>
                        {(cls.pricingOptions || []).filter((o) => o.type === "membership").length > 0 && (
                          <div className="text-[12px] text-text-muted mt-0.5">
                            Options: {(cls.pricingOptions || []).filter((o): o is Extract<PricingOption, { type: "membership" }> => o.type === "membership").map((o) => {
                              const m = memberships.find((x) => x.id === o.membershipId);
                              if (!m) return null;
                              if (!o.optionIds?.length) return m.name;
                              const labels = parseOptions(m.options).filter((x) => x.id && o.optionIds!.includes(x.id)).map((x) => x.label);
                              return `${m.name} (${labels.join(", ") || "no current options"})`;
                            }).filter(Boolean).join(", ")}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-text-muted">
                        <div>{fmtDays(cls.daysOfWeek)}</div>
                        <div className="text-xs text-text-muted">
                          {fmtTime(cls.startTime)}–{fmtTime(cls.endTime)}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-text-muted">{cls.location?.name ?? "—"}</td>
                      <td className="px-4 py-3 text-text-muted">{cls.capacity ?? "No limit"}</td>
                      <td className="px-4 py-3">
                        <button
                          onClick={() => setViewingSessions(cls)}
                          className="text-text-muted hover:text-text-primary underline-offset-2 hover:underline"
                        >
                          {cls._count.sessions} upcoming
                        </button>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            cls.active
                              ? "bg-lime-accent text-text-primary"
                              : "bg-app-bg text-text-muted"
                          }`}
                        >
                          {cls.active ? "Active" : "Inactive"}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2 justify-end">
                          <Link
                            href={newEmailHref({ kind: "class", classId: cls.id })}
                            title={`Email the people who come to ${cls.name}`}
                            className="text-xs text-text-muted hover:text-text-primary px-2 py-1 rounded hover:bg-app-bg"
                          >
                            Email
                          </Link>
                          <button
                            onClick={() => setViewingSessions(cls)}
                            className="text-xs text-text-muted hover:text-text-primary px-2 py-1 rounded hover:bg-app-bg"
                          >
                            Sessions
                          </button>
                          <button
                            onClick={() => { setEditing(cls); setShowModal(true); }}
                            className="text-xs text-text-muted hover:text-text-primary px-2 py-1 rounded hover:bg-app-bg"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => deleteClass(cls.id)}
                            className="text-xs text-red-400 hover:text-red-600 px-2 py-1 rounded hover:bg-red-50"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>

      {/* Modals */}
      {showModal && (
        <ClassModal
          editing={editing}
          locations={locations}
          memberships={memberships}
          staffList={staffList}
          onSave={load}
          onClose={() => { setShowModal(false); setEditing(null); }}
          coachSummary={(() => {
            if (!editing?.switchedOn) return null;
            const fresh = classes.find((c) => c.id === editing.id) ?? editing;
            return currentStaffSummary(fresh.currentStaff ?? []);
          })()}
          onChangeCoaches={() => editing && openCoachEditor(editing)}
        />
      )}
      {viewingSessions && (
        <SessionsModal cls={viewingSessions} onClose={() => setViewingSessions(null)} />
      )}
      {editingSessionId && (
        <SessionEditModal
          sessionId={editingSessionId}
          classes={classes}
          staffList={staffList}
          onClose={() => {
            clearClassDeepLinkParams();
            setEditingSessionId(null);
          }}
          onSaved={async () => {
            clearClassDeepLinkParams();
            setEditingSessionId(null);
            setOccurrenceSuccess("Class occurrence saved.");
            await load();
            window.setTimeout(() => setOccurrenceSuccess(""), 4000);
          }}
          onEditSeries={(cls) => {
            clearClassDeepLinkParams();
            setEditingSessionId(null);
            setEditing(cls);
            setShowModal(true);
          }}
          onOpenDay={(classId, date) => setDaySheet({ classId, date })}
        />
      )}
      {daySheet && (
        <ClassDaySheet
          key={`${daySheet.classId}:${daySheet.date}:${daySheet.start ?? ""}`}
          classId={daySheet.classId}
          date={daySheet.date}
          start={daySheet.start}
          staffOptions={staffList.length > 0 ? staffList.map((s) => ({ id: s.id, name: `${s.firstName} ${s.lastName}`.trim() })) : undefined}
          onClose={() => setDaySheet(null)}
          onChanged={() => { refreshClasses(); }}
        />
      )}
    </div>
  );
}

// ── Per-occurrence class session editor ─────────────────────────────────────
// Default click-from-calendar behavior — edits a single ClassSession (start/
// end time, canceled flag, one-off note, substitute staff). Marks the row
// `overridden=true` server-side so series regeneration preserves it.
function SessionEditModal({
  sessionId,
  classes,
  staffList,
  onClose,
  onSaved,
  onEditSeries,
  onOpenDay,
}: {
  sessionId: string;
  classes: RecurringClass[];
  staffList: Staff[];
  onClose: () => void;
  onSaved: () => void | Promise<void>;
  onEditSeries: (cls: RecurringClass) => void;
  /** New coach scheduling: open the class-day sheet for this class day. */
  onOpenDay: (classId: string, date: string) => void;
}) {
  type Sess = {
    id: string;
    classId: string;
    date: string;
    startsAt: string;
    endsAt: string;
    canceled: boolean;
    staffOverride: string[] | null;
    note: string | null;
    capacity?: number | null;
    classCapacity?: number | null;
  };
  const [dayLimit, setDayLimit] = useState("");
  const [s, setS] = useState<Sess | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [canceled, setCanceled] = useState(false);
  const [note, setNote] = useState("");
  const [override, setOverride] = useState<string[]>([]);
  const [useOverride, setUseOverride] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      // No GET-by-id endpoint; pull each class's session list and locate ours.
      for (const cls of classes) {
        const res = await fetch(`/api/classes/${cls.id}/sessions?upcoming=false&limit=60`);
        if (!res.ok) continue;
        const list: Sess[] = await res.json();
        const found = list.find((x) => x.id === sessionId);
        if (found && active) {
          setS(found);
          const dt = (iso: string) => {
            const d = new Date(iso);
            const hh = String(d.getUTCHours()).padStart(2, "0");
            const mm = String(d.getUTCMinutes()).padStart(2, "0");
            return `${hh}:${mm}`;
          };
          setStartTime(dt(found.startsAt));
          setEndTime(dt(found.endsAt));
          setCanceled(found.canceled);
          setNote(found.note ?? "");
          setDayLimit(found.capacity != null ? String(found.capacity) : "");
          if (Array.isArray(found.staffOverride)) {
            setOverride(found.staffOverride);
            setUseOverride(true);
          }
          break;
        }
      }
      if (active) setLoading(false);
    })();
    return () => { active = false; };
    // The class list is re-read while this is open (a coach change in the sheet on top);
    // the day being edited is found once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const parentClass = s ? classes.find((c) => c.id === s.classId) : null;
  // New coach scheduling owns this class day (on/after the club's start date):
  // coaches and canceling are done in the class-day sheet, not here.
  const dayYmd = s ? s.date.slice(0, 10) : "";
  const newScheduling = !!s && !!parentClass?.switchedOn && !!parentClass.assignmentsStartOn && dayYmd >= parentClass.assignmentsStartOn;

  async function save() {
    if (!s) return;
    setSaving(true); setError("");
    const res = await fetch(`/api/classes/${s.classId}/sessions/${s.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        startTime,
        endTime,
        note: note || null,
        capacity: dayLimit.trim() ? Math.max(1, parseInt(dayLimit, 10) || 0) || null : null,
        // New coach scheduling: coaches and canceling are not written from this form.
        ...(newScheduling ? {} : { canceled, staffOverride: useOverride ? override : null }),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setError(typeof d.error === "string" ? d.error : "Save failed");
      return;
    }
    await onSaved();
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
      <div className="bg-surface rounded-t-2xl sm:rounded-xl w-full max-w-lg max-h-[90dvh] overflow-y-auto">
        <div className="px-6 py-4 border-b border-app-border flex items-center justify-between sticky top-0 bg-surface">
          <div>
            <h2 className="text-lg font-semibold text-text-primary">
              Edit this class occurrence
            </h2>
            <p className="text-xs text-text-muted">
              Changes apply to this day only. The recurring schedule is untouched.
            </p>
          </div>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary text-xl leading-none">×</button>
        </div>

        {loading ? (
          <div className="bg-white rounded-xl border border-app-border"><SkeletonList rows={3} /></div>
        ) : !s ? (
          <div className="p-6 text-sm text-red-600">Session not found.</div>
        ) : (
          <div className="p-6 space-y-4">
            <div className="text-sm text-text-primary">
              <strong>{parentClass?.name ?? "Class"}</strong>
              <span className="text-text-muted">
                {" "} · {new Date(s.startsAt).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-text-primary mb-1">Start</label>
                <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)}
                  className="w-full px-3 py-2 border border-app-border rounded-lg text-sm" />
              </div>
              <div>
                <label className="block text-xs font-medium text-text-primary mb-1">End</label>
                <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)}
                  className="w-full px-3 py-2 border border-app-border rounded-lg text-sm" />
              </div>
            </div>

            {newScheduling && (
              <div className="rounded-lg border border-app-border px-3 py-2.5">
                <p className="text-sm text-text-primary">Coaches, call-outs and canceling for this day are in one place.</p>
                <button
                  type="button"
                  onClick={() => onOpenDay(s.classId, dayYmd)}
                  className="mt-2 inline-flex min-h-[44px] items-center justify-center rounded-lg border border-app-border px-3.5 text-[13px] font-medium text-text-primary hover:bg-app-bg md:min-h-[36px]"
                >
                  Open this class day
                </button>
                <p className="mt-1.5 text-xs text-text-muted">Changes made there save on their own — this form only saves the time and the note.</p>
              </div>
            )}

            <label className={newScheduling ? "hidden" : "flex items-center gap-2 text-sm text-text-primary"}>
              <input type="checkbox" checked={canceled} onChange={(e) => setCanceled(e.target.checked)} />
              Cancel this occurrence
            </label>

            <div className={newScheduling ? "hidden" : undefined}>
              <label className="flex items-center gap-2 text-sm text-text-primary mb-2">
                <input type="checkbox" checked={useOverride} onChange={(e) => setUseOverride(e.target.checked)} />
                Substitute staff for this day
              </label>
              {useOverride && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-36 overflow-y-auto">
                  {staffList.map((sf) => (
                    <label key={sf.id} className="flex items-center gap-2 text-sm border border-app-border rounded-lg px-2 py-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={override.includes(sf.id)}
                        onChange={() =>
                          setOverride((cur) =>
                            cur.includes(sf.id) ? cur.filter((x) => x !== sf.id) : [...cur, sf.id],
                          )
                        }
                      />
                      {sf.firstName} {sf.lastName}
                    </label>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-text-primary mb-1" htmlFor="day-limit">Limit for this day only</label>
              <input
                id="day-limit"
                type="number"
                min={1}
                inputMode="numeric"
                value={dayLimit}
                onChange={(e) => setDayLimit(e.target.value)}
                placeholder={parentClass?.capacity ? `Class limit: ${parentClass.capacity}` : "No limit"}
                className="w-full px-3 py-2 border border-app-border rounded-lg text-sm"
              />
              <p className="mt-1 text-xs text-text-muted">Leave empty to use the class&apos;s own limit. When this day is full, members see &quot;Full&quot; and can&apos;t book it; staff can still add someone.</p>
            </div>

            <div>
              <label className="block text-xs font-medium text-text-primary mb-1">One-off note (visible to coaches)</label>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3}
                className="w-full px-3 py-2 border border-app-border rounded-lg text-sm" />
            </div>

            {error && <p className="text-sm text-red-600">{error}</p>}

            <div className="flex flex-wrap items-center gap-2 pt-2">
              {parentClass && (
                <button
                  type="button"
                  onClick={() => onEditSeries(parentClass)}
                  className="text-xs text-text-muted hover:text-text-primary px-3 py-2 rounded-lg border border-app-border"
                >
                  Edit entire series →
                </button>
              )}
              <div className="flex-1" />
              <button onClick={onClose}
                className="px-4 py-2 border border-app-border text-text-primary rounded-lg text-sm hover:bg-app-bg">
                Cancel
              </button>
              <button onClick={save} disabled={saving}
                className="px-4 py-2 bg-brand text-white rounded-lg text-sm font-medium hover:bg-brand-hover disabled:opacity-50">
                {saving ? "Saving…" : "Save this occurrence"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
