import { uiText } from "@/i18n";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import { threadsInListOrder } from "@/lib/threadSelection";
import { moveSources } from "@/lib/moveTargets";
import type { ThreadSummary } from "@/types/mail";

// Pointer-driven rather than HTML drag and drop: the desktop shell keeps native file drops
// for itself, which stops HTML drag events from reaching the page on some platforms.

const THRESHOLD = 5;
let suppressClickUntil = 0;

/** True for a moment after a drag ends, so the row's click does not also open the thread. */
export function dragJustEnded(): boolean {
  return performance.now() < suppressClickUntil;
}

/**
 * Sidebar items accept drops when they carry `data-drop-role` ("inbox", "archive", "trash")
 * or `data-drop-folder` with `data-drop-account`. The one under the pointer gets
 * `data-drop-active="true"` while it would accept the dragged conversations.
 */
function accepts(target: HTMLElement, threads: ThreadSummary[]): boolean {
  const role = target.dataset.dropRole;
  if (role === "inbox") return threads.some((t) => t.isTrash || t.isSpam || !t.inInbox);
  if (role === "archive") return threads.some((t) => t.isTrash || t.isSpam || !t.isArchived);
  if (role === "trash") return threads.some((t) => !t.isTrash);
  const folder = target.dataset.dropFolder;
  const account = target.dataset.dropAccount;
  return (
    Boolean(folder) &&
    threads.every((t) => t.accountId === account) &&
    threads.some((t) => t.folderId !== folder)
  );
}

function dropOn(target: HTMLElement, threadIds: string[]) {
  const store = useWaftmailStore.getState();
  const role = target.dataset.dropRole;
  if (role === "trash") {
    void store.mutateThreads(threadIds, "trash");
  } else if (role === "inbox" || role === "archive") {
    void store.moveThreads(threadIds, { kind: role });
  } else if (target.dataset.dropFolder && target.dataset.dropAccount) {
    void store.moveThreads(threadIds, {
      kind: "folder",
      name: target.dataset.dropName ?? "",
      folderIds: { [target.dataset.dropAccount]: target.dataset.dropFolder },
    });
  }
}

/** Follows a press on a list row; once it travels a few pixels it becomes a drag. */
export function startThreadDrag(down: PointerEvent, threadIds: string[]) {
  const state = useWaftmailStore.getState();
  const threads = moveSources(threadsInListOrder(state.threads, threadIds), state.activeFolderRole);
  if (!threads.length) return;
  let ghost: HTMLDivElement | null = null;
  let over: HTMLElement | null = null;

  const setOver = (target: HTMLElement | null) => {
    if (target === over) return;
    over?.removeAttribute("data-drop-active");
    over = target;
    over?.setAttribute("data-drop-active", "true");
  };

  const begin = () => {
    ghost = document.createElement("div");
    ghost.setAttribute("aria-hidden", "true");
    ghost.className =
      "fixed left-0 top-0 z-[300] pointer-events-none max-w-[260px] truncate rounded-lg border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--waftmail-ink)] shadow-[var(--waftmail-shadow-md)]";
    ghost.textContent =
      threads.length > 1
        ? uiText("移动 {0} 个会话", threads.length)
        : threads[0].subject || uiText("(无主题)");
    document.body.appendChild(ghost);
    // Mail bodies are iframes; without this they would swallow the pointer mid-drag.
    document.body.classList.add("waftmail-resizing");
    document.body.style.cursor = "grabbing";
    window.getSelection()?.removeAllRanges();
  };

  const finish = (drop: boolean) => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", key, true);
    if (!ghost) return;
    suppressClickUntil = performance.now() + 350;
    ghost.remove();
    document.body.classList.remove("waftmail-resizing");
    document.body.style.cursor = "";
    const target = over;
    setOver(null);
    if (drop && target) dropOn(target, threads.map((t) => t.id));
  };

  const move = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    if (!ghost) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < THRESHOLD) return;
      begin();
    }
    e.preventDefault();
    ghost!.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 12}px)`;
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    const target =
      hit instanceof Element
        ? hit.closest<HTMLElement>("[data-drop-role],[data-drop-folder]")
        : null;
    setOver(target && accepts(target, threads) ? target : null);
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId === down.pointerId) finish(true);
  };
  const cancel = () => finish(false);
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !ghost) return;
    e.preventDefault();
    e.stopPropagation();
    finish(false);
  };

  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", key, true);
}
