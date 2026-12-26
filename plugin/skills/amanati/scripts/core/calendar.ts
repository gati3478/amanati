// calendar.ts — Tbilisi's calendar: the day and month of a moment there (UTC+4, no daylight
// saving), and a month as one number for ordering. Pure.

export const TBILISI_OFFSET_MS = 4 * 3_600_000;
export const MONTHS_PER_YEAR = 12;

// A month as year × 12 + month, so months compare and subtract as numbers.
export const monthSerial = (m: { year: number; month: number }): number => m.year * MONTHS_PER_YEAR + m.month;

// The year and month of an instant, in Tbilisi.
export function tbilisiMonth(instant: string | number): { year: number; month: number } {
  const d = new Date((typeof instant === "string" ? Date.parse(instant) : instant) + TBILISI_OFFSET_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

const TBILISI = "Asia/Tbilisi";
export const DAY_MS = 86_400_000;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
export const ISO_DAY_LENGTH = "YYYY-MM-DD".length;

// A real calendar day as YYYY-MM-DD: "2026-02-30" would roll over to 2 March, "2026-13-01" parse to nothing.
export function isIsoDay(day: string): boolean {
  const at = new Date(`${day}T00:00:00Z`);
  return ISO_DAY.test(day) && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, ISO_DAY_LENGTH) === day;
}

// "17 Nov 2026, 4:21 PM": a moment as the user reads it, in Tbilisi, 12-hour.
export function tbilisiTime(at: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: TBILISI,
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );

  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
}

// The day of an instant in Tbilisi, as YYYY-MM-DD.
export const tbilisiDay = (instant: string): string =>
  new Date(Date.parse(instant) + TBILISI_OFFSET_MS).toISOString().slice(0, ISO_DAY_LENGTH);

// "15 Nov" for the day "2026-11-15".
export function shortDay(day: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${day}T00:00:00Z`));
}

// "since 15 Nov" for the day "2026-11-15", or "from 15 Nov" while that day is still to come.
export const sinceDay = (day: string, now: number): string => `${daysSince(day, now) < 0 ? "from" : "since"} ${shortDay(day)}`;

// "15 Nov 2026" for the day "2026-11-15".
export function fullDay(day: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(
    new Date(`${day}T00:00:00Z`),
  );
}

// Whole days from the start of `day` in Tbilisi to `now`.
export const daysSince = (day: string, now: number): number =>
  Math.floor((now - (Date.parse(`${day}T00:00:00Z`) - TBILISI_OFFSET_MS)) / DAY_MS);
