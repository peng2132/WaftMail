import { latestReplyMessage } from "@/lib/reply";
import { useMailConfirmation } from "@/lib/mailConfirmation";
import { requestSnoozeChoices } from "@/lib/snooze";
import { useEffect } from "react";
import { NARROW_BREAKPOINT, useWaftmailStore } from "@/store/useWaftmailStore";

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("[data-ignore-keyboard]")) return true;
  const tag = target.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (target.isContentEditable) return true;
  const role = target.getAttribute("role");
  return role === "textbox" || role === "combobox";
}

export function useHotkeys(paused = false) {
  useEffect(() => {
    if (paused) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (useMailConfirmation.getState().current) return;
      const state = useWaftmailStore.getState();
      const topFocus = state.focusStack[state.focusStack.length - 1] ?? "list";

      // Global shortcuts (work anywhere)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        state.setCommandOpen(!state.commandOpen);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "n") {
        e.preventDefault();
        state.openCompose();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        state.setSettingsOpen(!state.settingsOpen);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        void state.updateSettings((saved) => ({
          textZoom: Math.min(1.4, Math.round((saved.textZoom + 0.1) * 10) / 10),
        }));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "-") {
        e.preventDefault();
        void state.updateSettings((saved) => ({
          textZoom: Math.max(0.8, Math.round((saved.textZoom - 0.1) * 10) / 10),
        }));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault();
        void state.updateSettings({ textZoom: 1.0 });
        return;
      }

      if (e.key === "Escape") {
        if (state.movePicker) {
          e.preventDefault();
          state.closeMovePicker();
          return;
        }
        if (state.commandOpen) {
          e.preventDefault();
          state.setCommandOpen(false);
          return;
        }
        if (state.addAccountOpen) {
          e.preventDefault();
          state.setAddAccountOpen(false);
          return;
        }
        if (state.settingsOpen) {
          e.preventDefault();
          state.setSettingsOpen(false);
          return;
        }
        if (state.selectedIds.length > 0) {
          e.preventDefault();
          state.clearSelection();
          return;
        }
      }

      // Guard single-key shortcuts inside modals or editable controls
      if (
        state.commandOpen ||
        state.settingsOpen ||
        state.addAccountOpen ||
        state.movePicker ||
        isEditableElement(e.target)
      ) {
        return;
      }

      // Selection keys only while the list is on screen: in the narrow layout an open
      // thread covers it, and an unseen selection would turn E or ⌫ into a surprise.
      const inList =
        state.viewMode !== "flow" &&
        topFocus !== "flow" &&
        !(state.viewportWidth < NARROW_BREAKPOINT && state.selectedThreadId !== null);

      // ⌘A / Ctrl+A: select every loaded conversation instead of the page text.
      if (
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === "a" &&
        inList &&
        state.threads.length > 0
      ) {
        e.preventDefault();
        state.selectAllVisible();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      // Shift+↑/↓ grows the selection without opening (and so marking read) each thread.
      if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp") && inList) {
        e.preventDefault();
        state.extendSelection(e.key === "ArrowDown" ? 1 : -1);
        return;
      }

      const key = e.key.toLowerCase();
      const preset = state.settings.shortcutPreset; // "modern" | "gmail"

      // Compose shortcut
      if (key === "c") {
        e.preventDefault();
        state.openCompose();
        return;
      }

      // Flow mode shortcuts (isolated strictly to current flow item)
      if (state.viewMode === "flow" || topFocus === "flow") {
        const flowCurrent = state.threads[state.flowIndex] ?? state.threads[0];
        if (!flowCurrent) return;
        if (key === "r" || key === "f" || (preset === "gmail" && key === "a")) {
          e.preventDefault();
          void state.openReply(flowCurrent.id, key === "f" ? "forward" : key === "a" || e.shiftKey ? "replyAll" : "reply");
        } else if (key === "e") {
          e.preventDefault();
          void state.stepFlow("archive");
        } else if (key === "l" || key === "b") {
          e.preventDefault();
          // Opens the snooze times with the last one picked ready: L then Enter.
          if (!state.flowActionPending) requestSnoozeChoices("thread");
        } else if (e.key === "Backspace" || e.key === "Delete") {
          e.preventDefault();
          if (!state.flowActionPending) void state.mutateThreads([flowCurrent.id], "trash");
        } else if (key === "s") {
          e.preventDefault();
          void state.mutateThreads(
            [flowCurrent.id],
            flowCurrent.isStarred ? "unstar" : "star"
          );
        } else if (key === "t") {
          e.preventDefault();
          window.dispatchEvent(new Event("waftmail:toggle-translate"));
        } else if (key === "i" && !e.shiftKey) {
          e.preventDefault();
          window.dispatchEvent(new Event("waftmail:ai-reply"));
        } else if (key === "u" || (preset === "gmail" && e.shiftKey && key === "i")) {
          e.preventDefault();
          void state.mutateThreads(
            [flowCurrent.id],
            flowCurrent.isUnread ? "read" : "unread"
          );
        } else if (key === "v" && !e.shiftKey) {
          e.preventDefault();
          state.openMovePicker([flowCurrent.id]);
        }
        return;
      }

      const threads = state.threads;
      const curIdx = threads.findIndex((t) => t.id === state.selectedThreadId);
      const isNext =
        preset === "gmail" ? key === "j" : e.key === "ArrowDown" || key === "j";
      const isPrev =
        preset === "gmail" ? key === "k" : e.key === "ArrowUp" || key === "k";

      if (isNext && threads.length > 0) {
        e.preventDefault();
        const next = threads[Math.min(threads.length - 1, Math.max(0, curIdx + 1))];
        if (next) void state.selectThread(next.id);
        return;
      }
      if (isPrev && threads.length > 0) {
        e.preventDefault();
        const prev = threads[Math.max(0, curIdx - 1)];
        if (prev) void state.selectThread(prev.id);
        return;
      }

      // X: tick or untick the open conversation, building a selection from the keyboard.
      if (key === "x" && !e.shiftKey && inList && state.selectedThreadId) {
        e.preventDefault();
        state.toggleSelection(state.selectedThreadId);
        return;
      }

      const targetIds =
        state.selectedIds.length > 0
          ? state.selectedIds
          : state.selectedThreadId
          ? [state.selectedThreadId]
          : [];
      if (targetIds.length === 0) return;

      if (key === "e") {
        e.preventDefault();
        void state.mutateThreads(targetIds, "archive");
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        void state.mutateThreads(targetIds, "trash");
      } else if (key === "s") {
        e.preventDefault();
        const cur = state.threads.find((t) => t.id === targetIds[0]);
        void state.mutateThreads(
          targetIds,
          cur?.isStarred ? "unstar" : "star"
        );
      } else if (key === "u" || (preset === "gmail" && e.shiftKey && key === "i")) {
        e.preventDefault();
        const cur = state.threads.find((t) => t.id === targetIds[0]);
        void state.mutateThreads(
          targetIds,
          cur?.isUnread ? "read" : "unread"
        );
      } else if (key === "t") {
        e.preventDefault();
        window.dispatchEvent(new Event("waftmail:toggle-translate"));
      } else if (
        key === "i" &&
        !e.shiftKey &&
        state.activeDetail?.summary.id === state.selectedThreadId
      ) {
        e.preventDefault();
        window.dispatchEvent(new Event("waftmail:ai-reply"));
      } else if (key === "l" || key === "b") {
        e.preventDefault();
        requestSnoozeChoices(state.selectedIds.length > 0 ? "selection" : "thread");
      } else if (key === "v" && !e.shiftKey) {
        e.preventDefault();
        state.openMovePicker(targetIds);
      } else if (
        (key === "r" || key === "f" || (preset === "gmail" && key === "a")) &&
        state.activeDetail?.summary.id === state.selectedThreadId &&
        state.activeDetail
      ) {
        e.preventDefault();
        const msg = latestReplyMessage(state.activeDetail.messages);
        if (msg) void state.openReply(msg, key === "f" ? "forward" : key === "a" || e.shiftKey ? "replyAll" : "reply");
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paused]);
}
