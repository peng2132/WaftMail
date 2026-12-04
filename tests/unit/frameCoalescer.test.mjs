import assert from "node:assert/strict";
import test from "node:test";
import { createFrameCoalescer, frameOrTimeout } from "../../src/lib/frameCoalescer.ts";

/** Frames that only advance when the test says so. */
function manualFrames() {
  let callbacks = [];
  return {
    schedule(callback) {
      callbacks.push(callback);
      return () => { callbacks = callbacks.filter((item) => item !== callback); };
    },
    frame() {
      const due = callbacks;
      callbacks = [];
      for (const callback of due) callback();
    },
    get pending() { return callbacks.length; },
  };
}

function setup() {
  const frames = manualFrames();
  const runs = [];
  const coalescer = createFrameCoalescer((arg) => runs.push(arg), frames.schedule);
  return { frames, runs, coalescer };
}

test("the first request of a frame runs at once", () => {
  const { runs, coalescer } = setup();
  coalescer.request("a");
  assert.deepEqual(runs, ["a"]);
});

test("further requests in the same frame become one run at the next frame, with the latest argument", () => {
  const { frames, runs, coalescer } = setup();
  coalescer.request("a");
  coalescer.request("b");
  coalescer.request("c");
  coalescer.request("d");
  assert.deepEqual(runs, ["a"]);
  frames.frame();
  assert.deepEqual(runs, ["a", "d"]);
});

test("at most one run per frame, and the last request is always followed by a run", () => {
  const { frames } = setup();
  let requested = 0;
  let runsThisFrame = 0;
  const seen = [];
  const counted = createFrameCoalescer((arg) => { runsThisFrame++; seen.push(arg); }, frames.schedule);
  // A deterministic burst pattern: 0–4 requests between frames, for 200 frames.
  for (let frame = 0; frame < 200; frame++) {
    const burst = (frame * 7 + 3) % 5;
    for (let i = 0; i < burst; i++) counted.request(++requested);
    assert.ok(runsThisFrame <= 1, "frame " + frame + " ran " + runsThisFrame + " times");
    runsThisFrame = 0;
    frames.frame();
    // The run made at the frame boundary belongs to the frame that starts there.
    assert.ok(runsThisFrame <= 1);
  }
  frames.frame();
  frames.frame();
  assert.equal(seen[seen.length - 1], requested, "the latest request was measured");
  assert.ok(seen.length < requested, "requests were folded: " + seen.length + " runs for " + requested);
  assert.equal(frames.pending, 0, "nothing stays scheduled when idle");
});

test("the frame in which a folded run happens counts as used", () => {
  const { frames, runs, coalescer } = setup();
  coalescer.request(1);
  coalescer.request(2);
  frames.frame(); // runs 2 at the start of the next frame
  coalescer.request(3); // same frame as that run: folded again
  assert.deepEqual(runs, [1, 2]);
  frames.frame();
  assert.deepEqual(runs, [1, 2, 3]);
  frames.frame(); // an idle frame ends the watch
  assert.equal(frames.pending, 0);
  coalescer.request(4); // a fresh frame: immediate again
  assert.deepEqual(runs, [1, 2, 3, 4]);
});

test("a request made after an idle frame runs at once", () => {
  const { frames, runs, coalescer } = setup();
  coalescer.request(1);
  frames.frame();
  coalescer.request(2);
  assert.deepEqual(runs, [1, 2]);
});

test("flush runs a folded request now and leaves nothing for the next frame", () => {
  const { frames, runs, coalescer } = setup();
  coalescer.flush();
  assert.deepEqual(runs, []);
  coalescer.request(1);
  coalescer.request(2);
  coalescer.flush();
  assert.deepEqual(runs, [1, 2]);
  frames.frame();
  assert.deepEqual(runs, [1, 2]);
});

test("cancel drops a folded request and starts over", () => {
  const { frames, runs, coalescer } = setup();
  coalescer.request(1);
  coalescer.request(2);
  coalescer.cancel();
  assert.equal(frames.pending, 0);
  frames.frame();
  assert.deepEqual(runs, [1]);
  coalescer.request(3);
  assert.deepEqual(runs, [1, 3]);
});

test("a request made from inside a run is folded, not run recursively", () => {
  const frames = manualFrames();
  const runs = [];
  const coalescer = createFrameCoalescer((arg) => {
    runs.push(arg);
    if (arg < 3) coalescer.request(arg + 1);
  }, frames.schedule);
  coalescer.request(1);
  assert.deepEqual(runs, [1]);
  frames.frame();
  assert.deepEqual(runs, [1, 2]);
  frames.frame();
  assert.deepEqual(runs, [1, 2, 3]);
});

test("a run that throws leaves the coalescer usable", () => {
  const frames = manualFrames();
  const runs = [];
  const coalescer = createFrameCoalescer((arg) => {
    if (arg === "bad") throw new Error("measure failed");
    runs.push(arg);
  }, frames.schedule);
  assert.throws(() => coalescer.request("bad"), /measure failed/);
  coalescer.request("a"); // same frame as the failed run
  frames.frame();
  assert.deepEqual(runs, ["a"]);
});

function fakeHost() {
  let handle = 0;
  const frames = new Map();
  const timers = new Map();
  return {
    host: {
      requestAnimationFrame(callback) { frames.set(++handle, callback); return handle; },
      cancelAnimationFrame(id) { frames.delete(id); },
      setTimeout(callback, ms) { timers.set(++handle, { callback, ms }); return handle; },
      clearTimeout(id) { timers.delete(id); },
    },
    frames,
    timers,
    fireFrame() { const [[id, callback]] = frames; frames.delete(id); callback(); },
    fireTimer() { const [[id, timer]] = timers; timers.delete(id); timer.callback(); },
  };
}

test("frameOrTimeout fires once on the animation frame and withdraws the timer", () => {
  const fake = fakeHost();
  let fired = 0;
  frameOrTimeout(fake.host, 100)(() => fired++);
  assert.equal(fake.frames.size, 1);
  assert.equal([...fake.timers.values()][0].ms, 100);
  fake.fireFrame();
  assert.equal(fired, 1);
  assert.equal(fake.timers.size, 0);
});

test("frameOrTimeout falls back to the timer when no frame comes (a hidden window)", () => {
  const fake = fakeHost();
  let fired = 0;
  frameOrTimeout(fake.host, 100)(() => fired++);
  fake.fireTimer();
  assert.equal(fired, 1);
  assert.equal(fake.frames.size, 0);
});

test("frameOrTimeout does not fire after it is withdrawn, nor twice", () => {
  const fake = fakeHost();
  let fired = 0;
  const withdraw = frameOrTimeout(fake.host, 100)(() => fired++);
  withdraw();
  assert.equal(fake.frames.size + fake.timers.size, 0);
  assert.equal(fired, 0);

  // Both callbacks already taken off their queues by the host: only the first counts.
  const late = fakeHost();
  frameOrTimeout(late.host, 100)(() => fired++);
  const frame = [...late.frames.values()][0];
  const timer = [...late.timers.values()][0].callback;
  frame();
  timer();
  assert.equal(fired, 1);
});

test("measurements in a hidden window still happen, one per fallback tick", () => {
  const fake = fakeHost();
  const runs = [];
  const coalescer = createFrameCoalescer((arg) => runs.push(arg), frameOrTimeout(fake.host, 100));
  coalescer.request(1);
  coalescer.request(2);
  coalescer.request(3);
  fake.fireTimer();
  assert.deepEqual(runs, [1, 3]);
});
