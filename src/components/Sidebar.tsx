import { uiText, useUiLanguage } from "@/i18n";
import { useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import * as Popover from "@radix-ui/react-popover";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  Inbox,
  Star,
  Clock,
  Send,
  FileText,
  Archive,
  ShieldAlert,
  Trash2,
  ChevronDown,
  Plus,
  Layers,
  Tag,
  Check,
  PanelLeft,
  Settings,
  Sun,
  Moon,
  Monitor,
  SquarePen,
  ListTodo,
} from "lucide-react";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import { ProviderIcon } from "@/components/ProviderIcon";
import { PressButton } from "@/components/motion/PressButton";
import { AnimatedNumber } from "@/components/motion/AnimatedNumber";
import { EASE_APPLE, SPRING_GENTLE, SPRING_SNAPPY } from "@/lib/motion";
import { api } from "@/lib/tauri";
import { cn } from "@/lib/cn";
import { toast } from "sonner";

const SYSTEM_FOLDERS = [
  { role: "inbox", label: "收件箱", icon: Inbox },
  { role: "starred", label: "星标邮件", icon: Star },
  { role: "snoozed", label: "稍后处理", icon: Clock },
  { role: "sent", label: "已发送", icon: Send },
  { role: "drafts", label: "草稿箱", icon: FileText },
  { role: "archive", label: "归档邮件", icon: Archive },
  { role: "spam", label: "垃圾邮件", icon: ShieldAlert },
  { role: "trash", label: "废纸篓", icon: Trash2 },
] as const;

const LABEL_COLORS = [
  "#0088FF",
  "#16A34A",
  "#F59E0B",
  "#8E4EC6",
  "#E5484D",
  "#0D9488",
];

export function Sidebar() {
  useUiLanguage();
  const {
    accounts,
    folders,
    activeAccountId,
    activeFolderRole,
    activeFolderId,
    viewMode,
    setViewMode,
    sidebarCollapsed,
    toggleSidebar,
    selectAccount,
    selectFolder,
    setAddAccountOpen,
    setSettingsOpen,
    openCompose,
    settings,
    syncStatus,
    updateSettings,
    refreshAll,
  } = useWaftmailSelect(
    "accounts",
    "folders",
    "activeAccountId",
    "activeFolderRole",
    "activeFolderId",
    "viewMode",
    "setViewMode",
    "sidebarCollapsed",
    "toggleSidebar",
    "selectAccount",
    "selectFolder",
    "setAddAccountOpen",
    "setSettingsOpen",
    "openCompose",
    "settings",
    "syncStatus",
    "updateSettings",
    "refreshAll"
  );

  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const countForRole = (role: string) =>
    folders
      .filter(
        (f) =>
          f.role === role &&
          (!activeAccountId || f.accountId === activeAccountId)
      )
      .reduce(
        (acc, f) => acc + (role === "drafts" ? f.totalCount : f.unreadCount),
        0
      );

  const currentAccount = accounts.find((a) => a.id === activeAccountId);
  const totalUnread = accounts.reduce((sum, a) => sum + a.unreadCount, 0);
  const flowUnread = countForRole("inbox");

  const customFolders = folders.filter(
    (f) =>
      f.role === "label" &&
      (!activeAccountId || f.accountId === activeAccountId)
  );

  const handleSetFolderColor = async (folderId: string, color: string) => {
    await api.updateFolderMeta(folderId, color, null);
    await refreshAll();
    toast.success(uiText("标签颜色已更新"));
  };

  const cycleTheme = () => {
    const order: Array<"system" | "light" | "dark"> = [
      "system",
      "light",
      "dark",
    ];
    void updateSettings((saved) => ({
      theme: order[(order.indexOf(saved.theme) + 1) % order.length],
    }));
  };

  return (
    <motion.aside
      data-tour="sidebar"
      initial={false}
      animate={{ width: sidebarCollapsed ? 64 : 220 }}
      transition={SPRING_GENTLE}
      className="shrink-0 h-full flex flex-col border-r border-[var(--waftmail-border)] bg-[var(--waftmail-sidebar)] overflow-hidden select-none"
    >
      {/* Top 52px macOS Traffic Lights Clearance + Liquid Glass Collapse Button */}
      <div
        data-tauri-drag-region
        className={cn(
          "h-[52px] shrink-0 flex items-center justify-end px-2.5",
          !sidebarCollapsed && "pl-[80px]"
        )}
      >
        {!sidebarCollapsed && (
          <PressButton
            size="icon"
            tooltip={uiText("收起侧栏")}
            onClick={toggleSidebar}
            className="waftmail-liquid-pill w-8 h-8 p-0 justify-center text-[var(--waftmail-ink-2)] hover:text-[var(--waftmail-ink)] hover:bg-[var(--waftmail-liquid-hover)]"
          >
            <PanelLeft className="w-[15px] h-[15px]" />
          </PressButton>
        )}
      </div>

      {/* Borderless Native-Style Account Switcher */}
      <div className="px-2.5 pb-2 flex flex-col gap-1">
        {sidebarCollapsed && (
          <PressButton
            size="icon"
            tooltip={uiText("展开侧栏")}
            onClick={toggleSidebar}
            className="waftmail-liquid-pill mx-auto mb-1 w-8 h-8 p-0 justify-center text-[var(--waftmail-ink-2)] hover:text-[var(--waftmail-ink)] hover:bg-[var(--waftmail-liquid-hover)]"
          >
            <PanelLeft className="w-[15px] h-[15px]" />
          </PressButton>
        )}
        <Popover.Root open={accountMenuOpen} onOpenChange={setAccountMenuOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className={cn(
                "w-full min-w-0 flex items-center gap-2 rounded-[8px] py-1.5 text-left transition-colors duration-120 hover:bg-[var(--waftmail-wash)] press-scale cursor-default",
                sidebarCollapsed ? "justify-center px-0" : "px-2"
              )}
            >
              <span className="w-5 h-5 shrink-0 flex items-center justify-center">
                {currentAccount ? (
                  <ProviderIcon provider={currentAccount.provider} size={17} />
                ) : (
                  <Layers className="w-[16px] h-[16px] text-[var(--waftmail-ink-2)]" />
                )}
              </span>

              <motion.div
                initial={false}
                animate={{
                  opacity: sidebarCollapsed ? 0 : 1,
                  x: sidebarCollapsed ? -6 : 0,
                }}
                transition={{ duration: 0.14, ease: EASE_APPLE }}
                className={cn(
                  "min-w-0 flex-1 flex items-center gap-1.5",
                  sidebarCollapsed && "hidden"
                )}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold text-[var(--waftmail-ink)] leading-tight">
                    {currentAccount ? currentAccount.displayName : uiText("全部邮箱")}
                  </div>
                  <div className="truncate text-[10.5px] text-[var(--waftmail-ink-3)] leading-tight mt-0.5 tabular-nums">
                    {currentAccount
                      ? currentAccount.email
                      : uiText("{0} 账号 · {1} 未读", accounts.length, totalUnread)}
                  </div>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-[var(--waftmail-ink-3)] shrink-0" />
              </motion.div>
            </button>
          </Popover.Trigger>

          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={6}
              className="waftmail-popover-content z-[150] w-64 rounded-xl border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] p-1.5 shadow-[var(--waftmail-modal-shadow)]"
            >
              <button
                type="button"
                onClick={() => {
                  setAccountMenuOpen(false);
                  void selectAccount(null);
                }}
                className={cn(
                  "w-full flex items-center justify-between rounded-lg px-2.5 py-2 text-[12.5px] hover:bg-[var(--waftmail-wash)] cursor-default",
                  activeAccountId === null && "bg-[var(--waftmail-wash)] font-medium"
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Layers className="w-4 h-4 text-[var(--waftmail-accent)]" />
                  <span>{uiText("全部邮箱（统一视图）")}</span>
                </span>
                {totalUnread > 0 && (
                  <span className="text-[11px] text-[var(--waftmail-ink-3)] tabular-nums">
                    {totalUnread}
                  </span>
                )}
              </button>

              <div className="my-1 h-px bg-[var(--waftmail-border)]" />

              {accounts.map((acc) => {
                const st = syncStatus[acc.id];
                return (
                  <button
                    key={acc.id}
                    type="button"
                    onClick={() => {
                      setAccountMenuOpen(false);
                      void selectAccount(acc.id);
                    }}
                    className={cn(
                      "w-full flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--waftmail-wash)] cursor-default",
                      activeAccountId === acc.id && "bg-[var(--waftmail-wash)]"
                    )}
                  >
                    <ProviderIcon provider={acc.provider} size={16} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-[var(--waftmail-ink)]">
                          {acc.displayName}
                        </span>
                        {acc.needsReauth && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--waftmail-amber)] shrink-0" title={uiText("需要重新授权")} />
                        )}
                        {st?.state === "syncing" && (
                          <span className="w-1.5 h-1.5 rounded-full bg-[var(--waftmail-accent)] animate-pulse shrink-0" />
                        )}
                      </div>
                      <div className="truncate text-[11px] text-[var(--waftmail-ink-3)]">
                        {acc.email}
                      </div>
                    </div>
                    {activeAccountId === acc.id && (
                      <Check className="w-3.5 h-3.5 text-[var(--waftmail-accent)]" />
                    )}
                  </button>
                );
              })}

              <div className="my-1 h-px bg-[var(--waftmail-border)]" />

              <button
                type="button"
                onClick={() => {
                  setAccountMenuOpen(false);
                  setAddAccountOpen(true);
                }}
                className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-[12.5px] font-medium text-[var(--waftmail-accent-text)] hover:bg-[var(--waftmail-accent-soft)] cursor-default"
              >
                <Plus className="w-4 h-4" />
                <span>{uiText("添加邮箱账号…")}</span>
              </button>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      </div>

      {/* Primary Navigation: Flow + System Folders on Fixed Left Axis */}
      <nav className="flex-1 overflow-y-auto waftmail-scroll px-2.5 pb-3 space-y-0.5">
        {sidebarCollapsed && (
          <button
            type="button"
            onClick={() => openCompose()}
            title={uiText("写邮件 (C)")}
            className="w-full h-[30px] flex items-center justify-center rounded-[7px] text-[var(--waftmail-ink-2)] hover:text-[var(--waftmail-ink)] hover:bg-[var(--waftmail-wash)] press-scale cursor-default mb-1"
          >
            <SquarePen className="w-[15px] h-[15px] shrink-0" />
          </button>
        )}

        {/* 逐封待处理入口 */}
        <button
          type="button"
          data-tour="flow"
          onClick={() => setViewMode("flow")}
          title={sidebarCollapsed ? uiText("待处理") : undefined}
          className={cn(
            "relative z-10 w-full h-[30px] flex items-center gap-2.5 rounded-[7px] text-[12.5px] transition-colors duration-120 press-scale cursor-default",
            sidebarCollapsed ? "justify-center px-0" : "pl-[10px] pr-2",
            viewMode === "flow"
              ? "text-[var(--waftmail-ink)] font-medium"
              : "text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink)]"
          )}
        >
          {viewMode === "flow" && (
            <motion.span
              layoutId="waftmail-folder-pill"
              transition={SPRING_SNAPPY}
              className="absolute inset-0 -z-10 rounded-[7px] bg-[var(--waftmail-wash-strong)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
            />
          )}
          <ListTodo
            className={cn(
              "w-[15px] h-[15px] shrink-0 transition-colors",
              viewMode === "flow"
                ? "text-[var(--waftmail-ink)]"
                : "text-[var(--waftmail-ink-3)]"
            )}
          />
          {!sidebarCollapsed && (
            <>
              <span className="truncate flex-1 text-left">{uiText("待处理")}</span>
              {flowUnread > 0 && (
                <AnimatedNumber
                  value={flowUnread}
                  className="text-[11px] font-medium text-[var(--waftmail-ink-3)] tabular-nums"
                />
              )}
            </>
          )}
        </button>

        <div className="my-1.5 h-px bg-[var(--waftmail-border-subtle)] mx-1" />

        {SYSTEM_FOLDERS.map((item) => {
          const Icon = item.icon;
          const active =
            viewMode === "inbox" &&
            activeFolderRole === item.role &&
            activeFolderId === null;
          const count = countForRole(item.role);

          return (
            <button
              key={item.role}
              type="button"
              onClick={() => void selectFolder(item.role, null)}
              title={sidebarCollapsed ? uiText(item.label) : undefined}
              className={cn(
                "relative z-10 w-full h-[30px] flex items-center gap-2.5 rounded-[7px] text-[12.5px] transition-colors duration-120 press-scale cursor-default",
                sidebarCollapsed ? "justify-center px-0" : "pl-[10px] pr-2",
                active
                  ? "text-[var(--waftmail-ink)] font-medium"
                  : "text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink)]"
              )}
            >
              {active && (
                <motion.span
                  layoutId="waftmail-folder-pill"
                  transition={SPRING_SNAPPY}
                  className="absolute inset-0 -z-10 rounded-[7px] bg-[var(--waftmail-wash-strong)] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
                />
              )}
              <Icon
                className={cn(
                  "w-[15px] h-[15px] shrink-0 transition-colors",
                  active
                    ? "text-[var(--waftmail-ink)]"
                    : "text-[var(--waftmail-ink-3)]"
                )}
              />
              {!sidebarCollapsed && (
                <>
                  <span className="truncate flex-1 text-left">{uiText(item.label)}</span>
                  {count > 0 && (
                    <AnimatedNumber
                      value={count}
                      className="text-[11px] font-medium text-[var(--waftmail-ink-3)]"
                    />
                  )}
                </>
              )}
            </button>
          );
        })}

        {customFolders.length > 0 && !sidebarCollapsed && (
          <div className="pt-3.5">
            <div className="px-2.5 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--waftmail-ink-3)]">
              {uiText("文件夹 / 标签")}
            </div>
            <div className="space-y-0.5">
              {customFolders.map((folder) => {
                const active = viewMode === "inbox" && activeFolderId === folder.id;
                return (
                  <ContextMenu.Root key={folder.id}>
                    <ContextMenu.Trigger asChild>
                      <button
                        type="button"
                        onClick={() => void selectFolder("label", folder.id)}
                        className={cn(
                          "relative z-10 w-full h-[30px] flex items-center gap-2.5 rounded-[8px] pl-[10px] pr-2 text-[12.5px] transition-colors duration-120 cursor-default",
                          active
                            ? "text-[var(--waftmail-ink)] font-medium"
                            : "text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink)]"
                        )}
                      >
                        {active && (
                          <motion.span
                            layoutId="waftmail-folder-pill"
                            transition={SPRING_SNAPPY}
                            className="absolute inset-0 -z-10 rounded-[8px] bg-[var(--waftmail-wash-strong)]"
                          />
                        )}
                        <Tag
                          className="w-3.5 h-3.5 shrink-0"
                          style={{
                            color: folder.color ?? "var(--waftmail-ink-3)",
                          }}
                        />
                        <span className="truncate flex-1 text-left">
                          {folder.name}
                        </span>
                        {folder.unreadCount > 0 && (
                          <AnimatedNumber
                            value={folder.unreadCount}
                            className="text-[11px] text-[var(--waftmail-ink-3)]"
                          />
                        )}
                      </button>
                    </ContextMenu.Trigger>
                    <ContextMenu.Portal>
                      <ContextMenu.Content className="waftmail-context-content z-[200] w-48 rounded-xl border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] p-1.5 shadow-[var(--waftmail-modal-shadow)]">
                        <div className="px-2 py-1 text-[11px] text-[var(--waftmail-ink-3)]">
                          {uiText("选择标签颜色")}
                        </div>
                        <div className="flex items-center gap-1.5 px-2 py-1.5">
                          {LABEL_COLORS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              onClick={() =>
                                void handleSetFolderColor(folder.id, c)
                              }
                              className="w-4 h-4 rounded-full border border-white/20 hover:scale-110 transition-transform"
                              style={{ background: c }}
                            />
                          ))}
                        </div>
                      </ContextMenu.Content>
                    </ContextMenu.Portal>
                  </ContextMenu.Root>
                );
              })}
            </div>
          </div>
        )}
      </nav>

      {/* Quiet 40px Footer Strip */}
      <div className="h-10 shrink-0 px-2.5 border-t border-[var(--waftmail-border)] flex items-center justify-between gap-1">
        {!sidebarCollapsed ? (
          <>
            <button
              type="button"
              data-tour="add-account"
              onClick={() => setAddAccountOpen(true)}
              className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink)] press-scale cursor-default"
            >
              <Plus className="w-3.5 h-3.5 text-[var(--waftmail-ink-3)]" />
              <span>{uiText("添加邮箱")}</span>
            </button>
            <div className="flex items-center gap-0.5">
              <PressButton size="icon" tooltip={uiText("切换主题")} onClick={cycleTheme}>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={settings.theme}
                    initial={{ opacity: 0, rotate: -25, scale: 0.75 }}
                    animate={{ opacity: 1, rotate: 0, scale: 1 }}
                    exit={{ opacity: 0, rotate: 25, scale: 0.75 }}
                    transition={{ duration: 0.14, ease: EASE_APPLE }}
                    className="inline-flex"
                  >
                    {settings.theme === "light" ? (
                      <Sun className="w-3.5 h-3.5" />
                    ) : settings.theme === "dark" ? (
                      <Moon className="w-3.5 h-3.5" />
                    ) : (
                      <Monitor className="w-3.5 h-3.5" />
                    )}
                  </motion.span>
                </AnimatePresence>
              </PressButton>
              <PressButton
                size="icon"
                tooltip={uiText("设置")}
                shortcut="⌘,"
                onClick={() => setSettingsOpen(true)}
              >
                <Settings className="w-3.5 h-3.5" />
              </PressButton>
            </div>
          </>
        ) : (
          <div className="w-full flex items-center justify-center">
            <PressButton
              size="icon"
              tooltip={uiText("设置 (⌘,)")}
              onClick={() => setSettingsOpen(true)}
            >
              <Settings className="w-4 h-4" />
            </PressButton>
          </div>
        )}
      </div>
    </motion.aside>
  );
}
