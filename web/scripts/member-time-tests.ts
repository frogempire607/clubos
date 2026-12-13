// Member-portal time rendering in the CLUB's frame, independent of the
// viewer's timezone.
//
// PINS (reported 2026-12-13 7:31 PM EST):
//   A 7:30 PM wrestling practice was going. The parent portal said the
//   class was on YESTERDAY. The root cause: `friendlyDate(classStamp,
//   {relative:true}, utc:true)` compared startOfDayUTC(stamp) against
//   startOfDayUTC(new Date()) — and "new Date()" after 7 PM EST is already
//   the next day in UTC.
//
// These tests use RELATIVE DATES ONLY — they stay green forever, regardless
// of the calendar. They run under TZ=UTC and TZ=America/Los_Angeles (the
// two in scripts/run-build-tests.mjs) so a regression in day bucketing can't
// hide behind the build host happening to be in a friendly zone.
//
//   npx tsx scripts/member-time-tests.ts

import {
  clubFrame,
  clubFrameNow,
  clubDayDelta,
  clubSameDay,
  clubFriendlyDate,
  clubFriendlyTime,
  clubFriendlyTimeRange,
  clubDatePillParts,
  clubSpanLabel,
} from "../lib/clubTime";
import { tzOffsetMs } from "../lib/datetime";

let pass = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: string) {
  if (ok) {
    pass++;
    console.log(`  ✓ ${label}`);
    return;
  }
  failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
  console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`);
}
function eq<T>(label: string, actual: T, expected: T) {
  check(label, Object.is(actual, expected), `got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
}

const NY = "America/New_York";
const LA = "America/Los_Angeles";

/** The UTC year/month/day the club clock currently reads, as a wall-clock-UTC Date. */
function clubTodayWallClockUTC(tz: string, at: Date): { y: number; m: number; d: number } {
  const n = new Date(at.getTime() + tzOffsetMs(tz, at));
  return { y: n.getUTCFullYear(), m: n.getUTCMonth(), d: n.getUTCDate() };
}

/** Build a wall-clock-UTC class stamp for `hourMin` on an offset from today. */
function classStamp(tz: string, at: Date, dayOffset: number, h: number, min: number): string {
  const { y, m, d } = clubTodayWallClockUTC(tz, at);
  return new Date(Date.UTC(y, m, d + dayOffset, h, min)).toISOString();
}

/** Build a true-instant event stamp for `hourMin` on an offset from today, at the club. */
function eventStamp(tz: string, at: Date, dayOffset: number, h: number, min: number): string {
  // Build the club-wall stamp first, then subtract the tz offset AT THAT instant.
  const wall = new Date(classStamp(tz, at, dayOffset, h, min));
  // Use a two-pass offset so DST boundaries between `at` and the target resolve correctly.
  const guess = new Date(wall.getTime() - tzOffsetMs(tz, wall));
  return new Date(wall.getTime() - tzOffsetMs(tz, guess)).toISOString();
}

console.log(`Running under TZ=${process.env.TZ ?? "(default)"} — host offset ${new Date().getTimezoneOffset()} min.`);

// ── The reported bug, pinned ────────────────────────────────────────────────
console.log("\n[A] Parent's screenshot — class 'Today' at 7:31 PM EST, not 'Yesterday'");
{
  // "Now" is any moment where the club clock reads past 7 PM, pushing UTC
  // to the next calendar day. Build it from today at 7:31 PM club time.
  const now = new Date(eventStamp(NY, new Date(), 0, 19, 31));
  const stamp = classStamp(NY, now, 0, 19, 30); // today, 7:30 PM wall clock
  eq("class stamp is today's date in the club's wall clock",
    clubDayDelta(stamp, "class", NY, now), 0);
  eq("friendly label reads 'Today'",
    clubFriendlyDate(stamp, "class", NY, { relative: true }, now), "Today");
  // The old helper would have gone wrong: assert our club frame isn't the UTC
  // frame at this moment — i.e. we're really exercising the bug.
  const nowUTCDay = now.getUTCDate();
  const stampUTCDay = new Date(stamp).getUTCDate();
  check("sanity: UTC sees the stamp on a DIFFERENT day from 'now' (the old bug condition)",
    nowUTCDay !== stampUTCDay);
}

// ── An event instant from a traveling viewer ────────────────────────────────
console.log("\n[B] Events (true instants) render in the CLUB's hour, not the viewer's");
{
  const now = new Date();
  const stamp = eventStamp(NY, now, 0, 17, 0); // today, 5:00 PM at the club
  eq("event at 5 PM club shows '5:00 PM' to a Los Angeles viewer",
    clubFriendlyTime(stamp, "event", NY), "5:00 PM");
  eq("event at 5 PM club reads 'Today' from anywhere",
    clubFriendlyDate(stamp, "event", NY, { relative: true }, now), "Today");
}

// ── DST boundary handling ────────────────────────────────────────────────────
console.log("\n[C] DST: the right offset at the stamp's date, not today's");
{
  // Programmatically find a date in each DST half, regardless of the real
  // calendar: the club's UTC offset varies by season.
  function offsetHoursAt(d: Date) { return tzOffsetMs(NY, d) / 3_600_000; }
  const now = new Date();
  // June and January guarantee different offsets.
  const summer = new Date(Date.UTC(now.getUTCFullYear(), 5, 15, 12, 0));
  const winter = new Date(Date.UTC(now.getUTCFullYear(), 0, 15, 12, 0));
  check("summer offset is UTC-4 (EDT)", offsetHoursAt(summer) === -4);
  check("winter offset is UTC-5 (EST)", offsetHoursAt(winter) === -5);

  // A class stamp built for 7 PM wall clock on each day, framed from the
  // wall-clock-UTC convention (no offset applied).
  const summerClass = new Date(Date.UTC(summer.getUTCFullYear(), summer.getUTCMonth(), summer.getUTCDate(), 19, 0)).toISOString();
  const winterClass = new Date(Date.UTC(winter.getUTCFullYear(), winter.getUTCMonth(), winter.getUTCDate(), 19, 0)).toISOString();
  eq("summer class renders '7:00 PM'", clubFriendlyTime(summerClass, "class", NY), "7:00 PM");
  eq("winter class renders '7:00 PM'", clubFriendlyTime(winterClass, "class", NY), "7:00 PM");

  // Event instants on each day, 5 PM at the club — the offset difference
  // means these are different UTC instants, but both render "5:00 PM".
  const summerEvent = eventStamp(NY, summer, 0, 17, 0);
  const winterEvent = eventStamp(NY, winter, 0, 17, 0);
  eq("summer event: '5:00 PM' at the club", clubFriendlyTime(summerEvent, "event", NY), "5:00 PM");
  eq("winter event: '5:00 PM' at the club", clubFriendlyTime(winterEvent, "event", NY), "5:00 PM");
  check("the two instants are different (proving the offset really changed)",
    summerEvent !== winterEvent);
}

// ── Bucketing: the MonthGrid / WeekCalendar cell filter ──────────────────────
console.log("\n[D] Classes bucket into the CLUB's day, not the viewer's");
{
  const now = new Date();
  // Classes on three consecutive club days, 7:30 PM each.
  const d0 = classStamp(NY, now, 0, 19, 30);
  const d1 = classStamp(NY, now, 1, 19, 30);
  const dm1 = classStamp(NY, now, -1, 19, 30);
  eq("today's class is 'Today'",
    clubFriendlyDate(d0, "class", NY, { relative: true }, now), "Today");
  eq("tomorrow's class is 'Tomorrow'",
    clubFriendlyDate(d1, "class", NY, { relative: true }, now), "Tomorrow");
  eq("yesterday's class is 'Yesterday'",
    clubFriendlyDate(dm1, "class", NY, { relative: true }, now), "Yesterday");
  check("same-day bucket: today's class matches 'today' cell",
    clubSameDay(d0, clubFrameNow(NY, now), "class", NY));
  check("same-day bucket: tomorrow's class does NOT match today's cell",
    !clubSameDay(d1, clubFrameNow(NY, now), "class", NY));
}

// ── Bucketing an event, viewer in LA, club in NY ─────────────────────────────
console.log("\n[E] Events bucket into the CLUB's day from any viewer");
{
  const now = new Date();
  const eventToday = eventStamp(NY, now, 0, 17, 0); // 5 PM today at the club
  const eventTomorrow = eventStamp(NY, now, 1, 17, 0);
  eq("today's event is 'Today'",
    clubFriendlyDate(eventToday, "event", NY, { relative: true }, now), "Today");
  eq("tomorrow's event is 'Tomorrow'",
    clubFriendlyDate(eventTomorrow, "event", NY, { relative: true }, now), "Tomorrow");
}

// ── Pill parts — the "DEC 13" / "14" split must agree with the label ─────────
console.log("\n[F] Pill day and friendly label agree");
{
  const now = new Date(eventStamp(NY, new Date(), 0, 19, 31));
  const stamp = classStamp(NY, now, 0, 19, 30);
  const pill = clubDatePillParts(stamp, "class", NY);
  const relative = clubFriendlyDate(stamp, "class", NY, { relative: true }, now);
  // The pill day is the club wall-clock day; "Today" means it IS the club's today.
  const clubToday = clubFrameNow(NY, now).getUTCDate();
  eq("pill day == club today", Number(pill.day), clubToday);
  eq("relative label is 'Today'", relative, "Today");
}

// ── Time range formatting ───────────────────────────────────────────────────
console.log("\n[G] Time ranges collapse meridiem correctly");
{
  const now = new Date();
  const start = classStamp(NY, now, 0, 17, 30); // 5:30 PM
  const end = classStamp(NY, now, 0, 18, 30);   // 6:30 PM
  eq("same meridiem collapses",
    clubFriendlyTimeRange(start, end, "class", NY), "5:30 – 6:30 PM");
  const amStart = classStamp(NY, now, 0, 11, 30);
  const pmEnd = classStamp(NY, now, 0, 13, 0);
  eq("AM → PM keeps both",
    clubFriendlyTimeRange(amStart, pmEnd, "class", NY), "11:30 AM – 1:00 PM");
}

// ── Spans across DAYS for a multi-day event ─────────────────────────────────
console.log("\n[H] Multi-day span uses the club's days");
{
  const now = new Date();
  const start = eventStamp(NY, now, 0, 9, 0);
  const end = eventStamp(NY, now, 2, 17, 0);
  const label = clubSpanLabel(start, end, "event", NY);
  check("span label is non-null for a multi-day event", !!label);
  const same = eventStamp(NY, now, 0, 9, 0);
  const sameEnd = eventStamp(NY, now, 0, 17, 0);
  eq("same-day event has no span label",
    clubSpanLabel(same, sameEnd, "event", NY), null);
}

// ── Graceful fallback: a club with no timezone set ──────────────────────────
console.log("\n[I] clubTimezone=null doesn't throw and keeps the pre-timezone shape");
{
  const now = new Date();
  const stamp = classStamp(NY, now, 0, 19, 30);
  // With null tz, classes still render in UTC (pre-timezone behavior).
  const hr = clubFriendlyTime(stamp, "class", null);
  check("no-tz class still formats a time", /\d/.test(hr));
  const evDay = clubDayDelta(stamp, "event", null, now);
  check("no-tz event day delta is a finite number", Number.isFinite(evDay));
}

// ── The old bug reproduced with the raw startOfDayUTC comparison ────────────
console.log("\n[J] The bug the new helper rules out");
{
  // Reconstruct the old `dayDelta(utc:true)` that mishandled the frame mix.
  function oldBrokenDayDelta(stamp: string, now: Date): number {
    const d = new Date(stamp);
    const sw = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const sn = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    return Math.round((sw - sn) / 86_400_000);
  }
  const now = new Date(eventStamp(NY, new Date(), 0, 19, 31));
  const stamp = classStamp(NY, now, 0, 19, 30);
  eq("old code would have said -1 (Yesterday)", oldBrokenDayDelta(stamp, now), -1);
  eq("new code says 0 (Today)", clubDayDelta(stamp, "class", NY, now), 0);
}

// ── A traveling viewer: the host TZ is LA, the club is NY ───────────────────
console.log("\n[K] Traveling parent in LA sees the NY club's today");
{
  const now = new Date();
  const classNow = classStamp(NY, now, 0, 19, 30);
  // Even if THIS test host is already in LA (TZ=America/Los_Angeles), the
  // club-frame answer must still be in the NY frame — independent of the host.
  eq("'Today' at the NY club from an LA host",
    clubFriendlyDate(classNow, "class", NY, { relative: true }, now), "Today");
  eq("the time is still NY's 7:30 PM for the LA viewer",
    clubFriendlyTime(classNow, "class", NY), "7:30 PM");
}

console.log(`\n${failures.length ? "✗" : "✓"} ${pass} checks passed${failures.length ? `, ${failures.length} failed` : ""}.`);
if (failures.length) {
  for (const f of failures) console.log(`  · ${f}`);
  process.exit(1);
}
