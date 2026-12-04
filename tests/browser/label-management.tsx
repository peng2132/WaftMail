import * as Tooltip from "@radix-ui/react-tooltip";
import { mockIPC } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MailConfirmation } from "@/components/MailConfirmation";
import { Sidebar } from "@/components/Sidebar";
import type { DesktopUpdater } from "@/hooks/useDesktopUpdater";
import { applyUiLanguage } from "@/i18n";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import type { Account, Folder } from "@/types/mail";

const account = {
  id: "fixture", displayName: "Fixture", email: "mailbox@example.test",
  provider: "gmail", authMethod: "password", serverConfig: { imapHost: "imap.gmail.com" },
} as Account;

const label = (id: string, name: string, isSystem = false): Folder => ({
  id, accountId: account.id, name, remoteName: name, role: "label", isSystem, isHidden: false,
  unreadCount: 0, totalCount: 0, isPinned: true, sortOrder: 10,
});
let folders = [label("custom", "Project"), label("system", "Priority", true)];
const actions: string[] = [];

export function open() {
  applyUiLanguage("zh-CN");
  mockIPC((command, raw) => {
    const args = raw as { folderId: string; name: string; hidden: boolean };
    switch (command) {
      case "list_accounts": return [account];
      case "list_folders": return folders;
      case "list_threads": return [];
      case "rename_folder":
        if (args.name === "used") throw "此名称已被使用";
        actions.push(command);
        folders = folders.map((f) => f.id === args.folderId ? { ...f, name: args.name } : f);
        return null;
      case "delete_folder":
        actions.push(command);
        folders = folders.filter((f) => f.id !== args.folderId);
        return null;
      case "set_folder_hidden":
        actions.push(command);
        folders = folders.map((f) => f.id === args.folderId ? { ...f, isHidden: args.hidden } : f);
        return null;
      default: return null;
    }
  });
  useWaftmailStore.setState({ accounts: [account], folders, sidebarCollapsed: false });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const updater = { notice: null } as DesktopUpdater;
  flushSync(() => root.render(<Tooltip.Provider><Sidebar updater={updater} /><MailConfirmation /></Tooltip.Provider>));
}

export function menu(id: string) {
  const row = document.querySelector(`[data-drop-folder="${id}"]`)!;
  row.dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }));
}

export function choose(name: string) {
  [...document.querySelectorAll<HTMLElement>("[role=menuitem]")]
    .find((item) => item.textContent?.trim() === name)!.click();
}

export function rename(name: string) {
  const input = document.querySelector<HTMLInputElement>("#label-rename-input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

export function replaceFromWeb() {
  folders = folders.filter((f) => f.id !== "custom").concat(label("new", "Web label"));
  void useWaftmailStore.getState().refreshAll([{
    accountId: account.id, accountChanged: false, foldersChanged: true, threadIds: [],
  }]);
}

export const activeFolder = () => useWaftmailStore.getState().activeFolderId;
export const history = () => actions;
