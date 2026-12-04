import { createLruCache } from "./lru.ts";

export interface SanitizeCacheMessage {
  id: string;
  bodyVersion?: number;
  htmlBody: string;
  textBody: string;
  attachments?: ReadonlyArray<{
    contentId?: string | null;
    previewDataUrl?: string | null;
  }> | null;
}

export interface SanitizeCacheOptions {
  allowRemoteImages: boolean;
  blockTrackers: boolean;
}

/**
 * Everything the sanitizer's output depends on. `key` finds the entry; `rawHtml` and
 * `inline` are compared in full before an entry is reused.
 */
export interface SanitizeInputs {
  key: string;
  /** The text handed to the sanitizer. */
  rawHtml: string;
  /** contentId, previewDataUrl, contentId, previewDataUrl… in attachment order. */
  inline: string[];
}

/**
 * The sanitizer reads the body, the two switches and, from the attachments, only the
 * content id and preview of those that have both (they replace `cid:` images, the last
 * one winning when an id repeats — hence the order is kept).
 */
export function sanitizeInputs(
  message: SanitizeCacheMessage,
  options: SanitizeCacheOptions
): SanitizeInputs {
  const inline: string[] = [];
  for (const attachment of message.attachments ?? []) {
    if (attachment.contentId && attachment.previewDataUrl) {
      inline.push(attachment.contentId, attachment.previewDataUrl);
    }
  }
  return {
    key: JSON.stringify([
      message.id,
      message.bodyVersion ?? null,
      options.allowRemoteImages ? 1 : 0,
      options.blockTrackers ? 1 : 0,
    ]),
    rawHtml: message.htmlBody || message.textBody,
    inline,
  };
}

function sameStrings(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface SanitizeCache<R> {
  /** The result stored for these exact inputs, if any. */
  lookup(inputs: SanitizeInputs): R | undefined;
  store(inputs: SanitizeInputs, result: R): void;
  clear(): void;
  readonly size: number;
}

/**
 * Remembers sanitized mail by message id, body version and the two switches. Reopening a
 * mail, or a refresh that hands back a new object for the same mail, finds its entry; the
 * entry is only used when the body text and the inline images are the same, character for
 * character, as the ones it was made from.
 */
export function createSanitizeCache<R>(options: {
  maxEntries: number;
  /** Budget in UTF-16 code units over the kept inputs and results. */
  maxChars: number;
  resultChars: (result: R) => number;
}): SanitizeCache<R> {
  const entries = createLruCache<string, { rawHtml: string; inline: string[]; result: R }>({
    maxEntries: options.maxEntries,
    maxWeight: options.maxChars,
    weigh: (entry) =>
      entry.rawHtml.length +
      entry.inline.reduce((sum, text) => sum + text.length, 0) +
      options.resultChars(entry.result),
  });
  return {
    lookup(inputs) {
      const entry = entries.get(inputs.key);
      if (!entry) return undefined;
      return entry.rawHtml === inputs.rawHtml && sameStrings(entry.inline, inputs.inline)
        ? entry.result
        : undefined;
    },
    store(inputs, result) {
      entries.set(inputs.key, { rawHtml: inputs.rawHtml, inline: inputs.inline, result });
    },
    clear: () => entries.clear(),
    get size() {
      return entries.size;
    },
  };
}
