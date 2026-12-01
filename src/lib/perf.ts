// User Timing marks for the reading path. They show up in the web inspector's timeline and
// in `performance.getEntriesByType("measure")`; nothing is logged and nothing depends on them.

const timeline =
  typeof performance !== "undefined" &&
  typeof performance.mark === "function" &&
  typeof performance.measure === "function" &&
  typeof performance.now === "function"
    ? performance
    : null;

// The timeline keeps every entry until it is cleared; keep a recent window per name.
const MAX_MEASURES_PER_NAME = 200;
const measureCounts = new Map<string, number>();

/** Milliseconds on the performance clock; 0 where there is none. */
export function perfNow(): number {
  if (!timeline) return 0;
  try {
    return timeline.now();
  } catch {
    return 0;
  }
}

/** Records the moment under `name`, replacing the previous mark of that name. */
export function perfMark(name: string): void {
  if (!timeline) return;
  try {
    timeline.clearMarks(name);
    timeline.mark(name);
  } catch {
    // Timing is best-effort.
  }
}

function trimMeasures(perf: Performance, name: string): void {
  const count = (measureCounts.get(name) ?? 0) + 1;
  if (count > MAX_MEASURES_PER_NAME) {
    perf.clearMeasures(name);
    measureCounts.set(name, 1);
  } else {
    measureCounts.set(name, count);
  }
}

/** Records a measure from a `perfNow()` time until now. */
export function perfMeasureSince(name: string, start: number): void {
  if (!timeline) return;
  try {
    trimMeasures(timeline, name);
    timeline.measure(name, { start, end: timeline.now() });
  } catch {
    // An engine without this form of measure.
  }
}

/**
 * Records a measure from the mark of that name until now, then removes the mark, so each
 * mark is measured once. Does nothing when there is no such mark.
 */
export function perfMeasureFromMark(name: string, mark: string): void {
  if (!timeline) return;
  try {
    if (timeline.getEntriesByName(mark, "mark").length === 0) return;
    trimMeasures(timeline, name);
    timeline.measure(name, mark);
    timeline.clearMarks(mark);
  } catch {
    // Timing is best-effort.
  }
}

/** Runs `task` and records how long it took. Whatever `task` returns or throws passes through. */
export function perfTime<T>(name: string, task: () => T): T {
  if (!timeline) return task();
  const start = perfNow();
  try {
    return task();
  } finally {
    perfMeasureSince(name, start);
  }
}
