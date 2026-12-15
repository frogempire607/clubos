"use client";

// B16 — the coach's roster grid: rosters across the top, positions down the
// side, names in the cells. Pending = waiting on the coach; the waitlist sits
// under the grid.
//
// 2026-12-15 — the read-only screen gained a drag-and-drop move:
//
//   · "Unplaced" is now a column at the right of the grid, not a paragraph
//     at the bottom. Anyone registered without a spot — including staff-
//     adds that skipped the picker — shows up there.
//   · Unplaced names are draggable. Every grid cell is a drop target. A
//     drop POSTs /api/events/[id]/registrations/[regId]/spot which moves
//     the entry (capacity check in the lock, same discipline as writeEntries
//     from signup).
//   · Dragging a placed name back to the Unplaced column clears their spot.
//
// Approving / declining / proposing a different spot still happen in the
// Approvals and event attendees screens — this page is for "move into the
// weight class" and nothing more.

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Download, ArrowLeft, GripVertical } from "lucide-react";

type Person = { entryId: string; registrationId: string; name: string; memberId: string | null; state: "confirmed" | "pending" | "waitlist" };
type Grid = {
  columns: { id: string; label: string }[];
  rows: { position: { id: string; label: string; capacity: number | null }; cells: { rosterId: string; offered?: boolean; people: Person[]; taken: number; capacity: number | null }[] }[];
  waitlist: (Person & { rosterLabel: string; positionLabel: string })[];
  unplaced: Person[];
  counts: { confirmed: number; pending: number; waitlist: number };
};
type Data = { event: { id: string; name: string; startsAt: string; requiresCoachApproval: boolean }; grid: Grid };

function Name({ p }: { p: Person }) {
  const body = (
    <span className={p.state === "pending" ? "text-text-muted" : "text-text-primary"}>
      {p.name}
      {p.state === "pending" && <span className="ml-1 text-[10px] uppercase tracking-wide text-amber-700">pending</span>}
    </span>
  );
  return p.memberId ? <Link href={`/dashboard/members/${p.memberId}`} className="hover:underline">{body}</Link> : body;
}

/**
 * The dragged payload. Only the registrationId travels — the server reads
 * the event id from the URL and the cell from the drop target. A plain
 * string keeps this compatible with every browser we support.
 */
const DRAG_MIME = "application/x-aox-reg";

export default function RosterGridPage() {
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  // 2026-12-15 — drag/drop state + flash toast. One drop at a time;
  // overlapping drags re-use the same busy flag so the UI never shows two
  // concurrent "Moving…" indicators.
  const [dropBusy, setDropBusy] = useState(false);
  const [moveErr, setMoveErr] = useState<string | null>(null);
  const [draggingRegId, setDraggingRegId] = useState<string | null>(null);

  const reload = useCallback(() => {
    fetch(`/api/events/${id}/roster`)
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) setError(typeof d.error === "string" ? d.error : "Couldn't load the roster.");
        else setData(d as Data);
      })
      .catch(() => setError("Couldn't reach the server."));
  }, [id]);

  useEffect(() => { reload(); }, [reload]);

  // Clear the move-error toast after a few seconds — a stale "Spot is full"
  // after the coach has already moved the athlete somewhere else reads worse
  // than nothing.
  useEffect(() => {
    if (!moveErr) return;
    const t = setTimeout(() => setMoveErr(null), 4000);
    return () => clearTimeout(t);
  }, [moveErr]);

  const moveTo = useCallback(
    async (registrationId: string, rosterId: string | null, positionId: string | null) => {
      if (dropBusy) return;
      setDropBusy(true);
      setMoveErr(null);
      try {
        const res = await fetch(`/api/events/${id}/registrations/${registrationId}/spot`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rosterId, positionId }),
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) {
          setMoveErr(typeof d.message === "string" ? d.message : "Couldn't move the athlete.");
          return;
        }
        reload();
      } catch {
        setMoveErr("Couldn't reach the server.");
      } finally {
        setDropBusy(false);
      }
    },
    [id, dropBusy, reload],
  );

  if (error) return <div className="max-w-5xl mx-auto px-4 py-6 text-sm text-red-600">{error}</div>;
  if (!data) return <div className="max-w-5xl mx-auto px-4 py-6"><div className="h-40 rounded-xl border border-app-border bg-surface animate-pulse" /></div>;

  const g = data.grid;
  const empty = g.columns.length === 0 || g.rows.length === 0;

  return (
    <div className="max-w-6xl mx-auto px-4 md:px-6 py-6">
      <Link href="/dashboard/events" className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text-primary mb-3">
        <ArrowLeft size={14} /> Events
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h1 className="text-2xl font-semibold text-text-primary">{data.event.name} — roster</h1>
          <p className="text-sm text-text-muted mt-1">
            {new Date(data.event.startsAt).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}
            {" · "}{g.counts.confirmed} confirmed
            {data.event.requiresCoachApproval ? ` · ${g.counts.pending} pending` : ""}
            {g.counts.waitlist ? ` · ${g.counts.waitlist} waitlist` : ""}
          </p>
        </div>
        {!empty && (
          <div className="flex gap-2">
            <a href={`/api/events/${id}/roster/export?format=pdf`} className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-sm px-3 py-2 border border-app-border rounded-lg text-text-primary hover:bg-app-bg">
              <Download size={14} /> PDF
            </a>
            <a href={`/api/events/${id}/roster/export?format=csv`} className="inline-flex items-center gap-1.5 min-h-[44px] md:min-h-0 text-sm px-3 py-2 border border-app-border rounded-lg text-text-primary hover:bg-app-bg">
              <Download size={14} /> CSV
            </a>
          </div>
        )}
      </div>

      {moveErr && (
        <div className="mb-3 rounded-lg border border-danger-border bg-danger-surface px-3 py-2 text-[13px] text-danger-text" role="status">
          {moveErr}
        </div>
      )}

      {empty ? (
        <div className="rounded-xl border border-app-border bg-surface p-8 text-center text-sm text-text-muted">
          This event has no roster yet. Add rosters and positions in the event&apos;s <strong>Roster positions</strong> card.
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-app-border bg-surface">
          <table className="min-w-full text-sm border-collapse">
            <thead>
              <tr className="bg-app-bg">
                <th className="sticky left-0 z-10 bg-app-bg text-left text-xs font-medium text-text-muted px-3 py-2 border-b border-app-border">Position</th>
                {g.columns.map((c) => (
                  <th key={c.id} className="text-left text-xs font-semibold text-text-primary px-3 py-2 border-b border-l border-app-border whitespace-nowrap">{c.label}</th>
                ))}
                {/* 2026-12-15 — the Unplaced column lives at the right. One
                    dedicated header for the whole column; the cell below
                    spans every row by rendering only once and leaving the
                    other row's cells empty with a rowSpan trick. */}
                <th
                  className="text-left text-xs font-semibold text-text-primary px-3 py-2 border-b border-l border-app-border whitespace-nowrap bg-app-bg"
                  style={{ minWidth: 220 }}
                >
                  Unplaced
                  <span className="block text-[12px] font-normal text-text-muted">drag into a weight</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {g.rows.map((row, rowIdx) => (
                <tr key={row.position.id} className="align-top">
                  <th scope="row" className="sticky left-0 z-10 bg-surface text-left font-semibold text-text-primary px-3 py-2 border-b border-app-border whitespace-nowrap">
                    {row.position.label}
                    {row.position.capacity != null && <span className="block text-[10px] font-normal text-text-muted">cap {row.position.capacity}</span>}
                  </th>
                  {row.cells.map((c) => {
                    const full = c.capacity != null && c.taken >= c.capacity;
                    const droppable = c.offered !== false;
                    return (
                      <td
                        key={c.rosterId}
                        className={`px-3 py-2 border-b border-l border-app-border min-w-[140px] ${
                          c.offered === false ? "bg-app-bg" : ""
                        } ${droppable ? "transition-colors" : ""}`}
                        onDragOver={(e) => {
                          if (!droppable) return;
                          if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          (e.currentTarget as HTMLTableCellElement).style.background = "var(--color-info-surface)";
                        }}
                        onDragLeave={(e) => {
                          (e.currentTarget as HTMLTableCellElement).style.background = "";
                        }}
                        onDrop={(e) => {
                          (e.currentTarget as HTMLTableCellElement).style.background = "";
                          if (!droppable) return;
                          const regId = e.dataTransfer.getData(DRAG_MIME);
                          if (!regId) return;
                          e.preventDefault();
                          moveTo(regId, c.rosterId, row.position.id);
                        }}
                      >
                        {c.people.length === 0 ? (
                          <span className="text-text-muted text-xs">{c.offered === false ? "not offered" : "—"}</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {c.people.map((p) => (
                              <li
                                key={p.entryId}
                                draggable
                                onDragStart={(e) => {
                                  setDraggingRegId(p.registrationId);
                                  e.dataTransfer.setData(DRAG_MIME, p.registrationId);
                                  e.dataTransfer.effectAllowed = "move";
                                }}
                                onDragEnd={() => setDraggingRegId(null)}
                                className={`flex items-center gap-1 cursor-grab active:cursor-grabbing ${
                                  draggingRegId === p.registrationId ? "opacity-50" : ""
                                }`}
                                title="Drag to move this athlete to a different spot"
                              >
                                <GripVertical size={12} className="text-text-muted shrink-0" aria-hidden />
                                <Name p={p} />
                              </li>
                            ))}
                          </ul>
                        )}
                        {full && <span className="block text-[10px] text-text-muted mt-0.5">full</span>}
                      </td>
                    );
                  })}
                  {/* 2026-12-15 — Unplaced column: the full list renders only
                      in the FIRST row's cell with rowSpan covering everything,
                      so it sits as one tall sidebar beside the grid. */}
                  {rowIdx === 0 && (
                    <td
                      rowSpan={g.rows.length}
                      className="align-top px-3 py-2 border-b border-l border-app-border bg-surface"
                      style={{ minWidth: 220 }}
                      onDragOver={(e) => {
                        if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        (e.currentTarget as HTMLTableCellElement).style.background = "var(--color-info-surface)";
                      }}
                      onDragLeave={(e) => {
                        (e.currentTarget as HTMLTableCellElement).style.background = "";
                      }}
                      onDrop={(e) => {
                        (e.currentTarget as HTMLTableCellElement).style.background = "";
                        const regId = e.dataTransfer.getData(DRAG_MIME);
                        if (!regId) return;
                        e.preventDefault();
                        moveTo(regId, null, null);
                      }}
                    >
                      {g.unplaced.length === 0 ? (
                        <div className="text-xs text-text-muted">Nobody waiting to be placed.</div>
                      ) : (
                        <ul className="space-y-1">
                          {g.unplaced.map((p) => (
                            <li
                              key={p.entryId}
                              draggable
                              onDragStart={(e) => {
                                setDraggingRegId(p.registrationId);
                                e.dataTransfer.setData(DRAG_MIME, p.registrationId);
                                e.dataTransfer.effectAllowed = "move";
                              }}
                              onDragEnd={() => setDraggingRegId(null)}
                              className={`flex items-center gap-1.5 rounded-md border border-app-border bg-app-bg px-2 py-1 cursor-grab active:cursor-grabbing ${
                                draggingRegId === p.registrationId ? "opacity-50" : ""
                              }`}
                              title="Drag into a weight"
                            >
                              <GripVertical size={12} className="text-text-muted shrink-0" aria-hidden />
                              <Name p={p} />
                            </li>
                          ))}
                        </ul>
                      )}
                      {dropBusy && <div className="mt-2 text-[12px] text-text-muted">Moving…</div>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {g.waitlist.length > 0 && (
        <div className="mt-6">
          <h2 className="text-sm font-semibold text-text-primary mb-2">Waitlist</h2>
          <div className="rounded-xl border border-app-border bg-surface divide-y divide-app-border">
            {g.waitlist.map((w) => (
              <div key={w.entryId} className="px-3 py-2 text-sm flex justify-between gap-3">
                <Name p={w} />
                <span className="text-text-muted text-xs">{w.positionLabel} · {w.rosterLabel}</span>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-text-muted mt-1.5">Approve them from Approvals once a spot opens, or propose another spot on the event.</p>
        </div>
      )}
    </div>
  );
}
