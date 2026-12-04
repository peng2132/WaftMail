import assert from "node:assert/strict";
import test from "node:test";
import { UI_LANGUAGES } from "../../src/i18n/languages.ts";
import { availableEngines, buildTestBundle } from "./engines.mjs";

let bundle;
for (const engine of availableEngines()) {
  test(engine.name + ": protects and explains mail in all six interface languages", async (t) => {
    if (!engine.path) {
      if (process.env.WAFT_REQUIRE_BROWSER === "1") assert.fail(engine.missing);
      t.skip(engine.missing);
      return;
    }
    const code = await (bundle ??= buildTestBundle("security-languages.ts", "__waftSecurityLanguages"));
    const browser = await engine.launch();
    try {
      const page = await browser.openPage();
      await page.evaluate(code + "\n;void 0");
      for (const { value: language } of UI_LANGUAGES) {
        const result = JSON.parse(await page.evaluate(
          "__waftSecurityLanguages.inspect(" + JSON.stringify(language) + ")",
        ));
        const translated = language !== "zh-CN";
        assert.deepEqual(result, {
          language,
          heading: true,
          summaryShowsBothReasons: true,
          rawChineseSummary: !translated,
          keepsAddresses: true,
          attachment: true,
          tracker: true,
          legacyNoteVisible: !translated,
          linkTranslated: translated,
          otpTranslated: translated,
        }, language);
      }
    } finally {
      await browser.close();
    }
  });
}
