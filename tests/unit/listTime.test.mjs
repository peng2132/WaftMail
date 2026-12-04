// The mail list's kept date formatters against the plain Intl calls they replace
// (tests/support/plainListTime.ts). Languages are always passed explicitly. Time zones are
// set through process.env.TZ while the tests run; where a platform does not let a running
// Node process change its zone, those cases are skipped with a note and the comparisons
// still run in whatever zone the machine is in.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
  formatClockTime,
  formatFullDate,
  formatListTime,
  formatMinutesAgo,
  formatMonthDay,
  withYearWhenOlder,
} from "../../src/lib/listTime.ts";
import { formatListTimePlainly } from "../support/plainListTime.ts";
import { seededRandom } from "../support/random.ts";

// The six interface languages, as `getUiLanguage()` returns them.
const LANGUAGES = ["zh-CN", "zh-Hant", "en", "ja", "fr", "es"];
// Each zone with its `getTimezoneOffset()` on 1 July 2026, to check the zone is in effect.
const ZONE_OFFSETS = {
  "UTC": 0,
  "Asia/Shanghai": -480,
  "Asia/Tokyo": -540,
  "Asia/Kolkata": -330, // +05:30
  "Asia/Kathmandu": -345, // +05:45
  "Australia/Lord_Howe": -630, // half-hour daylight saving
  "Europe/Paris": -120,
  "America/New_York": 240,
  "America/Los_Angeles": 420,
  "America/St_Johns": 150, // -03:30 with daylight saving
  "Pacific/Kiritimati": -840, // +14:00
  "Pacific/Pago_Pago": 660, // -11:00
  "Pacific/Apia": -780, // skipped a calendar day in 2011
};
const TIME_ZONES = Object.keys(ZONE_OFFSETS);
const uiText = (source) => "«" + source + "»";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

const originalZone = process.env.TZ;
after(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

/** Moves the process to `zone`; false when this platform did not follow. */
function enterTimeZone(zone) {
  process.env.TZ = zone;
  return new Date("2026-07-01T00:00:00Z").getTimezoneOffset() === ZONE_OFFSETS[zone];
}

/** The zones this process can be moved to, and a note for the rest. */
function usableZones(t, zones = TIME_ZONES) {
  const usable = zones.filter(enterTimeZone);
  if (usable.length < zones.length) {
    t.diagnostic(
      "process.env.TZ did not take effect for: " + zones.filter((zone) => !usable.includes(zone)).join(", ") +
      " — those time zones are not covered on this platform"
    );
  }
  return usable;
}

/** "Now" moments that sit on and around midnight, daylight-saving changes and year ends. */
const NOW_MOMENTS = [
  "2026-12-01T03:04:05Z",
  "2026-01-01T00:00:30Z",
  "2026-03-08T09:59:00Z", // US spring forward (02:00 EST)
  "2026-03-08T10:01:00Z",
  "2026-03-29T00:59:30Z", // EU spring forward
  "2026-03-29T01:00:30Z",
  "2026-10-25T00:59:30Z", // EU fall back
  "2026-10-25T01:30:00Z",
  "2026-11-01T05:59:00Z", // US fall back
  "2026-11-01T06:30:00Z",
  "2026-04-04T15:30:00Z", // Lord Howe fall back
  "2026-10-03T15:30:00Z", // Lord Howe spring forward
  "2024-02-29T23:59:59Z",
  "2011-12-30T12:00:00Z", // the day Apia skipped
  "2027-06-15T12:00:00Z",
].map((iso) => Date.parse(iso));

function mailMoments(now, random) {
  const offsets = [
    0, 1, 59_999, MINUTE, MINUTE + 1, 59 * MINUTE + 59_999, HOUR - 1, HOUR, HOUR + 1,
    2 * HOUR, 6 * HOUR, 12 * HOUR, 23 * HOUR, DAY - 1, DAY, DAY + 1, 36 * HOUR, 2 * DAY - 1, 2 * DAY,
    3 * DAY, 7 * DAY, 31 * DAY, 200 * DAY, 366 * DAY, 3000 * DAY,
    -1, -MINUTE, -HOUR, -DAY, // a clock that runs ahead
  ];
  const moments = offsets.map((offset) => now - offset);
  for (let i = 0; i < 40; i++) moments.push(now - random.int(0, 3 * DAY));
  for (let i = 0; i < 10; i++) moments.push(now - random.int(0, 2000 * DAY));
  return moments;
}

function compare(now, ms, language, label) {
  const expected = formatListTimePlainly(ms, now, language, uiText);
  const actual = formatListTime(ms, now, language, uiText);
  assert.equal(actual, expected, label + " " + language + " now=" + new Date(now).toISOString() + " mail=" + new Date(ms).toISOString());
}

function compareEverything(label, random) {
  let compared = 0;
  for (const now of NOW_MOMENTS) {
    for (const ms of mailMoments(now, random)) {
      for (const language of LANGUAGES) {
        compare(now, ms, language, label);
        compared++;
      }
    }
  }
  return compared;
}

test("the mail list shows the same time as the plain Intl calls, in every language", () => {
  // In whatever zone the process happens to be in.
  assert.ok(compareEverything("machine zone", seededRandom(5)) > 5000);
});

test("…and in every time zone", (t) => {
  const zones = usableZones(t);
  if (zones.length === 0) return t.skip("this platform does not let a running process change its time zone");
  const random = seededRandom(7);
  let compared = 0;
  for (const zone of zones) {
    assert.ok(enterTimeZone(zone));
    compared += compareEverything(zone, random);
  }
  assert.ok(compared > 5000 * zones.length);
});

test("kept formatters follow a change of the system time zone, as a new formatter does", (t) => {
  // Fill the caches in one zone, then move: a formatter built per call always uses the
  // current zone, and a kept one must too.
  const zones = usableZones(t, ["Asia/Shanghai", "America/Los_Angeles", "Asia/Kolkata", "UTC", "America/New_York"]);
  if (zones.length < 2) return t.skip("this platform does not let a running process change its time zone");
  const now = Date.parse("2026-12-01T03:04:05Z");
  const mails = [now - 2 * HOUR, now - 5 * HOUR, now - 30 * HOUR, now - 9 * DAY];
  const clock = new Set();
  for (const zone of [...zones, zones[0]]) {
    assert.ok(enterTimeZone(zone));
    for (const ms of mails) {
      for (const language of LANGUAGES) compare(now, ms, language, "after moving to " + zone);
    }
    clock.add(formatClockTime("en", new Date(now)));
  }
  assert.equal(clock.size, zones.length, "each zone showed its own time of day");
  if (enterTimeZone("Asia/Shanghai")) {
    assert.equal(formatClockTime("en", new Date("2026-12-01T03:04:05Z")), "11:04");
  }
  if (enterTimeZone("America/New_York")) {
    assert.equal(formatClockTime("en", new Date("2026-12-01T03:04:05Z")), "22:04");
    assert.equal(formatMonthDay("en", new Date("2026-12-01T03:04:05Z")), "11/30");
  }
});

test("each helper returns what the call it replaces returns", (t) => {
  const random = seededRandom(99);
  const zones = usableZones(t, ["Asia/Shanghai", "Europe/Paris", "America/St_Johns"]);
  // Without a zone to move to, once in the machine's own.
  for (const zone of zones.length ? zones : [null]) {
    if (zone) assert.ok(enterTimeZone(zone));
    for (let i = 0; i < 400; i++) {
      const date = new Date(Date.parse("2020-01-01T00:00:00Z") + random.int(0, 3000 * DAY / 1000) * 1000);
      for (const language of LANGUAGES) {
        assert.equal(
          formatClockTime(language, date),
          date.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit", hour12: false })
        );
        assert.equal(
          formatMonthDay(language, date),
          date.toLocaleDateString(language, { month: "numeric", day: "numeric" })
        );
        assert.equal(
          formatFullDate(language, date),
          date.toLocaleDateString(language, { year: "numeric", month: "numeric", day: "numeric" })
        );
      }
    }
  }
  for (const language of LANGUAGES) {
    for (let minutes = 0; minutes <= 60; minutes++) {
      assert.equal(
        formatMinutesAgo(language, minutes),
        new Intl.RelativeTimeFormat(language, { style: "short" }).format(-minutes, "minute")
      );
    }
  }
});

test("dates the shortcut cannot handle exactly fall back to the plain call", () => {
  // Local mean time (an offset with seconds in it) applies in most zones around 1900;
  // try one where it certainly does, and carry on in the machine's zone otherwise.
  enterTimeZone("Asia/Shanghai");
  const odd = [
    new Date(NaN),
    new Date(8.64e15), // the last representable moment
    new Date(-8.64e15),
    new Date("1900-01-01T00:00:00Z"),
    new Date("1850-06-01T12:00:00Z"),
    new Date("1970-01-01T00:00:00Z"),
  ];
  for (const date of odd) {
    for (const language of LANGUAGES) {
      assert.equal(
        formatClockTime(language, date),
        date.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit", hour12: false }),
        String(date)
      );
      assert.equal(
        formatMonthDay(language, date),
        date.toLocaleDateString(language, { month: "numeric", day: "numeric" }),
        String(date)
      );
      assert.equal(
        formatFullDate(language, date),
        date.toLocaleDateString(language, { year: "numeric", month: "numeric", day: "numeric" }),
        String(date)
      );
    }
  }
  // A missing date reads "Invalid Date", as with the plain calls.
  for (const language of LANGUAGES) {
    const now = Date.parse("2026-12-01T03:04:05Z");
    assert.equal(formatListTime(NaN, now, language, uiText), formatListTimePlainly(NaN, now, language, uiText));
    assert.equal(formatListTime(now, NaN, language, uiText), formatListTimePlainly(now, NaN, language, uiText));
  }
});

test("an unsupported language tag fails the same way as the plain call", () => {
  const date = new Date("2026-12-01T03:04:05Z");
  assert.throws(() => date.toLocaleTimeString("not a tag"), RangeError);
  assert.throws(() => formatClockTime("not a tag", date), RangeError);
  assert.throws(() => formatMonthDay("not a tag", date), RangeError);
  assert.throws(() => formatFullDate("not a tag", date), RangeError);
  assert.throws(() => formatMinutesAgo("not a tag", 5), RangeError);
});

test("mail from another year shows the year; mail from this year does not", (t) => {
  if (!enterTimeZone("Asia/Shanghai")) return t.skip("this platform does not let a running process change its time zone");
  const now = Date.parse("2026-12-03T04:00:00Z"); // 3 December 2026, 12:00 in Shanghai
  const lastYear = Date.parse("2025-12-31T08:29:00Z"); // 31 December 2025, 16:29
  const thisYear = Date.parse("2026-01-01T02:00:00Z"); // 1 January 2026, 10:00
  const expected = {
    "zh-CN": ["2025/12/31", "1/1"],
    "zh-Hant": ["2025/12/31", "1/1"],
    en: ["12/31/2025", "1/1"],
    ja: ["2025/12/31", "1/1"],
    fr: ["31/12/2025", "01/01"],
    es: ["31/12/2025", "1/1"],
  };
  for (const [language, [older, recent]] of Object.entries(expected)) {
    assert.equal(formatListTime(lastYear, now, language, uiText), older, language);
    assert.equal(formatListTime(thisYear, now, language, uiText), recent, language);
  }
  // Across New Year: yesterday stays "yesterday", the day before shows its year.
  const newYear = Date.parse("2027-01-01T04:00:00Z");
  assert.equal(formatListTime(Date.parse("2026-12-31T04:00:00Z"), newYear, "zh-CN", uiText), "«昨天»");
  assert.equal(formatListTime(Date.parse("2026-12-30T04:00:00Z"), newYear, "zh-CN", uiText), "2026/12/30");
});

test("reader dates gain the year only for mail from another year", () => {
  const now = Date.parse("2026-06-15T12:00:00Z");
  const base = { month: "short", day: "numeric" };
  assert.deepEqual(withYearWhenOlder(Date.parse("2026-02-01T12:00:00Z"), base, now), base);
  assert.deepEqual(withYearWhenOlder(Date.parse("2025-02-01T12:00:00Z"), base, now), { year: "numeric", ...base });
  assert.deepEqual(withYearWhenOlder(Date.parse("2027-02-01T12:00:00Z"), base, now), { year: "numeric", ...base });
});
