export interface LruCache<K, V> {
  /** The stored value, which also becomes the most recently used entry. */
  get(key: K): V | undefined;
  /** Stores the value as the most recently used entry. False when it is too heavy to keep. */
  set(key: K, value: V): boolean;
  delete(key: K): boolean;
  clear(): void;
  /** Keys from least to most recently used. */
  keys(): K[];
  readonly size: number;
  readonly weight: number;
}

/**
 * A least-recently-used cache bounded by entry count and, optionally, by total weight.
 * A value heavier than the whole budget is not kept at all.
 */
export function createLruCache<K, V>(options: {
  maxEntries: number;
  maxWeight?: number;
  weigh?: (value: V, key: K) => number;
}): LruCache<K, V> {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries));
  const maxWeight = options.maxWeight ?? Infinity;
  const weigh = options.weigh ?? (() => 0);
  // A Map iterates in insertion order, so its first key is the least recently used one.
  const entries = new Map<K, { value: V; weight: number }>();
  let total = 0;

  const remove = (key: K) => {
    const entry = entries.get(key);
    if (!entry) return false;
    entries.delete(key);
    total -= entry.weight;
    return true;
  };

  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key, value) {
      remove(key);
      const weight = weigh(value, key);
      if (!(weight <= maxWeight)) return false;
      entries.set(key, { value, weight });
      total += weight;
      for (const oldest of entries.keys()) {
        if (entries.size <= maxEntries && total <= maxWeight) break;
        remove(oldest);
      }
      return true;
    },
    delete: remove,
    clear() {
      entries.clear();
      total = 0;
    },
    keys: () => [...entries.keys()],
    get size() {
      return entries.size;
    },
    get weight() {
      return total;
    },
  };
}
