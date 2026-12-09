import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { findChromium, launchChromium } from "../../tests/browser/engines.mjs";

const executable = findChromium();
assert.ok(executable, "Chromium is required for the live website verification");
const browser = await launchChromium(executable);
const prefix = "https://github.com/peng2132/WaftMail/releases/download/v0.3.15/";
const expected = {
  dmg: prefix + "Waft_0.3.15_aarch64.dmg",
  "dmg-intel": prefix + "Waft_0.3.15_x64.dmg",
  exe: prefix + "Waft_0.3.15_x64-setup.exe",
  deb: prefix + "Waft_0.3.15_amd64.deb",
  appimage: prefix + "Waft_0.3.15_amd64.AppImage",
};

try {
  const page = await browser.openPage();
  await page.startErrorCapture();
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
      if (state?.origin === origin && state.version === "v0.3.15") break;
      await delay(200);
    }
    console.log(JSON.stringify(state));
    assert.equal(state?.origin, origin);
    assert.equal(state?.script, "/assets/main-D5ONVSC6.js");
    assert.equal(state?.version, "v0.3.15");
    assert.deepEqual(state.assets, expected);
  }
  assert.deepEqual(page.getApplicationErrors(), []);
  console.log("Both public domains display v0.3.15 and all five verified direct links.");
} finally {
  await browser.close();
}
