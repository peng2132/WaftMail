import assert from "node:assert/strict";
import test from "node:test";
import { createSanitizeCache, sanitizeInputs } from "../../src/lib/sanitizeCache.ts";

const OPTIONS = { allowRemoteImages: false, blockTrackers: true };
const PREVIEW = "data:image/png;base64,AAAA";

/** A freshly built message, as the reader makes one on every mount and refresh. */
function message(overrides = {}) {
  return {
    id: "msg-1",
    bodyVersion: 3,
    htmlBody: "<p>Hello <img src=\"cid:logo\"></p>",
    textBody: "Hello",
    attachments: [
      { id: "att-1", contentId: "<logo>", previewDataUrl: PREVIEW },
      { id: "att-2", contentId: null, previewDataUrl: null },
    ],
    ...overrides,
  };
}

function cacheWithCounter(limits = {}) {
  const cache = createSanitizeCache({
    maxEntries: 8,
    maxChars: 100_000,
    resultChars: (result) => result.html.length,
    ...limits,
  });
  let runs = 0;
  const sanitize = (msg, options = OPTIONS) => {
    const inputs = sanitizeInputs(msg, options);
    let result = cache.lookup(inputs);
    if (!result) {
      runs++;
      result = { html: "sanitized:" + inputs.rawHtml + "|" + inputs.inline.join(",") + "|" + inputs.key };
      cache.store(inputs, result);
    }
    return result;
  };
  return { cache, sanitize, runs: () => runs };
}

test("a new object for the same mail finds the stored result", () => {
  const { sanitize, runs } = cacheWithCounter();
  const first = sanitize(message());
  const second = sanitize(message());
  assert.equal(second, first);
  assert.equal(runs(), 1);
  // Fields the sanitizer never reads do not matter (marking the mail read replaces the object).
  assert.equal(sanitize(message({ isUnread: false, subject: "changed" })), first);
  assert.equal(runs(), 1);
});

test("the two switches, the id and the body version each have their own entry", () => {
  const { sanitize, runs } = cacheWithCounter();
  const base = sanitize(message());
  assert.notEqual(sanitize(message(), { allowRemoteImages: true, blockTrackers: true }), base);
  assert.notEqual(sanitize(message(), { allowRemoteImages: false, blockTrackers: false }), base);
  assert.notEqual(sanitize(message({ id: "msg-2" })), base);
  assert.notEqual(sanitize(message({ bodyVersion: 4 })), base);
  assert.equal(runs(), 5);
  assert.equal(sanitize(message()), base);
  assert.equal(runs(), 5);
});

test("an entry is not used when the body differs, even under the same id and version", () => {
  const { sanitize, runs } = cacheWithCounter();
  const first = sanitize(message());
  const other = sanitize(message({ htmlBody: "<p>Different</p>" }));
  assert.notEqual(other, first);
  assert.match(other.html, /Different/);
  assert.equal(runs(), 2);
  // The newer body replaced the entry; the older one is sanitized again rather than guessed.
  assert.match(sanitize(message()).html, /Hello/);
  assert.equal(runs(), 3);
});

test("the text body is the input when there is no HTML body", () => {
  const { sanitize, runs } = cacheWithCounter();
  const first = sanitize(message({ htmlBody: "", textBody: "plain one" }));
  assert.equal(sanitize(message({ htmlBody: "", textBody: "plain one" })), first);
  assert.notEqual(sanitize(message({ htmlBody: "", textBody: "plain two" })), first);
  // With an HTML body present the text body is not read at all.
  const html = sanitize(message({ id: "msg-9", textBody: "one" }));
  assert.equal(sanitize(message({ id: "msg-9", textBody: "two" })), html);
  assert.equal(runs(), 3);
});

test("inline images are part of the input: id, preview and order", () => {
  const { sanitize, runs } = cacheWithCounter();
  const first = sanitize(message());
  const variants = [
    [{ id: "att-1", contentId: "<logo>", previewDataUrl: PREVIEW + "B" }],
    [{ id: "att-1", contentId: "<other>", previewDataUrl: PREVIEW }],
    [],
    [
      { id: "att-1", contentId: "<logo>", previewDataUrl: PREVIEW },
      { id: "att-3", contentId: "<logo>", previewDataUrl: PREVIEW + "C" },
    ],
    [
      { id: "att-3", contentId: "<logo>", previewDataUrl: PREVIEW + "C" },
      { id: "att-1", contentId: "<logo>", previewDataUrl: PREVIEW },
    ],
  ];
  let expectedRuns = 1;
  for (const attachments of variants) {
    assert.notEqual(sanitize(message({ attachments })), first);
    assert.equal(runs(), ++expectedRuns);
  }
  // A preview that has not arrived is the same input as no inline image at all.
  const none = sanitize(message({ attachments: [] }));
  assert.equal(sanitize(message({ attachments: [{ id: "att-1", contentId: "<logo>", previewDataUrl: null }] })), none);
});

test("attachments the sanitizer ignores are ignored here too", () => {
  const withBoth = [{ id: "att-1", contentId: "<logo>", previewDataUrl: PREVIEW }];
  const inputs = (attachments) => sanitizeInputs(message({ attachments }), OPTIONS);
  assert.deepEqual(inputs(withBoth).inline, ["<logo>", PREVIEW]);
  // Only attachments with both a content id and a preview replace `cid:` images.
  for (const ignored of [
    { id: "x", contentId: "<x>", previewDataUrl: null },
    { id: "x", contentId: "<x>", previewDataUrl: "" },
    { id: "x", contentId: null, previewDataUrl: PREVIEW },
    { id: "x", contentId: "", previewDataUrl: PREVIEW },
    { id: "x", previewDataUrl: PREVIEW },
    { id: "x", filename: "report.pdf", size: 10 },
  ]) {
    assert.deepEqual(inputs([...withBoth, ignored]).inline, ["<logo>", PREVIEW]);
  }
  assert.deepEqual(inputs(undefined).inline, []);
  assert.deepEqual(inputs(null).inline, []);
});

test("keys cannot collide across the fields they are made of", () => {
  const key = (id, bodyVersion, allowRemoteImages, blockTrackers) =>
    sanitizeInputs(message({ id, bodyVersion }), { allowRemoteImages, blockTrackers }).key;
  const keys = new Set();
  for (const id of ["a", "a,1", '["a"', "a\u0000", "1"]) {
    for (const version of [0, 1, 10, 11]) {
      for (const allow of [true, false]) {
        for (const block of [true, false]) keys.add(key(id, version, allow, block));
      }
    }
  }
  assert.equal(keys.size, 5 * 4 * 2 * 2);
});

test("stays within its entry and size limits, dropping the least recently shown mail", () => {
  const { cache, sanitize, runs } = cacheWithCounter({ maxEntries: 3 });
  for (const id of ["m1", "m2", "m3"]) sanitize(message({ id }));
  sanitize(message({ id: "m1" })); // m1 is recent again
  sanitize(message({ id: "m4" })); // m2 leaves
  assert.equal(cache.size, 3);
  assert.equal(runs(), 4);
  sanitize(message({ id: "m1" }));
  sanitize(message({ id: "m3" }));
  assert.equal(runs(), 4);
  sanitize(message({ id: "m2" }));
  assert.equal(runs(), 5);

  const small = cacheWithCounter({ maxChars: 600 });
  small.sanitize(message({ id: "big", htmlBody: "x".repeat(400) })); // input + result exceed 600
  assert.equal(small.cache.size, 0);
  small.sanitize(message({ id: "big", htmlBody: "x".repeat(400) }));
  assert.equal(small.runs(), 2);
  small.sanitize(message({ id: "ok", htmlBody: "y".repeat(40) }));
  small.sanitize(message({ id: "ok", htmlBody: "y".repeat(40) }));
  assert.equal(small.runs(), 3);
  small.cache.clear();
  assert.equal(small.cache.size, 0);
});
