// The fast paths of the reading path against the plain ones, in real browser engines: the
// cached sanitizer against the sanitizer called directly, cached dark-mode preparation
// against uncached, the remembered ancestor lookup of the dark-mode pass against the plain
// walk, lazily built error-message patterns against eagerly built ones, kept date
// formatters against the plain Intl calls. The page-side code is entry.ts; both sides of
// every comparison are the current code.
//
// WebKit is the engine the application runs in on macOS and Linux, Chromium the one on
// Windows. An engine that is not installed is skipped with a note; set WAFT_REQUIRE_BROWSER=1
// to make a missing engine a failure instead.

import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { availableEngines, buildTestBundle } from "./engines.mjs";

const SUITES = ["sanitize", "darkLayer1", "darkLayer2", "catalog", "jsonEqual"];
// Time zone, and what `getTimezoneOffset()` must say on 1 July 2026 once it is in effect.
const TIME_ZONES = [
  ["Asia/Shanghai", -480],
  ["America/Los_Angeles", 420],
  ["Asia/Kolkata", -330],
  ["Europe/Paris", -120],
  ["Australia/Lord_Howe", -630],
  ["UTC", 0],
  ["Asia/Shanghai", -480],
];
const requireBrowser = process.env.WAFT_REQUIRE_BROWSER === "1";

let bundle;
const bundleOnce = () => (bundle ??= buildTestBundle());

describe("in a real browser engine", { concurrency: true }, () => {
  for (const engine of availableEngines()) {
    test(`${engine.name}: fast paths give the same results as the plain ones`, { timeout: 120_000 }, async (t) => {
      if (!engine.path) {
        if (requireBrowser) assert.fail(engine.missing);
        t.skip(engine.missing);
        return;
      }
      const code = await bundleOnce();
      const browser = await engine.launch();
      try {
        const load = async (options) => {
          const opened = await browser.openPage(options);
          await opened.evaluate(code + "\n;void 0");
          return opened;
        };
        const runOn = async (target, name) =>
          JSON.parse(await target.evaluate(`__waftBrowserTests.run(${JSON.stringify(name)})`));
        const page = await load();
        const environment = JSON.parse(await page.evaluate("__waftBrowserTests.environment()"));
        t.diagnostic(`${engine.name}: ${environment.userAgent} — ${environment.mails} synthetic mails`);

        const run = (name) => runOn(page, name);

        for (const name of SUITES) {
          await t.test(name, async (st) => {
            const result = await run(name);
            st.diagnostic(`${result.checks} checks in ${result.ms} ms ${JSON.stringify(result.notes)}`);
            assert.deepEqual(result.failures, []);
            assert.ok(result.checks > 0);
            if (name === "sanitize") {
              // Three equal messages per case are sanitized once.
              assert.equal(result.notes.cacheHits, 2 * result.notes.sanitizerRuns);
            }
            if (name === "darkLayer2") {
              assert.ok(result.notes.framesChangedByLayer2 > 50, "layer 2 must have had work to do");
              assert.ok(result.notes.framesWithMailStyleSheet > 60, "mail style sheets must reach the frame");
              assert.ok(result.notes.framesOnPlainWalk >= 12, "mail with :has() must be among the cases");
              assert.ok(
                result.notes.computedStyleReadsRemembered < result.notes.computedStyleReadsPlainWalk,
                "the ancestor lookup must read fewer computed styles"
              );
            }
          });
        }

        // Chromium can move a running page to another time zone, which is the case the kept
        // formatters must survive. This WebKit build fixes the zone when a page starts, so
        // there each zone gets a page of its own.
        const zoneTest = browser.liveTimeZone
          ? "listTime across changes of the system time zone"
          : "listTime in each time zone";
        await t.test(zoneTest, async (st) => {
          const samples = [];
          for (const [zone, julyOffset] of TIME_ZONES) {
            let target = page;
            if (browser.liveTimeZone) await page.setTimeZone(zone);
            else target = await load({ timeZone: zone });
            const result = await runOn(target, "listTime");
            assert.equal(result.notes.julyOffsetMinutes, julyOffset, `${zone} must be in effect in the page`);
            assert.deepEqual(result.failures, [], zone);
            assert.ok(result.checks > 1000);
            samples.push(`${zone} ${result.notes.sample}`);
          }
          st.diagnostic(samples.join(", "));
          // Each zone showed its own time of day.
          assert.equal(new Set(samples.map((sample) => sample.split(" ")[1])).size, 5);
        });
      } finally {
        await browser.close();
      }
    });
  }
});
