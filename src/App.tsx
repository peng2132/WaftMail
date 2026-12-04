import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Toaster, toast } from "sonner";
import { Sidebar } from "@/components/Sidebar";
import { MailConfirmation } from "@/components/MailConfirmation";
import { MessageList } from "@/components/MessageList";
import { ThreadReader } from "@/components/ThreadReader";
import { FlowView } from "@/components/FlowView";
import { CommandPalette } from "@/components/CommandPalette";
import { MovePicker } from "@/components/MovePicker";
import { AddAccountModal } from "@/components/AddAccountModal";
import { FirstRunTour } from "@/components/FirstRunTour";
const SettingsModal = lazy(() =>
  import("@/components/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  }))
);
import {
  DEFAULT_LIST_WIDTH,
  MIN_DETAIL_WIDTH,
  MIN_LIST_WIDTH,
  NARROW_BREAKPOINT,
  getLastRefreshStartedAt,
  useWaftmailStore,
  type SettingsTab,
} from "@/store/useWaftmailStore";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useDesktopUpdater } from "@/hooks/useDesktopUpdater";
import { api } from "@/lib/tauri";
import { closeComposeWindows, onComposeFinished, onSettingsRequested } from "@/lib/composeWindow";
import { EASE_APPLE } from "@/lib/motion";
import { cn } from "@/lib/cn";
import type { SyncDataChange } from "@/types/mail";

export function App() {
  useUiLanguage();
  const settingsOpen = useWaftmailStore((s) => s.settingsOpen);
  const viewMode = useWaftmailStore((s) => s.viewMode);
  const listWidth = useWaftmailStore((s) => s.listWidth);
  const isNarrow = useWaftmailStore((s) => s.viewportWidth < NARROW_BREAKPOINT);
  const hasSelection = useWaftmailStore((s) => s.selectedThreadId !== null);

  const [draggingDivider, setDraggingDivider] = useState(false);
  const [animatingReset, setAnimatingReset] = useState(false);
  // Settings stays mounted after its first use so its close animation can play.
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const listPaneRef = useRef<HTMLDivElement>(null);
  // Before an update restarts the app, every compose window saves its draft and closes.
  const updater = useDesktopUpdater(closeComposeWindows);

  useHotkeys(updater.installing);

  useEffect(() => {
    if (settingsOpen) setSettingsLoaded(true);
  }, [settingsOpen]);

  useEffect(() => {
    const { bootstrap, refreshAll, setSyncStatus, setViewportWidth, finishCompose, setSettingsOpen } =
      useWaftmailStore.getState();

    void bootstrap().catch((e) => toast.error(uiDiagnostic(e)));
    const delivery = api.onDelivery((result) => {
      if (result.outcome === "sent") toast.success(uiDiagnostic(result.detail));
      else if (result.outcome === "uncertain") toast.warning(uiDiagnostic(result.detail));
      else toast.error(uiDiagnostic(result.detail));
    });
    let unlistenSync: (() => void) | undefined;
    let unlistenData: (() => void) | undefined;
    let stopped = false;
    const composeFinished = onComposeFinished((result) => {
      void finishCompose(result).catch((e) => toast.error(uiDiagnostic(e)));
    });
    const settingsRequested = onSettingsRequested((tab) => {
      setSettingsOpen(true, tab as SettingsTab);
      void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
        const win = getCurrentWindow();
        await win.unminimize();
        await win.setFocus();
      }).catch(() => {});
    });

    void api.onSyncStatus((payload) => setSyncStatus(payload)).then((fn) => {
      if (stopped) fn();
      else unlistenSync = fn;
    });

    // Keep changes that arrive during a refresh for the next batch.
    let refreshTimer: number | undefined;
    let refreshActive = false;
    let refreshEverything = false;
    let announcedAt = 0;
    let syncChanges: SyncDataChange[] = [];
    const flushChanges = () => {
      if (stopped || refreshActive || (!refreshEverything && !syncChanges.length)) return;
      const changes = refreshEverything ? undefined : syncChanges;
      refreshEverything = false;
      syncChanges = [];
      if (getLastRefreshStartedAt() >= announcedAt) return;
      refreshActive = true;
      void refreshAll(changes).catch(() => {}).finally(() => {
        refreshActive = false;
        if (refreshTimer === undefined) flushChanges();
      });
    };
    void api
      .onDataChanged((change) => {
        announcedAt = performance.now();
        if (change) syncChanges.push(change);
        else refreshEverything = true;
        window.clearTimeout(refreshTimer);
        refreshTimer = window.setTimeout(() => {
          refreshTimer = undefined;
          flushChanges();
        }, 70);
      })
      .then((fn) => {
        if (stopped) fn();
        else unlistenData = fn;
      });

    let resizeFrame = 0;
    const onResize = () => {
      window.cancelAnimationFrame(resizeFrame);
      resizeFrame = window.requestAnimationFrame(() =>
        setViewportWidth(window.innerWidth)
      );
    };
    window.addEventListener("resize", onResize);

    return () => {
      stopped = true;
      void delivery.then((off) => off());
      void composeFinished.then((off) => off());
      void settingsRequested.then((off) => off());
      window.removeEventListener("resize", onResize);
      window.cancelAnimationFrame(resizeFrame);
      window.clearTimeout(refreshTimer);
      unlistenSync?.();
      unlistenData?.();
    };
  }, []);

  useEffect(() => {
    if (!draggingDivider) return;
    document.body.style.cursor = "ew-resize";
    // Text and the mail iframes would otherwise swallow the pointer mid-drag.
    document.body.classList.add("waftmail-resizing");

    let pending = useWaftmailStore.getState().listWidth;
    let frame = 0;

    const onMouseMove = (e: MouseEvent) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const maxList = Math.max(MIN_LIST_WIDTH, rect.width - MIN_DETAIL_WIDTH);
      pending = Math.round(
        Math.min(maxList, Math.max(MIN_LIST_WIDTH, e.clientX - rect.left))
      );
      // Resize the pane directly, once per frame; React only hears about the final width.
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (listPaneRef.current)
          listPaneRef.current.style.width = `${pending}px`;
      });
    };

    const onMouseUp = () => {
      useWaftmailStore.getState().setListWidth(pending);
      setDraggingDivider(false);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.cancelAnimationFrame(frame);
      document.body.style.cursor = "";
      document.body.classList.remove("waftmail-resizing");
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, [draggingDivider]);

  const handleResetListWidth = () => {
    setAnimatingReset(true);
    useWaftmailStore.getState().setListWidth(DEFAULT_LIST_WIDTH);
    window.setTimeout(() => setAnimatingReset(false), 220);
  };

  const closeOverlay = useCallback(() => {
    void useWaftmailStore.getState().selectThread(null);
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <Tooltip.Provider>
        <div
          inert={updater.installing}
          className="h-screen w-screen flex overflow-hidden bg-transparent text-[var(--waftmail-ink)]"
        >
          <Sidebar updater={updater} />

          <div className="flex-1 flex min-w-0 min-h-0 relative overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              {viewMode === "flow" ? (
                <motion.div
                  key="mode-flow"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: EASE_APPLE }}
                  className="flex-1 flex min-w-0 min-h-0"
                >
                  <FlowView />
                </motion.div>
              ) : (
                <motion.div
                  key="mode-inbox"
                  ref={containerRef}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16, ease: EASE_APPLE }}
                  className="flex-1 flex min-w-0 min-h-0 relative overflow-hidden"
                >
                  {isNarrow ? (
                    <AnimatePresence mode="wait" initial={false}>
                      {hasSelection ? (
                        <motion.div
                          key="narrow-detail"
                          initial={{ opacity: 0, x: 20 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: 20 }}
                          transition={{ duration: 0.18, ease: EASE_APPLE }}
                          className="w-full h-full flex"
                        >
                          <ThreadReader isOverlay onCloseOverlay={closeOverlay} />
                        </motion.div>
                      ) : (
                        <motion.div
                          key="narrow-list"
                          initial={{ opacity: 0, x: -12 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: -12 }}
                          transition={{ duration: 0.16, ease: EASE_APPLE }}
                          className="w-full h-full"
                        >
                          <MessageList />
                        </motion.div>
                      )}
                    </AnimatePresence>
                  ) : (
                    <>
                      <div
                        ref={listPaneRef}
                        style={{
                          width: `${listWidth}px`,
                          minWidth: `${MIN_LIST_WIDTH}px`,
                          // Keep the reading pane usable when the window shrinks.
                          maxWidth: `max(${MIN_LIST_WIDTH}px, calc(100% - ${MIN_DETAIL_WIDTH}px))`,
                        }}
                        className={cn(
                          "shrink-0 h-full",
                          animatingReset &&
                            "transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
                        )}
                      >
                        <MessageList />
                      </div>

                      {/* Tactile Hairline Resizable Divider (1:1 live drag, double-click to smoothly reset) */}
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        aria-label={uiText("调整邮件列表宽度")}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          setDraggingDivider(true);
                        }}
                        onDoubleClick={handleResetListWidth}
                        title={uiText("拖拽调整列宽，双击恢复默认宽度")}
                        className="group/div relative w-2 -mx-1 z-20 cursor-ew-resize flex items-center justify-center shrink-0"
                      >
                        <span
                          className={cn(
                            "h-8 w-[2px] rounded-full transition-all duration-150",
                            draggingDivider
                              ? "h-14 bg-[var(--waftmail-accent)] opacity-100"
                              : "bg-[var(--waftmail-border-strong)] opacity-0 group-hover/div:opacity-100"
                          )}
                        />
                      </div>

                      <ThreadReader />
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <CommandPalette />
          <MovePicker />
          <AddAccountModal />
          <Suspense fallback={null}>
            {(settingsOpen || settingsLoaded) && <SettingsModal updater={updater} />}
          </Suspense>

          <MailConfirmation />
          <FirstRunTour />
          <Toaster
            position="bottom-right"
            richColors
            closeButton
            toastOptions={{
              style: {
                borderRadius: "12px",
                fontSize: "12.5px",
              },
            }}
          />
        </div>
      </Tooltip.Provider>
    </MotionConfig>
  );
}

export default App;
