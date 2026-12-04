import { uiText } from "@/i18n";

/** The ranges of mail to download offered in settings; `null` downloads all mail. */
const RANGES = [30, 90, 365, null] as const;

/** The select value for a saved range. */
export function syncRangeValue(days: number | null | undefined): string {
  return days ? String(days) : "all";
}

/** The range to save for a select value. */
export function syncRangeDays(value: string): number | null {
  const days = Number(value);
  return value === "all" || !Number.isInteger(days) || days <= 0 ? null : days;
}

/** The choices, in the interface language. A saved range not offered here is kept as a choice. */
export function syncRangeOptions(saved?: number | null): Array<{ value: string; label: string }> {
  const label = (days: number | null) => {
    switch (days) {
      case null: return uiText("全部邮件");
      case 30: return uiText("最近 30 天");
      case 90: return uiText("最近 3 个月");
      case 365: return uiText("最近 1 年");
      default: return uiText("最近 {0} 天", days);
    }
  };
  const days: number[] = RANGES.filter((range) => range !== null);
  if (saved && !days.includes(saved)) days.push(saved);
  days.sort((a, b) => a - b);
  return [...days, null].map((range) => ({ value: syncRangeValue(range), label: label(range) }));
}
