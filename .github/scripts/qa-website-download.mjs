import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { findChromium, launchChromium } from "../../tests/browser/engines.mjs";

const executable = findChromium();
assert.ok(executable, "Chromium is required for the live website verification");
const browser = await launchChromium(executable);
const prefix = "https://github.com/peng2132/WaftMail/releases/download/v0.4.8/";
const expected = {
  dmg: prefix + "Waft_0.4.8_aarch64.dmg",
  "dmg-intel": prefix + "Waft_0.4.8_x64.dmg",
  exe: prefix + "Waft_0.4.8_x64-setup.exe",
  deb: prefix + "Waft_0.4.8_amd64.deb",
  appimage: prefix + "Waft_0.4.8_amd64.AppImage",
};

try {
  const page = await browser.openPage();
  await page.startErrorCapture();
  let limited = 0;
  for (const origin of ["https://waftmail.app", "https://www.waftmail.app"]) {
    await page.evaluate("location.assign(" + JSON.stringify(origin + "/#download") + ")");
    const end = Date.now() + 20_000;
    let state;
    while (Date.now() < end) {
      try {
        state = await page.evaluate("(() => ({origin:location.origin,version:document.querySelector('[data-version]')?.textContent.trim(),script:[...document.scripts].find(s=>s.src.includes('/assets/main-'))?.getAttribute('src'),assets:Object.fromEntries([...document.querySelectorAll('a[data-asset]')].map(a=>[a.dataset.asset,a.href])),github:performance.getEntriesByType('resource').filter(entry=>entry.name.includes('api.github.com')).map(entry=>({status:entry.responseStatus,duration:entry.duration}))}))()");
      } catch (error) {
        if (!/context|navigat/i.test(error.message)) throw error;
      }
      if (state?.origin === origin && (state.version === "v0.4.8" || state.github?.some(r => r.status === 403 || r.status === 429))) break;
      await delay(200);
    }
    console.log(JSON.stringify(state));
    assert.equal(state?.origin, origin);
    assert.equal(state?.script, "/assets/main-DVaGOr_V.js");
    if (state.github?.some(r => r.status === 403 || r.status === 429)) {
      assert.deepEqual(state.assets, Object.fromEntries(Object.keys(expected).map(k => [k, "https://github.com/peng2132/WaftMail/releases/latest"])));
      console.log("GitHub metadata request refused on this runner. All five buttons retained the latest release fallback.", origin);
      limited++;
      continue;
    }
    assert.equal(state?.version, "v0.4.8");
    assert.deepEqual(state.assets, expected);
  }
  assert.deepEqual(page.getApplicationErrors(), []);
  console.log("Live browser checks with direct links:", 2-limited, "with GitHub rate-limit fallback:", limited);
} finally {
  await browser.close();
}
