/**
 * Member-portal date/time rendering in the CLUB's frame.
 *
 * Why this file exists: `lib/friendlyDate.ts` and friends format a stamp with
 * either the viewer's local timezone (`utc:false`) or raw UTC (`utc:true`).
 * Both are wrong on a member portal:
 *
 *   • `utc:false` on an event instant shows a traveling parent the hour on
 *     her phone, not the hour at the club.
 *   • `utc:true` on a class stamp shows the right HOUR but compares to the
 *     viewer's UTC "today" — so at 7:31 PM EST (= 00:31 UTC the next day) a
 *     7:30 PM class renders as "Yesterday." Exactly what a Buffalo parent
 *     reported 2026-12-13 after DST ended.
 *
 * The right frame is always the CLUB's wall clock, derived from
 * `Club.timezone` (IANA). For classes, which are already stored as wall
 * clock pinned to UTC (see `lib/datetime.ts`), that's just reading the UTC
 * components. For events / privates / billing dates, which are true instants,
 * it's the instant shifted by the club's UTC offset at that moment.
 *
 * Every helper accepts `clubTimezone: string | null`. When null (a club with
 * no timezone set) class times keep their old "render with UTC components"
 * behavior and event times fall back to the viewer's local frame — i.e. no
 * worse than before. Settings → Club → set the timezone fixes it.
 */

import { tzOffsetMs } from "@/lib/datetime";

export type Kind = "class" | "event" | "private" | "booking";
type Stamp = string | number | Date;

/**
 * Returns a Date whose UTC COMPONENTS equal the club's wall-clock reading.
 * Formatting the returned Date with `timeZone: "UTC"` prints that reading.
 * Comparing two such Dates compares them in the club's day frame.
 *
 * For a class stamp (already wall-clock pinned to UTC) this is a passthrough.
 * For an event instant this applies the club's UTC offset AT THAT INSTANT,
 * so a DST boundary between the stamp and "now" is honored correctly.
 */
export function clubFrame(
  stamp: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
): Date {
  const d = new Date(stamp);
  if (Number.isNaN(d.getTime())) return d;
  if (kind === "class") return d; // wall clock already in UTC
  if (!clubTimezone) return d; // no club tz: fall back to the stamp itself
  try {
    return new Date(d.getTime() + tzOffsetMs(clubTimezone, d));
  } catch {
    return d;
  }
}

/** "Now" in the same frame — used to answer "what's today at the club?" */
export function clubFrameNow(
  clubTimezone: string | null | undefined,
  at: Date = new Date(),
): Date {
  if (!clubTimezone) return at;
  try {
    return new Date(at.getTime() + tzOffsetMs(clubTimezone, at));
  } catch {
    return at;
  }
}

/** Day offset in club days: 0 = today at the club, 1 = tomorrow, -1 = yesterday. */
export function clubDayDelta(
  stamp: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
  now: Date = new Date(),
): number {
  const w = clubFrame(stamp, kind, clubTimezone);
  const n = clubFrameNow(clubTimezone, now);
  if (Number.isNaN(w.getTime())) return NaN;
  const sw = Date.UTC(w.getUTCFullYear(), w.getUTCMonth(), w.getUTCDate());
  const sn = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate());
  return Math.round((sw - sn) / 86_400_000);
}

/** Same club day? */
export function clubSameDay(
  a: Stamp,
  b: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
): boolean {
  const wa = clubFrame(a, kind, clubTimezone);
  const wb = clubFrame(b, kind, clubTimezone);
  return (
    wa.getUTCFullYear() === wb.getUTCFullYear() &&
    wa.getUTCMonth() === wb.getUTCMonth() &&
    wa.getUTCDate() === wb.getUTCDate()
  );
}

/** "5:30 PM" at the club. */
export function clubFriendlyTime(
  stamp: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
): string {
  const w = clubFrame(stamp, kind, clubTimezone);
  if (Number.isNaN(w.getTime())) return "";
  return w.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

/** "5:30 – 6:30 PM" at the club (same-meridiem collapsed). */
export function clubFriendlyTimeRange(
  start: Stamp,
  end: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
): string {
  const ws = clubFrame(start, kind, clubTimezone);
  const we = clubFrame(end, kind, clubTimezone);
  if (Number.isNaN(ws.getTime())) return "";
  if (Number.isNaN(we.getTime())) return clubFriendlyTime(start, kind, clubTimezone);
  const sMer = ws.getUTCHours() < 12 ? "AM" : "PM";
  const eMer = we.getUTCHours() < 12 ? "AM" : "PM";
  const sStr = ws.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  const sLabel = sMer === eMer ? sStr.replace(/\s?[AP]M$/i, "") : sStr;
  return `${sLabel} – ${clubFriendlyTime(end, kind, clubTimezone)}`;
}

/**
 * "Today" / "Tomorrow" / "Yesterday" / "Sat, Dec 13", all in the club's day
 * frame. `relative:false` forces the dated form. `weekday:true` prefixes
 * "Sat, " on non-relative days.
 */
export function clubFriendlyDate(
  stamp: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
  opts: { relative?: boolean; weekday?: boolean } = {},
  now: Date = new Date(),
): string {
  const { relative = true, weekday = true } = opts;
  const w = clubFrame(stamp, kind, clubTimezone);
  if (Number.isNaN(w.getTime())) return "";
  if (relative) {
    const d = clubDayDelta(stamp, kind, clubTimezone, now);
    if (d === 0) return "Today";
    if (d === 1) return "Tomorrow";
    if (d === -1) return "Yesterday";
  }
  const n = clubFrameNow(clubTimezone, now);
  const sameYear = w.getUTCFullYear() === n.getUTCFullYear();
  return w.toLocaleDateString("en-US", {
    ...(weekday ? { weekday: "short" as const } : {}),
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" as const }),
    timeZone: "UTC",
  });
}

/** "Today · 5:30 PM" / "Sat, Dec 13 · 5:30 PM" at the club. */
export function clubFriendlyDateTime(
  stamp: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
  opts: { relative?: boolean; weekday?: boolean } = {},
  now: Date = new Date(),
): string {
  return `${clubFriendlyDate(stamp, kind, clubTimezone, opts, now)} · ${clubFriendlyTime(stamp, kind, clubTimezone)}`;
}

/** Calendar-pill parts: { month: "DEC", day: "13" } in the club's day frame. */
export function clubDatePillParts(
  stamp: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
): { month: string; day: string } {
  const w = clubFrame(stamp, kind, clubTimezone);
  if (Number.isNaN(w.getTime())) return { month: "", day: "" };
  return {
    month: w.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase(),
    day: String(w.getUTCDate()),
  };
}

/** "Fri, Nov 6 – Mon, Nov 9" for a multi-day span, in the club's frame. */
export function clubSpanLabel(
  start: Stamp,
  end: Stamp,
  kind: Kind,
  clubTimezone: string | null | undefined,
): string | null {
  const ws = clubFrame(start, kind, clubTimezone);
  const we = clubFrame(end, kind, clubTimezone);
  if (Number.isNaN(ws.getTime()) || Number.isNaN(we.getTime())) return null;
  const sameDay =
    ws.getUTCFullYear() === we.getUTCFullYear() &&
    ws.getUTCMonth() === we.getUTCMonth() &&
    ws.getUTCDate() === we.getUTCDate();
  if (sameDay) return null;
  const f = (d: Date) =>
    d.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  return `${f(ws)} – ${f(we)}`;
}
