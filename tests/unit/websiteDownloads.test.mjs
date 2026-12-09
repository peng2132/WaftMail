import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("website installer links open the latest release until GitHub returns verified assets", () => {
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  const latestRelease = "https://github.com/peng2132/WaftMail/releases/latest";
  const downloadButtons = [...html.matchAll(/<a [^>]*data-asset="([^"]+)" href="([^"]+)"/g)];
  assert.deepEqual(downloadButtons.map(([, platform]) => platform), ["dmg", "dmg-intel", "exe", "deb", "appimage"]);
  for (const [, platform, url] of downloadButtons) assert.equal(url, latestRelease, platform);
  const primaryButtons = [...html.matchAll(/<a [^>]*href="([^"]+)" data-download>/g)];
  assert.deepEqual(primaryButtons.map(([, url]) => url), [latestRelease, latestRelease]);
  assert.match(html, /<b data-version[^>]*><\/b>/, "the displayed version must come from release metadata");
});
