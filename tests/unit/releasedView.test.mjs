import assert from "node:assert/strict";
import test from "node:test";
import {
  canReleasePage,
  whatHoldsPage,
  holdRestoredPlaces,
  parseReleasedView,
  restoredShowCompletedTodos,
  takeRestoredListScroll,
  takeRestoredReader,
} from "../../src/lib/releasedView.ts";

const view = (patch = {}) => ({
  version: 1,
  viewMode: "inbox",
  activeAccountId: "acc-1",
  activeFolderRole: "archive",
  activeFolderId: null,
  onlyUnread: true,
  hasAttachment: false,
  triageFilter: "reply",
  listLimit: 450,
  selectedThreadId: "thread-9",
  todoSelection: null,
  detachedSelection: false,
  flowIndex: 0,
  flowHandledToday: 3,
  showCompletedTodos: true,
  listScrollTop: 1280.5,
  readerScrollTop: 640,
  translationTarget: "en",
  ...patch,
});

const resting = (patch = {}) => ({
  listLoading: false,
  overlayOpen: false,
  tourActive: false,
  signingIn: false,
  selectionCount: 0,
  working: false,
  updatePending: false,
  typedText: false,
  ...patch,
});

test("a handed-over view survives the trip through the backend unchanged", () => {
  const sent = view();
  assert.deepEqual(parseReleasedView(JSON.parse(JSON.stringify(sent))), sent);
  const todo = view({ viewMode: "todos", todoSelection: { id: "todo-1", messageId: "m-1" } });
  assert.deepEqual(parseReleasedView(JSON.parse(JSON.stringify(todo))), todo);
  const unified = view({ activeAccountId: null, selectedThreadId: null, translationTarget: null });
  assert.deepEqual(parseReleasedView(unified), unified);
});

test("anything that is not a complete view of this version is ignored", () => {
  for (const missing of [null, undefined, "", 7, [], {}, { version: 1 }]) {
    assert.equal(parseReleasedView(missing), null);
  }
  const broken = [
    { version: 2 },
    { viewMode: "calendar" },
    { activeAccountId: 3 },
    { activeFolderRole: "" },
    { activeFolderId: false },
    { onlyUnread: "yes" },
    { triageFilter: 0 },
    { listLimit: 0 },
    { listLimit: Number.NaN },
    { selectedThreadId: 12 },
    { todoSelection: { id: "todo-1" } },
    { detachedSelection: null },
    { flowIndex: -1 },
    { showCompletedTodos: 1 },
    { listScrollTop: -4 },
    { readerScrollTop: "640" },
    { translationTarget: 5 },
  ];
  for (const patch of broken) {
    assert.equal(parseReleasedView(view(patch)), null, JSON.stringify(patch));
  }
});

test("only a page at rest may be released", () => {
  assert.equal(canReleasePage(resting()), true);
  const holding = [
    { listLoading: true },
    { overlayOpen: true },
    { tourActive: true },
    { signingIn: true },
    { selectionCount: 2 },
    { working: true },
    { updatePending: true },
    { typedText: true },
  ];
  for (const patch of holding) {
    assert.equal(canReleasePage(resting(patch)), false, JSON.stringify(patch));
    assert.deepEqual(whatHoldsPage(resting(patch)), Object.keys(patch));
  }
});

test("the list and the reader each get their place back once", () => {
  holdRestoredPlaces(view());
  assert.equal(restoredShowCompletedTodos(), true);
  assert.equal(takeRestoredListScroll(), 1280.5);
  assert.equal(takeRestoredListScroll(), 0);
  assert.deepEqual(takeRestoredReader("thread-9"), {
    threadId: "thread-9",
    scrollTop: 640,
    translationTarget: "en",
  });
  assert.equal(takeRestoredReader("thread-9"), null);
});

test("opening another letter first drops the remembered place in the old one", () => {
  holdRestoredPlaces(view());
  assert.equal(takeRestoredReader("thread-1"), null);
  assert.equal(takeRestoredReader("thread-9"), null);
});

test("a letter open at its top and untranslated has nothing to put back", () => {
  holdRestoredPlaces(view({ readerScrollTop: 0, translationTarget: null }));
  assert.equal(takeRestoredReader("thread-9"), null);
  holdRestoredPlaces(view({ readerScrollTop: 0 }));
  assert.deepEqual(takeRestoredReader("thread-9"), {
    threadId: "thread-9",
    scrollTop: 0,
    translationTarget: "en",
  });
});
