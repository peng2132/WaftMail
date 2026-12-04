import assert from "node:assert/strict";
import test from "node:test";
import { createAncestorResolver, createAncestorWalker, cssMayUseHas } from "../../src/lib/ancestorMemo.ts";
import { seededRandom } from "../support/random.ts";

/**
 * The lookup as the dark-mode pass wrote it before: for one element, walk up from its parent
 * to the document element and take the first background that is opaque enough.
 */
function oldAncestorLookup(element, root, backgroundOf) {
  let found = null;
  let parent = element.parent;
  while (parent && parent !== root) {
    const pbg = backgroundOf(parent);
    if (pbg !== null) {
      found = pbg;
      break;
    }
    parent = parent.parent;
  }
  return found;
}

/** A random tree in document order; some nodes paint a background. */
function randomTree(random, size) {
  const root = { id: 0, parent: null, background: null };
  const body = { id: 1, parent: root, background: random.chance(0.2) ? "body" : null };
  const nodes = [body];
  const order = [];
  for (let id = 2; id < size + 2; id++) {
    // Mostly deep chains, sometimes a jump back up, like nested tables in mail.
    const parent = random.chance(0.7) ? nodes[nodes.length - 1] : random.pick(nodes);
    const node = { id, parent, background: random.chance(0.18) ? "bg" + id : null };
    nodes.push(node);
    order.push(node);
  }
  return { root, body, order };
}

function lookupFor(root, counter) {
  return {
    parentOf: (node) => node.parent,
    isBoundary: (node) => node === root,
    valueOf: (node) => {
      counter.calls++;
      return node.background;
    },
  };
}

test("the remembered lookup gives the old walk's answer for every element of random trees", () => {
  const random = seededRandom(4000);
  let oldCalls = 0;
  let newCalls = 0;
  for (let round = 0; round < 60; round++) {
    const { root, order } = randomTree(random, random.int(1, 400));
    const walkerCounter = { calls: 0 };
    const resolverCounter = { calls: 0 };
    const oldCounter = { calls: 0 };
    const walk = createAncestorWalker(lookupFor(root, walkerCounter));
    const resolve = createAncestorResolver(lookupFor(root, resolverCounter));
    for (const element of order) {
      const expected = oldAncestorLookup(element, root, (node) => {
        oldCounter.calls++;
        return node.background;
      });
      assert.equal(walk(element.parent), expected);
      assert.equal(resolve(element.parent), expected);
    }
    assert.equal(walkerCounter.calls, oldCounter.calls, "the plain walk asks exactly as the old loop did");
    assert.ok(resolverCounter.calls <= order.length + 1, "each node is asked at most once");
    oldCalls += oldCounter.calls;
    newCalls += resolverCounter.calls;
  }
  assert.ok(newCalls * 3 < oldCalls, "asked " + newCalls + " times instead of " + oldCalls);
});

test("asks each ancestor once, in the order the old walk first reached it", () => {
  // body > a > b > c, with two children under c.
  const root = { id: "html", parent: null, background: null };
  const body = { id: "body", parent: root, background: null };
  const a = { id: "a", parent: body, background: "A" };
  const b = { id: "b", parent: a, background: null };
  const c = { id: "c", parent: b, background: null };
  const asked = [];
  const resolve = createAncestorResolver({
    parentOf: (node) => node.parent,
    isBoundary: (node) => node === root,
    valueOf: (node) => { asked.push(node.id); return node.background; },
  });
  assert.equal(resolve(c), "A");
  assert.deepEqual(asked, ["c", "b", "a"]);
  assert.equal(resolve(c), "A");
  assert.equal(resolve(b), "A");
  assert.equal(resolve(a), "A");
  assert.deepEqual(asked, ["c", "b", "a"]);
  assert.equal(resolve(body), null);
  assert.deepEqual(asked, ["c", "b", "a", "body"]);
});

test("stops below the document element and copes with no parent", () => {
  const root = { parent: null, background: "ROOT" };
  const body = { parent: root, background: null };
  const child = { parent: body, background: null };
  for (const create of [createAncestorWalker, createAncestorResolver]) {
    const nearest = create({
      parentOf: (node) => node.parent,
      isBoundary: (node) => node === root,
      valueOf: (node) => node.background,
    });
    assert.equal(nearest(child), null, "the document element's own background is never used");
    assert.equal(nearest(root), null);
    assert.equal(nearest(null), null);
    assert.equal(nearest(undefined), null);
    const detached = { parent: null, background: null };
    assert.equal(nearest(detached), null);
  }
});

test("an answer of 'none' is remembered too", () => {
  const root = { parent: null };
  const body = { parent: root };
  const a = { parent: body };
  const b = { parent: a };
  let calls = 0;
  const resolve = createAncestorResolver({
    parentOf: (node) => node.parent,
    isBoundary: (node) => node === root,
    valueOf: () => { calls++; return null; },
  });
  assert.equal(resolve(b), null);
  assert.equal(calls, 3);
  assert.equal(resolve(b), null);
  assert.equal(resolve(a), null);
  assert.equal(calls, 3);
});

test("the remembered lookup is only right while backgrounds stay put — the reason for the :has() check", () => {
  // A descendant's change restyles its ancestor, as `:has()` allows.
  const root = { parent: null, background: null };
  const body = { parent: root, background: null };
  const wrap = { parent: body, background: null };
  const first = { parent: wrap, background: null };
  const second = { parent: wrap, background: null };
  const lookup = {
    parentOf: (node) => node.parent,
    isBoundary: (node) => node === root,
    valueOf: (node) => node.background,
  };
  const walk = createAncestorWalker(lookup);
  const resolve = createAncestorResolver(lookup);
  assert.equal(walk(first.parent), null);
  assert.equal(resolve(first.parent), null);
  wrap.background = "restyled by :has()";
  assert.equal(walk(second.parent), "restyled by :has()");
  assert.equal(resolve(second.parent), null, "the remembered answer is stale here, so such mail must use the plain walk");
});

test("finds :has( in a style sheet however it is written", () => {
  for (const css of [
    ".a:has(.b) { color: red }",
    ".a:HAS(> img) { color: red }",
    ".a:Has(+ .b){}",
    "td:not(:has(a)) {}",
    "@supports selector(:has(a)) { .x { color: red } }",
    ".a:h\\61s(.b) {}",
    ".a:h\\61 s(.b) {}",
    ".a:\\68\\61\\73(.b) {}",
    ".a:\\000068as(.b) {}",
    ".a:\\48 \\41 \\53 (.b) {}",
    ".a:ha\\73\r\n(.b) {}",
    ".a:ha\\73\t(.b) {}",
    ".a:\\has(.b) {}",
  ]) {
    assert.equal(cssMayUseHas(css), true, css);
  }
});

test("ordinary mail style sheets are not mistaken for :has()", () => {
  for (const css of [
    "",
    "body { margin: 0 } .has-image { color: red } .purchase:hover { color: blue }",
    ".emphasis, .phase { font-family: \\5FAE\\8F6F\\96C5\\9ED1, sans-serif }",
    "a:hover { text-decoration: underline } p:has { }",
    ".has(.x) { }",
    "div::before { content: \"\\201C\" }",
    ".ExternalClass * { line-height: 100% } #outlook a { padding: 0 }",
    "@media (prefers-color-scheme: dark) { .x { color: #fff } }",
    ".a:not(.b) > .c ~ .d + .e { background-color: inherit }",
    ".a:h\\as(.b) {}", // `\a` before a non-hex letter is the escape for U+000A, so this is not "has"
  ]) {
    assert.equal(cssMayUseHas(css), false, css);
  }
});
