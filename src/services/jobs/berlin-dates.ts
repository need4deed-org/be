import { addWorkingDays, BerlinDate } from "need4deed-sdk";
import { berlinTimeZone } from "../../config";

export const berlinDateOf = (date: Date): BerlinDate =>
  new Intl.DateTimeFormat("en-CA", { timeZone: berlinTimeZone }).format(date);

export function addDays(date: Date, n: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + n);
}

export function monthsAgo(n: number, now: Date = new Date()): Date {
  const targetMonth = now.getMonth() - n;
  const y = now.getFullYear() + Math.floor(targetMonth / 12);
  const m = ((targetMonth % 12) + 12) % 12;
  const maxDay = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(now.getDate(), maxDay));
}

export function berlinDayBoundaries(berlinDate: Date): {
  startOfDay: Date;
  endOfDay: Date;
} {
  const y = berlinDate.getFullYear();
  const m = berlinDate.getMonth();
  const d = berlinDate.getDate();
  const noonUTC = new Date(Date.UTC(y, m, d, 12));
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: berlinTimeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(noonUTC);
  const get = (type: string) =>
    parseInt(parts.find((p) => p.type === type)!.value, 10);
  const berlinNoonAsUTC = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") === 24 ? 0 : get("hour"),
    get("minute"),
    get("second"),
  );
  const berlinOffsetMs = berlinNoonAsUTC - noonUTC.getTime();
  return {
    startOfDay: new Date(Date.UTC(y, m, d, 0) - berlinOffsetMs),
    endOfDay: new Date(Date.UTC(y, m, d, 23, 59, 59, 999) - berlinOffsetMs),
  };
}

export function crossedMonthsAgo(
  n: number,
  now: Date = new Date(),
): { from: Date; to: Date } {
  return { from: monthsAgo(n, addDays(now, -1)), to: monthsAgo(n, now) };
}

export function appointmentsDue(
  today: Date,
  workingDaysAhead: number,
): { from: Date; to: Date } {
  const target = addWorkingDays(today, workingDaysAhead);
  return {
    from: berlinDayBoundaries(target).startOfDay,
    to: berlinDayBoundaries(addWorkingDays(target, 1)).startOfDay,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

const utcMidnight = (date: BerlinDate) => Date.parse(`${date}T00:00:00Z`);

export const shiftBerlinDate = (date: BerlinDate, days: number): BerlinDate =>
  new Date(utcMidnight(date) + days * DAY_MS).toISOString().slice(0, 10);

export const isoWeekdayOf = (date: BerlinDate): number =>
  ((new Date(utcMidnight(date)).getUTCDay() + 6) % 7) + 1;

export const weeksBetween = (from: BerlinDate, to: BerlinDate): number =>
  Math.floor(
    (utcMidnight(to) -
      (isoWeekdayOf(to) - 1) * DAY_MS -
      (utcMidnight(from) - (isoWeekdayOf(from) - 1) * DAY_MS)) /
      (7 * DAY_MS),
  );
