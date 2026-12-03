"use client";

// "Who gets this" — step one of New email.
//
// The sender picks a GROUP (an event's registrants, a class, a plan, a
// saved audience, everyone, or hand-picked people). The server resolves
// it (POST /api/emails/recipients) with the same code the send uses, so
// the live count, "View list" and the skipped reasons are exactly what
// will happen.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, Dumbbell, BadgeCheck, Users, Globe2, UserPlus, Search, X, Loader2, ListChecks, Save } from "lucide-react";
import Sheet from "@/components/Sheet";
import {
  CLASS_BASIS_LABEL,
  EVENT_STATUS_LABEL,
  EVERYONE_LABEL,
  PLAN_STANDING_LABEL,
  ENDING_SOON_DAYS,
  type ClassBasis,
  type EventStatusPick,
  type EveryoneGroup,
  type PickKind,
  type PlanStanding,
  type RecipientPick,
} from "@/lib/emailRecipientPick";

interface Options {
  restricted: boolean;
  canEmailEveryone: boolean;
  canSaveAudience: boolean;
  events: { id: string; name: string; startsAt: string }[];
  classes: { id: string; name: string }[];
  plans: { id: string; name: string }[];
  audiences: { id: string; name: string; estimatedCount: number | null }[];
}

export interface RecipientSummary {
  label: string;
  count: number;
}

interface Resolution {
  label: string;
  count: number;
  counts: { send: number; unsubscribed: number; noEmail: number; duplicate: number; invalid: number };
  droppedByAudience: number;
  skipped: { name: string; email: string | null; reasonLabel: string }[];
  recipients?: { name: string; email: string; kind: string }[];
}

const KINDS: { kind: PickKind; label: string; icon: typeof Users }[] = [
  { kind: "event", label: "Event", icon: CalendarDays },
  { kind: "class", label: "Class", icon: Dumbbell },
  { kind: "membership", label: "Membership", icon: BadgeCheck },
  { kind: "audience", label: "Saved audience", icon: ListChecks },
  { kind: "everyone", label: "Everyone", icon: Globe2 },
  { kind: "people", label: "Individual people", icon: UserPlus },
];

const field = "w-full px-3 py-2 border border-app-border rounded-lg text-sm bg-surface focus:outline-none focus:ring-2 focus:ring-brand";

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export default function RecipientPicker({
  pick,
  mode,
  onChange,
  onSummary,
}: {
  pick: RecipientPick | null;
  mode?: string;
  onChange: (pick: RecipientPick | null) => void;
  onSummary: (summary: RecipientSummary | null) => void;
}) {
  const [options, setOptions] = useState<Options | null>(null);
  const [optionsErr, setOptionsErr] = useState<string | null>(null);
  const [kind, setKind] = useState<PickKind>(pick?.kind ?? "event");

  useEffect(() => {
    let alive = true;
    fetch("/api/emails/recipients/options")
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) setOptionsErr(typeof body?.error === "string" ? body.error : "Could not load your events, classes and plans.");
        else setOptions(body as Options);
      })
      .catch(() => alive && setOptionsErr("Could not load your events, classes and plans."));
    return () => { alive = false; };
  }, []);

  useEffect(() => { if (pick) setKind(pick.kind); }, [pick]);

  // ── Live count ──────────────────────────────────────────────────────
  const [res, setRes] = useState<Resolution | null>(null);
  const [resErr, setResErr] = useState<string | null>(null);
  const [counting, setCounting] = useState(false);
  const pickKey = JSON.stringify(pick);
  const onSummaryRef = useRef(onSummary);
  onSummaryRef.current = onSummary;

  useEffect(() => {
    if (!pick) { setRes(null); setResErr(null); onSummaryRef.current(null); return; }
    let alive = true;
    setCounting(true);
    const t = setTimeout(async () => {
      try {
        const r = await fetch("/api/emails/recipients", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pick, mode }),
        });
        const body = await r.json().catch(() => ({}));
        if (!alive) return;
        if (!r.ok) {
          setRes(null);
          setResErr(typeof body?.error === "string" ? body.error : "Could not count recipients.");
          onSummaryRef.current(null);
        } else {
          setResErr(null);
          setRes(body as Resolution);
          onSummaryRef.current({ label: body.label, count: body.count });
        }
      } catch {
        if (alive) { setResErr("Could not count recipients — check your connection."); onSummaryRef.current(null); }
      } finally {
        if (alive) setCounting(false);
      }
    }, 350);
    return () => { alive = false; clearTimeout(t); };
  }, [pickKey, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Switching kind starts a sensible default pick ───────────────────
  const chooseKind = (k: PickKind) => {
    setKind(k);
    if (pick?.kind === k) return;
    if (k === "event" && options?.events.length) {
      const upcoming = options.events.find((e) => new Date(e.startsAt).getTime() >= Date.now()) ?? options.events[options.events.length - 1];
      onChange({ kind: "event", eventId: upcoming.id, status: "all" });
    } else if (k === "class" && options?.classes.length) {
      onChange({ kind: "class", classId: options.classes[0].id, basis: "regulars", days: 30 });
    } else if (k === "audience" && options?.audiences.length) {
      onChange({ kind: "audience", audienceId: options.audiences[0].id });
    } else if (k === "everyone" && options?.canEmailEveryone) {
      onChange({ kind: "everyone", group: "members" });
    } else {
      onChange(null);
    }
  };

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Who gets this" className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
        {KINDS.map(({ kind: k, label, icon: Icon }) => (
          <button
            key={k}
            role="tab"
            type="button"
            aria-selected={kind === k}
            onClick={() => chooseKind(k)}
            className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-sm font-medium ${
              kind === k ? "bg-charcoal text-white border-charcoal" : "bg-surface text-text-primary border-app-border hover:bg-app-bg"
            }`}
          >
            <Icon className="h-4 w-4" strokeWidth={2} /> {label}
          </button>
        ))}
      </div>

      {optionsErr && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{optionsErr}</p>}

      <div className="bg-surface border border-app-border rounded-xl p-4">
        {!options && !optionsErr ? (
          <p className="text-sm text-text-muted flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        ) : options ? (
          <KindControls kind={kind} pick={pick} options={options} onChange={onChange} />
        ) : null}
      </div>

      <SummaryPanel pick={pick} mode={mode} res={res} err={resErr} counting={counting} canSave={!!options?.canSaveAudience} />
    </div>
  );
}

function KindControls({ kind, pick, options, onChange }: {
  kind: PickKind; pick: RecipientPick | null; options: Options; onChange: (p: RecipientPick | null) => void;
}) {
  if (kind === "event") {
    const p = pick?.kind === "event" ? pick : null;
    if (!options.events.length) return <Empty text={options.restricted ? "You aren't on staff for any recent or upcoming events." : "No recent or upcoming events."} />;
    return (
      <div className="space-y-3">
        <label className="block">
          <span className="block text-sm font-medium text-text-primary mb-1">Event</span>
          <select className={field} value={p?.eventId ?? ""} onChange={(e) => onChange({ kind: "event", eventId: e.target.value, status: p?.status ?? "all" })}>
            {!p && <option value="">Choose an event…</option>}
            {options.events.map((e) => <option key={e.id} value={e.id}>{e.name} · {shortDate(e.startsAt)}</option>)}
          </select>
        </label>
        <Segmented<EventStatusPick>
          label="Who"
          value={p?.status ?? "all"}
          disabled={!p}
          options={(["all", "paid", "unpaid"] as const).map((s) => ({ value: s, label: EVENT_STATUS_LABEL[s] }))}
          onChange={(s) => p && onChange({ ...p, status: s })}
        />
        <p className="text-xs text-text-muted">Includes guests who registered without a profile. Cancelled registrations are left out.</p>
      </div>
    );
  }

  if (kind === "class") {
    const p = pick?.kind === "class" ? pick : null;
    if (!options.classes.length) return <Empty text={options.restricted ? "You aren't assigned to any classes." : "No classes yet."} />;
    return (
      <div className="space-y-3">
        <label className="block">
          <span className="block text-sm font-medium text-text-primary mb-1">Class</span>
          <select className={field} value={p?.classId ?? ""} onChange={(e) => onChange({ kind: "class", classId: e.target.value, basis: p?.basis ?? "regulars", days: p?.days ?? 30 })}>
            {!p && <option value="">Choose a class…</option>}
            {options.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <Segmented<ClassBasis>
          label="Who"
          value={p?.basis ?? "regulars"}
          disabled={!p}
          options={(["regulars", "recent"] as const).map((b) => ({ value: b, label: CLASS_BASIS_LABEL[b] }))}
          onChange={(b) => p && onChange({ ...p, basis: b })}
        />
        {p?.basis === "recent" ? (
          <label className="flex items-center gap-2 text-sm text-text-primary">
            Came in the last
            <input
              type="number" min={1} max={365} inputMode="numeric"
              value={p.days}
              onChange={(e) => {
                const n = Math.round(Number(e.target.value));
                if (Number.isFinite(n) && n >= 1 && n <= 365) onChange({ ...p, days: n });
              }}
              className="w-20 px-2 py-1.5 border border-app-border rounded-lg text-sm bg-surface"
            />
            days
          </label>
        ) : (
          <p className="text-xs text-text-muted">Anyone booked on an upcoming session, or who came in the last 60 days.</p>
        )}
      </div>
    );
  }

  if (kind === "membership") {
    const p = pick?.kind === "membership" ? pick : null;
    if (!options.plans.length) return <Empty text="No membership plans yet." />;
    const ids = new Set(p?.membershipIds ?? []);
    const standings = new Set<PlanStanding>(p?.standings ?? ["active"]);
    const update = (nextIds: Set<string>, nextSt: Set<PlanStanding>) => {
      if (nextIds.size === 0) { onChange(null); return; }
      onChange({ kind: "membership", membershipIds: Array.from(nextIds).sort(), standings: nextSt.size ? Array.from(nextSt) : ["active"] });
    };
    return (
      <div className="space-y-4">
        <fieldset>
          <legend className="text-sm font-medium text-text-primary mb-1.5">Plans</legend>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-60 overflow-y-auto">
            {options.plans.map((pl) => (
              <label key={pl.id} className="flex items-center gap-2 text-sm text-text-primary px-2 py-1.5 rounded-lg hover:bg-app-bg">
                <input type="checkbox" checked={ids.has(pl.id)} onChange={(e) => {
                  const next = new Set(ids);
                  if (e.target.checked) next.add(pl.id); else next.delete(pl.id);
                  update(next, standings);
                }} />
                {pl.name}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-sm font-medium text-text-primary mb-1.5">Standing</legend>
          <div className="flex flex-wrap gap-3">
            {(["active", "ending_soon", "past_due"] as const).map((s) => (
              <label key={s} className="flex items-center gap-2 text-sm text-text-primary">
                <input type="checkbox" checked={standings.has(s)} disabled={!p} onChange={(e) => {
                  const next = new Set(standings);
                  if (e.target.checked) next.add(s); else next.delete(s);
                  update(ids, next);
                }} />
                {PLAN_STANDING_LABEL[s]}{s === "ending_soon" ? ` (next ${ENDING_SOON_DAYS} days)` : ""}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
    );
  }

  if (kind === "audience") {
    const p = pick?.kind === "audience" ? pick : null;
    if (!options.audiences.length) return <Empty text="No saved audiences yet. Any pick here can be saved as one." />;
    return (
      <label className="block">
        <span className="block text-sm font-medium text-text-primary mb-1">Audience</span>
        <select className={field} value={p?.audienceId ?? ""} onChange={(e) => onChange({ kind: "audience", audienceId: e.target.value })}>
          {!p && <option value="">Choose an audience…</option>}
          {options.audiences.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
    );
  }

  if (kind === "everyone") {
    const p = pick?.kind === "everyone" ? pick : null;
    if (!options.canEmailEveryone) {
      return <Empty text="Emailing the whole club needs the “Send to any member” permission. Ask an owner to turn it on in Settings → Staff." />;
    }
    return (
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        {(["members", "parents", "staff"] as const).map((g: EveryoneGroup) => (
          <button
            key={g}
            type="button"
            onClick={() => onChange({ kind: "everyone", group: g })}
            aria-pressed={p?.group === g}
            className={`text-left px-3 py-3 rounded-lg border text-sm ${p?.group === g ? "border-brand bg-brand/5 text-text-primary font-medium" : "border-app-border hover:bg-app-bg text-text-primary"}`}
          >
            {EVERYONE_LABEL[g]}
          </button>
        ))}
      </div>
    );
  }

  return <PeoplePicker pick={pick?.kind === "people" ? pick : null} onChange={onChange} />;
}

function PeoplePicker({ pick, onChange }: { pick: Extract<RecipientPick, { kind: "people" }> | null; onChange: (p: RecipientPick | null) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ id: string; name: string; email: string | null }[]>([]);
  const [searching, setSearching] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const ids = useMemo(() => pick?.memberIds ?? [], [pick]);

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setResults([]); return; }
    let alive = true;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const r = await fetch(`/api/emails/recipients/options?q=${encodeURIComponent(term)}`);
        const body = await r.json().catch(() => ({}));
        if (alive) setResults(Array.isArray(body?.people) ? body.people : []);
      } finally {
        if (alive) setSearching(false);
      }
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);

  const add = (p: { id: string; name: string }) => {
    setNames((n) => ({ ...n, [p.id]: p.name }));
    if (!ids.includes(p.id)) onChange({ kind: "people", memberIds: [...ids, p.id].sort() });
    setQ("");
  };
  const remove = (id: string) => {
    const next = ids.filter((x) => x !== id);
    onChange(next.length ? { kind: "people", memberIds: next } : null);
  };
  const named = ids.filter((id) => names[id]);
  const unnamed = ids.length - named.length;

  return (
    <div className="space-y-3">
      <label className="block relative">
        <span className="sr-only">Search people</span>
        <Search className="h-4 w-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
        <input className={`${field} pl-9`} placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} />
      </label>
      {q.trim().length >= 2 && (
        <ul className="border border-app-border rounded-lg divide-y divide-app-border max-h-60 overflow-y-auto">
          {searching && results.length === 0 ? (
            <li className="px-3 py-2 text-sm text-text-muted">Searching…</li>
          ) : results.length === 0 ? (
            <li className="px-3 py-2 text-sm text-text-muted">Nobody matches “{q.trim()}”.</li>
          ) : results.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => add(r)} disabled={ids.includes(r.id)} className="w-full text-left px-3 py-2 hover:bg-app-bg disabled:opacity-50">
                <span className="block text-sm text-text-primary">{r.name}</span>
                <span className="block text-xs text-text-muted">{r.email ?? "No email on file"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {ids.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {named.map((id) => (
            <span key={id} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-app-bg border border-app-border text-sm text-text-primary">
              {names[id]}
              <button type="button" aria-label={`Remove ${names[id]}`} onClick={() => remove(id)} className="p-0.5 text-text-muted hover:text-text-primary"><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
          {unnamed > 0 && (
            <span className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-app-bg border border-app-border text-sm text-text-primary">
              {named.length ? `+ ${unnamed} more` : `${unnamed} ${unnamed === 1 ? "person" : "people"} picked`}
              <button type="button" onClick={() => {
                const keep = ids.filter((id) => names[id]);
                onChange(keep.length ? { kind: "people", memberIds: keep } : null);
              }} className="text-xs text-brand hover:underline">Clear</button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function SummaryPanel({ pick, mode, res, err, counting, canSave }: {
  pick: RecipientPick | null; mode?: string; res: Resolution | null; err: string | null; counting: boolean; canSave: boolean;
}) {
  const [listOpen, setListOpen] = useState(false);
  const [list, setList] = useState<Resolution | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { setSaveMsg(null); setSaveOpen(false); }, [pick]);

  const openList = useCallback(async () => {
    setListOpen(true);
    setList(null);
    setListErr(null);
    try {
      const r = await fetch("/api/emails/recipients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pick, mode, list: true }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) setListErr(typeof body?.error === "string" ? body.error : "Could not load the list.");
      else setList(body as Resolution);
    } catch {
      setListErr("Could not load the list — check your connection.");
    }
  }, [pick, mode]);

  const save = async () => {
    if (!saveName.trim()) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const r = await fetch("/api/emails/recipients/save-audience", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pick, name: saveName.trim() }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) setSaveMsg({ ok: false, text: typeof body?.error === "string" ? body.error : "Could not save the audience." });
      else { setSaveMsg({ ok: true, text: `Saved as “${body.name}”.` }); setSaveOpen(false); setSaveName(""); }
    } catch {
      setSaveMsg({ ok: false, text: "Could not save — check your connection." });
    } finally {
      setSaving(false);
    }
  };

  if (!pick) {
    return <div className="rounded-xl border border-dashed border-app-border px-4 py-3 text-sm text-text-muted">Choose who should get this email.</div>;
  }

  const c = res?.counts;
  const skippedParts = c ? [
    c.unsubscribed ? `${c.unsubscribed} unsubscribed` : null,
    c.noEmail ? `${c.noEmail} with no email` : null,
    c.duplicate ? `${c.duplicate} duplicate${c.duplicate === 1 ? "" : "s"}` : null,
    c.invalid ? `${c.invalid} with a bad address` : null,
  ].filter(Boolean) : [];

  return (
    <div className="rounded-xl border border-app-border bg-surface px-4 py-3 space-y-2" aria-live="polite">
      {err ? (
        <p className="text-sm text-red-700">{err}</p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="min-w-0">
              <p className="text-base font-semibold text-text-primary flex items-center gap-2">
                <Users className="h-4 w-4 text-brand" />
                {res ? `${res.count} ${res.count === 1 ? "person" : "people"} will get this` : "Counting…"}
                {counting && res && <Loader2 className="h-4 w-4 animate-spin text-text-muted" />}
              </p>
              {res && <p className="text-sm text-text-muted truncate">{res.label}</p>}
            </div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={openList} disabled={!res} className="text-sm px-3 py-1.5 rounded-lg border border-app-border hover:bg-app-bg disabled:opacity-50">View list</button>
              {canSave && pick.kind !== "audience" && (
                <button type="button" onClick={() => setSaveOpen((v) => !v)} disabled={!res} className="inline-flex items-center gap-1 text-sm px-3 py-1.5 rounded-lg border border-app-border hover:bg-app-bg disabled:opacity-50">
                  <Save className="h-3.5 w-3.5" /> Save as audience
                </button>
              )}
            </div>
          </div>
          {skippedParts.length > 0 && <p className="text-sm text-text-muted">Skipped: {skippedParts.join(" · ")}. Unsubscribes always apply.</p>}
          {res && res.droppedByAudience > 0 && (
            <p className="text-sm text-text-muted">{res.droppedByAudience} left out because you can only email athletes in the classes and events you coach.</p>
          )}
          {saveOpen && (
            <div className="flex gap-2 items-center flex-wrap pt-1">
              <input className={`${field} flex-1 min-w-[12rem]`} placeholder="Audience name" value={saveName} onChange={(e) => setSaveName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} autoFocus />
              <button type="button" onClick={save} disabled={saving || !saveName.trim()} className="text-sm px-3 py-2 rounded-lg bg-brand text-white hover:bg-brand-hover disabled:opacity-50">{saving ? "Saving…" : "Save"}</button>
            </div>
          )}
          {saveMsg && <p className={`text-sm ${saveMsg.ok ? "text-text-primary" : "text-red-700"}`}>{saveMsg.text}</p>}
        </>
      )}

      <Sheet open={listOpen} onClose={() => setListOpen(false)} title="Who gets this" description={res?.label} width={560}>
        {listErr ? (
          <p className="text-sm text-red-700">{listErr}</p>
        ) : !list ? (
          <p className="text-sm text-text-muted flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        ) : (
          <div className="space-y-5">
            <section>
              <h3 className="text-sm font-semibold text-text-primary mb-2">Getting it ({list.count})</h3>
              {list.recipients?.length ? (
                <ul className="divide-y divide-app-border border border-app-border rounded-lg">
                  {list.recipients.map((r) => (
                    <li key={r.email} className="px-3 py-2">
                      <span className="block text-sm text-text-primary">{r.name}{r.kind === "guest" ? " · guest" : r.kind === "staff" ? " · staff" : ""}</span>
                      <span className="block text-xs text-text-muted break-all">{r.email}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-text-muted">Nobody.</p>}
            </section>
            {list.skipped.length > 0 && (
              <section>
                <h3 className="text-sm font-semibold text-text-primary mb-2">Skipped ({list.skipped.length})</h3>
                <ul className="divide-y divide-app-border border border-app-border rounded-lg">
                  {list.skipped.map((s, i) => (
                    <li key={`${s.email ?? s.name}-${i}`} className="px-3 py-2">
                      <span className="block text-sm text-text-primary">{s.name || s.email}</span>
                      <span className="block text-xs text-text-muted break-all">{s.reasonLabel}{s.email ? ` · ${s.email}` : ""}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </Sheet>
    </div>
  );
}

function Segmented<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean;
}) {
  return (
    <div>
      <span className="block text-sm font-medium text-text-primary mb-1">{label}</span>
      <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap gap-1 p-1 rounded-lg bg-app-bg border border-app-border">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            className={`px-3 py-1.5 rounded-md text-sm ${value === o.value ? "bg-surface shadow-sm font-medium text-text-primary" : "text-text-muted hover:text-text-primary"} disabled:opacity-50`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="text-sm text-text-muted">{text}</p>;
}
