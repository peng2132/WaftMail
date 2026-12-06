import type { ThreadSummary } from "@/types/mail";

/** Menus, confirmations and drag operations use the order of the visible list. */
export function threadsInListOrder(threads: ThreadSummary[], ids: string[]): ThreadSummary[] {
  if (ids.length === 1) return threads.filter((thread) => thread.id === ids[0]);
  const selected = new Set(ids);
  return threads.filter((thread) => selected.has(thread.id));
}

/** Palette commands use selection order and the first visible row matching each ID. */
export function threadsInSelectionOrder(threads: ThreadSummary[], ids: string[]): ThreadSummary[] {
  if (!ids.length) return [];
  if (ids.length === 1) {
    const thread = threads.find((row) => row.id === ids[0]);
    return thread ? [thread] : [];
  }
  const remaining = new Set(ids);
  const byId = new Map<string, ThreadSummary>();
  for (const thread of threads) {
    if (!remaining.delete(thread.id)) continue;
    byId.set(thread.id, thread);
    if (!remaining.size) break;
  }
  return ids.map((id) => byId.get(id)).filter((thread) => thread !== undefined);
}
