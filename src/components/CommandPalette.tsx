import { uiText, useUiLanguage } from "@/i18n";
import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Command } from "cmdk";
import {
  Search,
  SquarePen,
  Archive,
  Star,
  Clock,
  Inbox,
  Send,
  Settings,
  Plus,
  RefreshCw,
  Paperclip,
  ListTodo,
  Loader2,
  Compass,
} from "lucide-react";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import { SPRING_GENTLE, TRANSITION_FAST } from "@/lib/motion";
import { api } from "@/lib/tauri";
import { useFirstRun } from "@/lib/firstRun";
import type { SearchResultItem } from "@/types/mail";
import { PressButton } from "@/components/motion/PressButton";

export function CommandPalette() {
  useUiLanguage();
  const {
    commandOpen,
    setCommandOpen,
    activeAccountId,
    selectedThreadId,
    openCompose,
    selectFolder,
    selectThread,
    mutateThreads,
    setViewMode,
    setSettingsOpen,
    setAddAccountOpen,
    syncNow,
  } = useWaftmailSelect(
    "commandOpen",
    "setCommandOpen",
    "activeAccountId",
    "selectedThreadId",
    "openCompose",
    "selectFolder",
    "selectThread",
    "mutateThreads",
    "setViewMode",
    "setSettingsOpen",
    "setAddAccountOpen",
    "syncNow"
  );

  const [query, setQuery] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [response, setResponse] = useState<{ key: string; results: SearchResultItem[] | null }>();
  const [selection, setSelection] = useState("");
  const explicitSelection = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const resultsId = useId();
  const trimmed = query.trim();
  const searchKey = JSON.stringify([activeAccountId, trimmed, attempt]);
  const current = response?.key === searchKey ? response : undefined;
  const results = current?.results ?? [];
  const searching = Boolean(trimmed && !current);
  const failed = current?.results === null;

  useEffect(() => {
    if (!commandOpen) {
      setQuery("");
      setResponse(undefined);
      setSelection("");
      explicitSelection.current = false;
      return;
    }
    if (!trimmed) return;
    // A slower, older query must never overwrite the results of a newer one.
    let stale = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchMessages({
          query: trimmed,
          accountId: activeAccountId,
          onlyUnread: false,
          hasAttachment: false,
          limit: 20,
        });
        if (stale) return;
        setResponse({ key: searchKey, results: res });
        if (!explicitSelection.current) {
          setSelection(res[0] ? `mail-${res[0].messageId}` : "");
        }
      } catch {
        if (!stale) setResponse({ key: searchKey, results: null });
      }
    }, 120);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [trimmed, searchKey, commandOpen, activeAccountId]);

  const runAndClose = (fn: () => void) => {
    setCommandOpen(false);
    fn();
  };

  const openResult = (item: SearchResultItem) => runAndClose(() => {
    setViewMode("inbox");
    void selectThread(item.threadId);
  });

  return (
    <AnimatePresence>
      {commandOpen && (
        <motion.div
          key="cmd-backdrop"
          data-ignore-keyboard
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={TRANSITION_FAST}
          onClick={() => setCommandOpen(false)}
          className="fixed inset-0 z-[220] flex items-start justify-center pt-[14vh] bg-black/30 backdrop-blur-xs px-4"
        >
          <motion.div
            key="cmd-panel"
            initial={{ opacity: 0, scale: 0.97, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: -6 }}
            transition={SPRING_GENTLE}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[580px] overflow-hidden rounded-2xl border border-[var(--waftmail-border)] waftmail-glass shadow-[var(--waftmail-modal-shadow)]"
          >
            <Command
              label={uiText("搜索邮件或执行命令")}
              shouldFilter={false}
              value={selection}
              onValueChange={setSelection}
              onPointerMoveCapture={(event) => {
                if (event.target instanceof Element && event.target.closest("[cmdk-item]")) {
                  explicitSelection.current = true;
                }
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) ||
                    (event.ctrlKey && ["j", "k", "n", "p"].includes(event.key))) {
                  explicitSelection.current = true;
                }
                if (event.key === "Enter" && trimmed && !explicitSelection.current) {
                  event.preventDefault();
                  if (results[0]) openResult(results[0]);
                }
              }}
              className="flex flex-col"
            >
              <div className="flex items-center gap-2.5 border-b border-[var(--waftmail-border)] px-4 h-12">
                <Search className="w-4 h-4 text-[var(--waftmail-ink-3)] shrink-0" />
                <Command.Input
                  asChild
                  autoFocus
                  ref={searchInput}
                  value={query}
                  onValueChange={(value) => {
                    if (value.trim() !== trimmed) {
                      setResponse(undefined);
                      setSelection("");
                      explicitSelection.current = false;
                    }
                    setQuery(value);
                  }}
                  placeholder={uiText("搜索邮件全文（支持中/英文）或执行快捷命令…")}
                  className="flex-1 bg-transparent text-[14px] text-[var(--waftmail-ink)] placeholder:text-[var(--waftmail-ink-3)] outline-none"
                >
                  <input {...(!explicitSelection.current && results[0] ? {
                    "aria-activedescendant": `${resultsId}-0`,
                  } : {})} />
                </Command.Input>
                {searching && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--waftmail-ink-3)]" />
                )}
              </div>

              {failed && (
                <div className="mx-2 mt-2 flex items-center justify-between gap-3 rounded-xl bg-[var(--waftmail-wash)] px-3 py-2">
                  <span role="alert" className="text-[13px] text-[var(--waftmail-ink-2)]">
                    {uiText("邮件搜索失败")}
                  </span>
                  <PressButton
                    variant="subtle"
                    aria-label={uiText("重试搜索")}
                    onKeyDown={(event) => { if (event.key === "Enter") event.stopPropagation(); }}
                    onClick={() => {
                      explicitSelection.current = false;
                      setSelection("");
                      setAttempt((n) => n + 1);
                      searchInput.current?.focus();
                    }}
                  >
                    {uiText("重试")}
                  </PressButton>
                </div>
              )}

              <Command.List aria-busy={searching} className="max-h-[400px] overflow-y-auto waftmail-scroll p-2 space-y-2">
                {results.length > 0 && (
                  <Command.Group
                    heading={
                      <span className="px-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--waftmail-ink-3)]">
                        {uiText("邮件全文检索 ({0})", results.length)}
                      </span>
                    }
                  >
                    {results.map((item, index) => (
                      <Command.Item
                        asChild
                        key={item.messageId}
                        value={`mail-${item.messageId}`}
                        onSelect={() => openResult(item)}
                        className="flex items-start gap-2.5 rounded-xl px-3 py-2 text-left transition-colors aria-selected:bg-[var(--waftmail-accent-soft)] cursor-default"
                      >
                        <div id={`${resultsId}-${index}`}>
                          <span
                            className="mt-1.5 w-2 h-2 rounded-full shrink-0"
                            style={{ background: item.accountColor }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-medium text-[var(--waftmail-ink)] truncate">
                                {item.subject}
                              </span>
                              <span className="text-[11px] text-[var(--waftmail-ink-3)] shrink-0 flex items-center gap-1">
                                {item.hasAttachments && (
                                  <Paperclip className="w-3 h-3" />
                                )}
                                {item.fromName}
                              </span>
                            </div>
                            <div className="text-[12px] text-[var(--waftmail-ink-2)] truncate mt-0.5 [&_mark]:bg-[var(--waftmail-accent-soft)] [&_mark]:text-[var(--waftmail-accent-text)] [&_mark]:rounded [&_mark]:px-0.5">
                              {item.highlightedSnippet
                                .split(/(\u0001[^\u0002]*\u0002)/g)
                                .map((part, i) =>
                                  part.startsWith("\u0001") &&
                                  part.endsWith("\u0002") ? (
                                    <mark key={i}>{part.slice(1, -1)}</mark>
                                  ) : (
                                    part
                                  )
                                )}
                            </div>
                          </div>
                        </div>
                      </Command.Item>
                    ))}
                  </Command.Group>
                )}

                {trimmed && current?.results?.length === 0 && (
                  <div role="status" className="py-8 text-center text-[13px] text-[var(--waftmail-ink-3)]">
                    {uiText("未找到匹配 “{0}” 的邮件", query)}
                  </div>
                )}

                <Command.Group
                  heading={
                    <span className="px-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--waftmail-ink-3)]">
                      {uiText("快捷动作")}
                    </span>
                  }
                >
                  <Command.Item
                    onSelect={() => runAndClose(() => openCompose())}
                    className="flex items-center justify-between rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <span className="flex items-center gap-2.5">
                      <SquarePen className="w-4 h-4 text-[var(--waftmail-accent)]" />
                      <span>{uiText("撰写新邮件")}</span>
                    </span>
                    <kbd className="text-[11px] text-[var(--waftmail-ink-3)] font-mono">
                      C
                    </kbd>
                  </Command.Item>

                  {selectedThreadId && (
                    <>
                      <Command.Item
                        onSelect={() =>
                          runAndClose(() =>
                            void mutateThreads([selectedThreadId], "archive")
                          )
                        }
                        className="flex items-center justify-between rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                      >
                        <span className="flex items-center gap-2.5">
                          <Archive className="w-4 h-4 text-[var(--waftmail-ink-2)]" />
                          <span>{uiText("归档当前会话")}</span>
                        </span>
                        <kbd className="text-[11px] text-[var(--waftmail-ink-3)] font-mono">
                          E
                        </kbd>
                      </Command.Item>
                      <Command.Item
                        onSelect={() =>
                          runAndClose(() =>
                            void mutateThreads([selectedThreadId], "star")
                          )
                        }
                        className="flex items-center justify-between rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                      >
                        <span className="flex items-center gap-2.5">
                          <Star className="w-4 h-4 text-[var(--waftmail-amber)]" />
                          <span>{uiText("星标当前会话")}</span>
                        </span>
                        <kbd className="text-[11px] text-[var(--waftmail-ink-3)] font-mono">
                          S
                        </kbd>
                      </Command.Item>
                    </>
                  )}

                  <Command.Item
                    onSelect={() => runAndClose(() => setViewMode("flow"))}
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <ListTodo className="w-4 h-4 text-[var(--waftmail-accent)]" />
                    <span>{uiText("进入待处理视图")}</span>
                  </Command.Item>

                  <Command.Item
                    onSelect={() =>
                      runAndClose(() => void syncNow(activeAccountId))
                    }
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <RefreshCw className="w-4 h-4 text-[var(--waftmail-ink-2)]" />
                    <span>{uiText("立即同步邮箱")}</span>
                  </Command.Item>
                </Command.Group>

                <Command.Group
                  heading={
                    <span className="px-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--waftmail-ink-3)]">
                      {uiText("前往")}
                    </span>
                  }
                >
                  <Command.Item
                    onSelect={() =>
                      runAndClose(() => void selectFolder("inbox"))
                    }
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <Inbox className="w-4 h-4 text-[var(--waftmail-ink-2)]" />
                    <span>{uiText("收件箱")}</span>
                  </Command.Item>
                  <Command.Item
                    onSelect={() =>
                      runAndClose(() => void selectFolder("snoozed"))
                    }
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <Clock className="w-4 h-4 text-[var(--waftmail-ink-2)]" />
                    <span>{uiText("稍后处理")}</span>
                  </Command.Item>
                  <Command.Item
                    onSelect={() =>
                      runAndClose(() => void selectFolder("sent"))
                    }
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <Send className="w-4 h-4 text-[var(--waftmail-ink-2)]" />
                    <span>{uiText("已发送")}</span>
                  </Command.Item>
                  <Command.Item
                    onSelect={() => runAndClose(() => setAddAccountOpen(true))}
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <Plus className="w-4 h-4 text-[var(--waftmail-accent)]" />
                    <span>{uiText("添加新邮箱账号")}</span>
                  </Command.Item>
                  <Command.Item
                    onSelect={() => runAndClose(() => useFirstRun.getState().replayTour())}
                    className="flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <Compass className="w-4 h-4 text-[var(--waftmail-ink-2)]" />
                    <span>{uiText("新手引导")}</span>
                  </Command.Item>
                  <Command.Item
                    onSelect={() => runAndClose(() => setSettingsOpen(true))}
                    className="flex items-center justify-between rounded-xl px-3 py-2 text-[13px] text-[var(--waftmail-ink)] transition-colors aria-selected:bg-[var(--waftmail-wash)] cursor-default"
                  >
                    <span className="flex items-center gap-2.5">
                      <Settings className="w-4 h-4 text-[var(--waftmail-ink-2)]" />
                      <span>{uiText("打开 waftmail 设置")}</span>
                    </span>
                    <kbd className="text-[11px] text-[var(--waftmail-ink-3)] font-mono">
                      ⌘,
                    </kbd>
                  </Command.Item>
                </Command.Group>
              </Command.List>

              <div className="h-8 px-4 border-t border-[var(--waftmail-border-subtle)] flex items-center justify-between text-[11px] text-[var(--waftmail-ink-3)]">
                <span>{uiText("SQLite FTS5 毫秒级本地全文检索")}</span>
                <span>{uiText("↑↓ 选择 · ↵ 打开 · ESC 关闭")}</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
