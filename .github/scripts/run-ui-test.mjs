// Runs `node --test <arguments>` and, when it fails, once more.
//
// The interface tests drive a real browser on a shared runner, where a rare layout or
// pointer timing miss fails a test that passes when repeated. Repeating the one test file
// here takes seconds; repeating the whole platform job takes a quarter of an hour. A test
// that fails twice still fails the step, and every repeat is reported as a warning so a
// test that needs them often stays visible.
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const what = args.filter((arg) => arg.endsWith(".test.mjs")).join(" ") || args.join(" ");
const attempts = 2;

for (let attempt = 1; attempt <= attempts; attempt += 1) {
  const run = spawnSync(process.execPath, ["--test", ...args], { stdio: "inherit" });
  if (run.error) throw run.error;
  if (run.status === 0) process.exit(0);
  if (attempt === attempts) process.exit(run.status ?? 1);
  console.log(`::warning title=Interface test repeated::${what} failed on attempt ${attempt} and is being run again.`);
}
