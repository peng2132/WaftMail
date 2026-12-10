import * as Tooltip from "@radix-ui/react-tooltip";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { DesktopUpdateCard } from "@/components/DesktopUpdateCard";
import type { DesktopUpdater, UpdateNotice } from "@/hooks/useDesktopUpdater";
import { applyUiLanguage } from "@/i18n";

// What the update manifest of an invented 0.4.7 carries: this version and the ones before it.
const history = [
  {
    version: "0.4.7",
    notes: {
      zh: { new: ["废纸篓里的邮件可以放回删除前的位置。"], fixed: ["修复回复草稿删不掉的问题。"] },
      en: { new: ["Mail in the Trash can go back to where it was."], fixed: ["Fixed reply drafts that could not be deleted."] },
    },
  },
  {
    version: "0.4.6",
    notes: {
      zh: { improved: ["打开长邮件更快。", "搜索结果按相关度排列。"], fixed: ["修复附件名显示成乱码的问题。"] },
      en: { improved: ["Long messages open sooner.", "Search results are ordered by relevance."], fixed: ["Fixed garbled attachment names."] },
    },
  },
  {
    version: "0.4.5",
    notes: { zh: { new: ["更新前先列出错过的每个版本的更新内容。"] }, en: { new: ["Updates list what changed in every missed version."] } },
  },
];

let root: Root | null = null;
let notice: UpdateNotice;
let collapsed = false;
const calls: string[] = [];

function render() {
  const updater = {
    supported: true,
    version: notice.from,
    notice,
    checking: false,
    installing: false,
    checkForUpdate: async () => { calls.push("check"); },
    restartToUpdate: async () => { calls.push("restart"); },
    openReleases: () => { calls.push("releases"); },
  } as DesktopUpdater;
  root ??= createRoot(document.body.appendChild(document.createElement("div")));
  flushSync(() => root!.render(
    <Tooltip.Provider>
      <div className="flex h-screen w-[240px] flex-col justify-end bg-[var(--waftmail-sidebar-bg)]">
        <DesktopUpdateCard updater={updater} collapsed={collapsed} />
      </div>
    </Tooltip.Provider>,
  ));
}

export function mount(options: { from?: string; language?: string; plain?: boolean; phase?: UpdateNotice["phase"]; collapsed?: boolean } = {}) {
  applyUiLanguage(options.language ?? "zh-CN");
  collapsed = options.collapsed ?? false;
  notice = {
    version: "0.4.7",
    from: options.from ?? "0.4.5",
    notes: "### 新增\n\n- 废纸篓里的邮件可以放回删除前的位置。\n\n### 修复\n\n- 修复回复草稿删不掉的问题。",
    history: options.plain ? undefined : history,
    phase: options.phase ?? "ready",
  };
  calls.length = 0;
  render();
}

export function click(name: string, scope = "body") {
  const button = [...document.querySelectorAll<HTMLElement>(`${scope} button`)]
    .find((item) => (item.textContent?.trim() || item.getAttribute("aria-label")) === name);
  if (!button) throw new Error(`no button named ${name}`);
  button.click();
}

export function history_() {
  return [...calls];
}

export function notes() {
  const dialog = document.querySelector("[role=dialog]");
  if (!dialog) return null;
  return {
    title: dialog.querySelector("h2")?.textContent ?? "",
    since: dialog.querySelector("[data-update-since]")?.textContent ?? null,
    versions: dialog.querySelector("[data-update-versions]")?.textContent ?? null,
    groups: [...dialog.querySelectorAll("[data-update-kind]")].map((group) => ({
      heading: group.querySelector("h3")?.textContent ?? "",
      points: [...group.querySelectorAll("li")].map((item) => item.textContent ?? ""),
    })),
    plain: [...dialog.querySelectorAll("[data-update-notes] > ul > li")].map((item) => item.textContent ?? ""),
    buttons: [...dialog.querySelectorAll("button")].map((item) => item.textContent?.trim() || item.getAttribute("aria-label")),
  };
}
