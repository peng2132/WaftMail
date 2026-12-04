/**
 * The time shown on a row of the mail list, written the plain way: a new Intl formatter
 * for every call, in the system time zone. `formatListTime` (src/lib/listTime.ts) keeps
 * its formatters and must give exactly this.
 */
export function formatListTimePlainly(
  ms: number,
  nowMs: number,
  locale: string,
  uiText: (source: string) => string
): string {
  const now = new Date(nowMs);
  const d = new Date(ms);
  const diff = nowMs - ms;
  if (diff < 60_000) return uiText("刚刚");
  if (diff < 3_600_000) {
    return new Intl.RelativeTimeFormat(locale, { style: "short" }).format(-Math.floor(diff / 60_000), "minute");
  }
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return uiText("昨天");
  if (d.getFullYear() !== now.getFullYear()) {
    return d.toLocaleDateString(locale, { year: "numeric", month: "numeric", day: "numeric" });
  }
  return d.toLocaleDateString(locale, { month: "numeric", day: "numeric" });
}
