import type { MessageBody } from "@/types/mail";

export const DEFAULT_BODY_CACHE_MAX_BYTES = 8 * 1024 * 1024;
export const DEFAULT_BODY_CACHE_MAX_ENTRIES = 64;

export interface MessageBodyCache {
  get(id: string, version: number): MessageBody | undefined;
  set(id: string, version: number, body: MessageBody): void;
  /** Evict cached bodies except those whose message IDs are in `keepMessageIds`. */
  trim(keepMessageIds?: ReadonlySet<string>): number;
  clear(): void;
  readonly size: number;
  readonly bytes: number;
}

export function bodyByteSize(body: MessageBody): number {
  let inlineBytes = 0;
  for (const value of Object.values(body.inlinePreviews)) {
    inlineBytes += value.length;
  }
  return 2 * (body.htmlBody.length + body.textBody.length + inlineBytes);
}

/**
 * Bounded LRU cache for loaded message bodies. Supports selective background
 * trimming so inactive history is freed while currently displayed messages stay resident.
 */
export function createMessageBodyCache(
  maxBytes = DEFAULT_BODY_CACHE_MAX_BYTES,
  maxEntries = DEFAULT_BODY_CACHE_MAX_ENTRIES,
): MessageBodyCache {
  const entries = new Map<string, { id: string; body: MessageBody; bytes: number }>();
  let totalBytes = 0;

  return {
    get(id, version) {
      const key = JSON.stringify([id, version]);
      const saved = entries.get(key);
      if (!saved) return undefined;
      entries.delete(key);
      entries.set(key, saved);
      return saved.body;
    },
    set(id, version, body) {
      const key = JSON.stringify([id, version]);
      const existing = entries.get(key);
      if (existing) {
        entries.delete(key);
        totalBytes -= existing.bytes;
      }
      const bytes = bodyByteSize(body);
      if (bytes <= maxBytes) {
        entries.set(key, { id, body, bytes });
        totalBytes += bytes;
        for (const [oldKey, old] of entries) {
          if (totalBytes <= maxBytes && entries.size <= maxEntries) break;
          entries.delete(oldKey);
          totalBytes -= old.bytes;
        }
      }
    },
    trim(keepMessageIds) {
      let removed = 0;
      for (const [key, entry] of entries) {
        if (keepMessageIds?.has(entry.id)) continue;
        entries.delete(key);
        totalBytes -= entry.bytes;
        removed++;
      }
      totalBytes = Math.max(0, totalBytes);
      return removed;
    },
    clear() {
      entries.clear();
      totalBytes = 0;
    },
    get size() {
      return entries.size;
    },
    get bytes() {
      return totalBytes;
    },
  };
}
