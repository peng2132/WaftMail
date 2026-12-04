// The mail list shows one short time per row. Building an Intl formatter costs far more
// than using one, so each is built once per interface language and kept.

const CLOCK = { hour: "2-digit", minute: "2-digit", hour12: false } as const;
const MONTH_DAY = { month: "numeric", day: "numeric" } as const;
const FULL_DATE = { year: "numeric", month: "numeric", day: "numeric" } as const;

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>();
const clockFormats = new Map<string, Intl.DateTimeFormat>();
const monthDayFormats = new Map<string, Intl.DateTimeFormat>();
const fullDateFormats = new Map<string, Intl.DateTimeFormat>();

function kept<F>(formats: Map<string, F>, locale: string, build: () => F): F {
  let format = formats.get(locale);
  if (!format) {
    format = build();
    formats.set(locale, format);
  }
  return format;
}

/**
 * The same moment with its local wall-clock reading moved onto UTC. A kept formatter would
 * hold on to the time zone it was built in; formatting this date in UTC instead follows the
 * system time zone on every call, as `toLocaleTimeString` does.
 * Null when that is not exact (an invalid date, or an offset with seconds in it).
 */
function wallClockAsUtc(date: Date): Date | null {
  const offsetMinutes = date.getTimezoneOffset();
  if (!Number.isInteger(offsetMinutes)) return null;
  const shifted = new Date(date.getTime() - offsetMinutes * 60_000);
  return Number.isNaN(shifted.getTime()) ? null : shifted;
}

/**
 * The time shown on a row of the mail list: "just now", minutes ago, the time of day for
 * today, "yesterday", the month and day within the current year, or the full date with
 * the year for mail from any other year. `uiText` supplies the two fixed words in the
 * interface language `locale`.
 */
export function formatListTime(
  ms: number,
  nowMs: number,
  locale: string,
  uiText: (source: string) => string
): string {
  const now = new Date(nowMs);
  const d = new Date(ms);
  const diff = nowMs - ms;
  if (diff < 60_000) return uiText("刚刚");
  if (diff < 3_600_000) return formatMinutesAgo(locale, Math.floor(diff / 60_000));
  if (d.toDateString() === now.toDateString()) {
    return formatClockTime(locale, d);
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return uiText("昨天");
  if (d.getFullYear() !== now.getFullYear()) return formatFullDate(locale, d);
  return formatMonthDay(locale, d);
}

/** `new Intl.RelativeTimeFormat(locale, { style: "short" }).format(-minutes, "minute")`. */
export function formatMinutesAgo(locale: string, minutes: number): string {
  return kept(
    relativeFormats,
    locale,
    () => new Intl.RelativeTimeFormat(locale, { style: "short" })
  ).format(-minutes, "minute");
}

/** `date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false })`. */
export function formatClockTime(locale: string, date: Date): string {
  const shifted = wallClockAsUtc(date);
  if (!shifted) return date.toLocaleTimeString(locale, CLOCK);
  return kept(
    clockFormats,
    locale,
    () => new Intl.DateTimeFormat(locale, { ...CLOCK, timeZone: "UTC" })
  ).format(shifted);
}

/** `date.toLocaleDateString(locale, { month: "numeric", day: "numeric" })`. */
export function formatMonthDay(locale: string, date: Date): string {
  const shifted = wallClockAsUtc(date);
  if (!shifted) return date.toLocaleDateString(locale, MONTH_DAY);
  return kept(
    monthDayFormats,
    locale,
    () => new Intl.DateTimeFormat(locale, { ...MONTH_DAY, timeZone: "UTC" })
  ).format(shifted);
}

/** `date.toLocaleDateString(locale, { year: "numeric", month: "numeric", day: "numeric" })`. */
export function formatFullDate(locale: string, date: Date): string {
  const shifted = wallClockAsUtc(date);
  if (!shifted) return date.toLocaleDateString(locale, FULL_DATE);
  return kept(
    fullDateFormats,
    locale,
    () => new Intl.DateTimeFormat(locale, { ...FULL_DATE, timeZone: "UTC" })
  ).format(shifted);
}

/**
 * `options` for showing `ms` as a date, with the year added when the date is not in the
 * year of `nowMs`: a month and day alone do not say which year an old message is from.
 */
export function withYearWhenOlder(
  ms: number,
  options: Intl.DateTimeFormatOptions,
  nowMs: number = Date.now()
): Intl.DateTimeFormatOptions {
  return new Date(ms).getFullYear() === new Date(nowMs).getFullYear()
    ? options
    : { year: "numeric", ...options };
}
