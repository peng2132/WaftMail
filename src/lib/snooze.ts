import { getUiLanguage, uiText } from "@/i18n";

export type SnoozeChoiceId = "hour" | "evening" | "morning" | "weekend" | "monday";

/** What a snooze request is for: the thread being read, or the rows checked in the list. */
export type SnoozeScope = "thread" | "selection";

export interface SnoozeChoice {
  id: SnoozeChoiceId;
  label: string;
  /** The day or clock time it lands on, so the label can be checked at a glance. */
  hint: string;
  until: number;
}

const HOUR = 3_600_000;
const LAST_CHOICE_KEY = "waftmail.snooze.last";

function at(base: Date, dayOffset: number, hour: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** Midnight on the Monday of the week `d` falls in. */
function weekStart(d: Date): Date {
  return at(d, -((d.getDay() + 6) % 7), 0);
}

/**
 * The snooze times offered right now, always in the same order so number keys stay put.
 * Labels say what really happens: after 20:00 the evening slot is tomorrow's, and says so.
 */
export function snoozeChoices(nowMs = Date.now()): SnoozeChoice[] {
  const now = new Date(nowMs);
  const locale = getUiLanguage();
  const isToday = (d: Date) => d.toDateString() === now.toDateString();
  const day = (d: Date) =>
    d.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" });
  const clock = (d: Date) =>
    d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const nextSlot = (hour: number) => {
    const today = at(now, 0, hour);
    return today.getTime() > nowMs ? today : at(now, 1, hour);
  };

  const inAnHour = new Date(nowMs + HOUR);
  const evening = nextSlot(20);
  const morning = nextSlot(9);
  let saturday = at(weekStart(now), 5, 10);
  if (saturday.getTime() <= nowMs) saturday = at(saturday, 7, 10);
  const saturdayThisWeek = weekStart(saturday).getTime() === weekStart(now).getTime();
  const monday = at(weekStart(now), 7, 9);

  return [
    {
      id: "hour",
      label: uiText("1 小时后"),
      hint: isToday(inAnHour)
        ? clock(inAnHour)
        : inAnHour.toLocaleString(locale, { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
      until: inAnHour.getTime(),
    },
    {
      id: "evening",
      label: isToday(evening) ? uiText("今晚 20:00") : uiText("明晚 20:00"),
      hint: day(evening),
      until: evening.getTime(),
    },
    {
      id: "morning",
      label: isToday(morning) ? uiText("今天 09:00") : uiText("明天 09:00"),
      hint: day(morning),
      until: morning.getTime(),
    },
    {
      id: "weekend",
      label: saturdayThisWeek ? uiText("本周六 10:00") : uiText("下周六 10:00"),
      hint: day(saturday),
      until: saturday.getTime(),
    },
    {
      id: "monday",
      label: uiText("下周一 09:00"),
      hint: day(monday),
      until: monday.getTime(),
    },
  ];
}

/** The choice used last time on this computer, offered first next time. */
export function lastSnoozeChoice(): SnoozeChoiceId | null {
  try {
    const value = window.localStorage.getItem(LAST_CHOICE_KEY);
    return value === "hour" || value === "evening" || value === "morning" ||
      value === "weekend" || value === "monday"
      ? value
      : null;
  } catch {
    return null;
  }
}

export function rememberSnoozeChoice(id: SnoozeChoiceId) {
  try {
    window.localStorage.setItem(LAST_CHOICE_KEY, id);
  } catch {
    // Best-effort only.
  }
}

export const OPEN_SNOOZE_EVENT = "waftmail:open-snooze";

export interface OpenSnoozeDetail {
  scope: SnoozeScope;
}

// A request nobody could answer yet, such as L pressed while the letter is still loading.
let pendingRequest: { scope: SnoozeScope; expires: number } | null = null;

/**
 * Opens the snooze choices of whichever snooze button on screen serves `scope`. When none is
 * showing yet, the next one to appear within a moment opens instead.
 */
export function requestSnoozeChoices(scope: SnoozeScope): boolean {
  const claimed = !window.dispatchEvent(
    new CustomEvent<OpenSnoozeDetail>(OPEN_SNOOZE_EVENT, { cancelable: true, detail: { scope } })
  );
  pendingRequest = claimed ? null : { scope, expires: Date.now() + 1500 };
  return claimed;
}

/** Claims a request that arrived before this snooze button was on screen. */
export function takePendingSnoozeRequest(scope: SnoozeScope): boolean {
  if (!pendingRequest || pendingRequest.scope !== scope || Date.now() > pendingRequest.expires) {
    return false;
  }
  pendingRequest = null;
  return true;
}
