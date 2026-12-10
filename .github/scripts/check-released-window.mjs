// Talks to the installed Waft page over the WebView2 debugging port, for the check that a
// window released in the background comes back where it was.
//   pick <port>            opens a conversation that was not open and prints its id
//   selected <port> <id>   waits until the page (a rebuilt one) shows that conversation
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";

const [action, port, expected] = process.argv.slice(2);
assert.ok(["pick", "selected"].includes(action) && /^\d+$/.test(port ?? ""), "Usage: pick <port> | selected <port> <id>");

async function connect() {
  const deadline = Date.now() + 45_000;
  for (;;) {
    try {
      const targets = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
      const page = targets.find((target) => target.type === "page"
        && /^(?:https?:\/\/tauri\.localhost(?:\/|$)|tauri:)/.test(target.url));
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
          socket.addEventListener("open", resolve, { once: true });
          socket.addEventListener("error", reject, { once: true });
        });
        return socket;
      }
    } catch {
      // The page is still starting.
    }
    if (Date.now() > deadline) throw new Error("The Waft page did not appear on the debugging port.");
    await delay(250);
  }
}

const socket = await connect();
let sent = 0;
function evaluate(expression) {
  const id = ++sent;
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      socket.removeEventListener("message", onMessage);
      if (message.error || message.result?.exceptionDetails) {
        reject(new Error(JSON.stringify(message.error ?? message.result.exceptionDetails)));
      } else {
        resolve(message.result.result.value);
      }
    };
    socket.addEventListener("message", onMessage);
    socket.send(JSON.stringify({ id, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
  });
}

async function waitFor(expression, accepts, description) {
  const deadline = Date.now() + 30_000;
  let value;
  while (Date.now() < deadline) {
    value = await evaluate(expression).catch((error) => String(error));
    if (accepts(value)) return value;
    await delay(200);
  }
  throw new Error(description + ": " + JSON.stringify(value));
}

const open = `(document.querySelector('[data-thread-id] [aria-current="true"]')?.closest('[data-thread-id]')?.dataset.threadId ?? null)`;
try {
  if (action === "pick") {
    // The welcome and the tour keep a page from being released; the earlier checks ended both.
    await waitFor("localStorage.getItem('waftmail.firstRun.intro') + '/' + localStorage.getItem('waftmail.firstRun.tour')",
      (value) => value === "1/1", "The first-run welcome is still pending");
    await waitFor("document.querySelectorAll('[data-thread-id] [role=button]').length", (count) => count >= 3,
      "The synthetic inbox did not list three conversations");
    const id = await evaluate(`(() => {
      const rows = [...document.querySelectorAll('[data-thread-id]')];
      const row = rows.slice(1).reverse().find((candidate) => !candidate.querySelector('[aria-current="true"]'));
      row.querySelector('[role=button]').click();
      return row.dataset.threadId;
    })()`);
    await waitFor(open, (value) => value === id, "The conversation did not open");
    console.log(id);
  } else {
    assert.ok(expected, "Name the conversation that should be open.");
    await waitFor(open, (value) => value === expected, "The rebuilt window does not show conversation " + expected);
    console.log(expected);
  }
} finally {
  socket.close();
}
