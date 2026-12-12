// While Waft waits in the background its main window is destroyed to give back the memory
// of the whole page (see `src-tauri/src/main_window.rs`). Before it goes, the page hands
// over what it was showing; the page built when Waft is opened again starts from that, so
// the window comes back to the same folder, the same letter and the same place in the list.

export interface ReleasedView {
  version: 1;
  viewMode: "inbox" | "flow" | "todos";
  activeAccountId: string | null;
  activeFolderRole: string;
  activeFolderId: string | null;
  onlyUnread: boolean;
  hasAttachment: boolean;
  triageFilter: string | null;
  /** How many conversations the list had loaded, so the scroll position still exists. */
  listLimit: number;
  selectedThreadId: string | null;
  todoSelection: { id: string; messageId: string } | null;
  searchMessageId?: string;
  /** The open letter was not part of the list (opened from search, or just read). */
  detachedSelection: boolean;
  flowIndex: number;
  flowHandledToday: number;
  showCompletedTodos: boolean;
  listScrollTop: number;
  readerScrollTop: number;
  /** The language the open letter was being shown in, if it was translated. */
  translationTarget: string | null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The handed-over view, or null when it is missing or not one this version wrote. */
export function parseReleasedView(value: unknown): ReleasedView | null {
  if (!isRecord(value) || value.version !== 1) return null;
  const v = value;
  const todo = v.todoSelection;
  const validTodo =
    todo === null ||
    (isRecord(todo) && typeof todo.id === "string" && typeof todo.messageId === "string");
  if (
    (v.viewMode !== "inbox" && v.viewMode !== "flow" && v.viewMode !== "todos") ||
    !textOrNull(v.activeAccountId) ||
    typeof v.activeFolderRole !== "string" ||
    !v.activeFolderRole ||
    !textOrNull(v.activeFolderId) ||
    typeof v.onlyUnread !== "boolean" ||
    typeof v.hasAttachment !== "boolean" ||
    !textOrNull(v.triageFilter) ||
    !count(v.listLimit) ||
    v.listLimit < 1 ||
    !textOrNull(v.selectedThreadId) ||
    !validTodo ||
    typeof v.detachedSelection !== "boolean" ||
    !count(v.flowIndex) ||
    !count(v.flowHandledToday) ||
    typeof v.showCompletedTodos !== "boolean" ||
    !count(v.listScrollTop) ||
    !count(v.readerScrollTop) ||
    !textOrNull(v.translationTarget)
  ) {
    return null;
  }
  return {
    version: 1,
    viewMode: v.viewMode,
    activeAccountId: v.activeAccountId,
    activeFolderRole: v.activeFolderRole,
    activeFolderId: v.activeFolderId,
    onlyUnread: v.onlyUnread,
    hasAttachment: v.hasAttachment,
    triageFilter: v.triageFilter,
    listLimit: Math.floor(v.listLimit),
    selectedThreadId: v.selectedThreadId,
    ...(typeof v.searchMessageId === "string" && { searchMessageId: v.searchMessageId }),
    todoSelection: isRecord(todo) ? { id: String(todo.id), messageId: String(todo.messageId) } : null,
    detachedSelection: v.detachedSelection,
    flowIndex: Math.floor(v.flowIndex),
    flowHandledToday: Math.floor(v.flowHandledToday),
    showCompletedTodos: v.showCompletedTodos,
    listScrollTop: v.listScrollTop,
    readerScrollTop: v.readerScrollTop,
    translationTarget: v.translationTarget,
  };
}

/**
 * Everything in the page that a rebuilt page could not bring back. Whether the window is
 * out of sight is not the page's to say: the backend only asks while it is hidden, and
 * checks again before letting it go (a web view is not told about hiding on every desktop).
 */
export interface PageActivity {
  /** The list is still being read for the first time. */
  listLoading: boolean;
  /** Settings, the command palette, a picker, a confirmation or any other overlay is open. */
  overlayOpen: boolean;
  /** The welcome or the guided tour is under way. */
  tourActive: boolean;
  /** A browser sign-in is waiting for its answer. */
  signingIn: boolean;
  /** Conversations are ticked for a batch action. */
  selectionCount: number;
  /** An action is on its way to the mailbox, or a task shows a "working" toast. */
  working: boolean;
  /** An update is being fetched, is ready to install, or waits for a restart. */
  updatePending: boolean;
  /** Something has been typed into a field and not been saved. */
  typedText: boolean;
}

/** What keeps the page from being released now, by the names above. Empty at rest. */
export function whatHoldsPage(page: PageActivity): string[] {
  const holds: Record<keyof PageActivity, boolean> = {
    listLoading: page.listLoading,
    overlayOpen: page.overlayOpen,
    tourActive: page.tourActive,
    signingIn: page.signingIn,
    selectionCount: page.selectionCount !== 0,
    working: page.working,
    updatePending: page.updatePending,
    typedText: page.typedText,
  };
  return Object.keys(holds).filter((name) => holds[name as keyof PageActivity]);
}

/**
 * Whether the page may be released now. Only a page at rest goes: one whose every visible
 * detail is either saved or part of the handed-over view.
 */
export function canReleasePage(page: PageActivity): boolean {
  return whatHoldsPage(page).length === 0;
}

// ---- What the rebuilt page still has to put back once its parts have drawn ----

let listScrollTop = 0;
let showCompletedTodos = false;
let reader: { threadId: string; scrollTop: number; translationTarget: string | null } | null = null;

/** Keeps the parts of the view that only the list and the reader themselves can restore. */
export function holdRestoredPlaces(view: ReleasedView): void {
  listScrollTop = view.listScrollTop;
  showCompletedTodos = view.showCompletedTodos;
  reader =
    view.selectedThreadId && (view.readerScrollTop > 0 || view.translationTarget)
      ? {
          threadId: view.selectedThreadId,
          scrollTop: view.readerScrollTop,
          translationTarget: view.translationTarget,
        }
      : null;
}

/** Whether the to-do view was also listing finished items. */
export function restoredShowCompletedTodos(): boolean {
  return showCompletedTodos;
}

/** Where the list was scrolled to, once. Zero when there is nothing to restore. */
export function takeRestoredListScroll(): number {
  const top = listScrollTop;
  listScrollTop = 0;
  return top;
}

/**
 * The reader's place in the letter that was open, once, and only for that letter: opening
 * any other one first means the user has moved on.
 */
export function takeRestoredReader(threadId: string) {
  const held = reader;
  reader = null;
  return held && held.threadId === threadId ? held : null;
}
