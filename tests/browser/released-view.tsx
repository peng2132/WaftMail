import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { api } from "@/lib/tauri";
import { parseReleasedView } from "@/lib/releasedView";
import { restoreView, useWaftmailStore } from "@/store/useWaftmailStore";
import type { ThreadDetail } from "@/types/mail";

const account = { id: "released-fixture", email: "reader@example.test", provider: "demo",
  displayName: "Fixture", color: "#397afb", unreadCount: 40, signature: "" };
const sender = { name: "Fixture sender", email: "sender@example.test" };
const letters = new Map<string, ThreadDetail>();
const COUNT = 120;
let handedOver: unknown = null;
let answeredTurn: unknown = null;
let releases = 0;
const kept: string[] = [];
let hidden = false;
const reads: unknown[] = [];
const listReads: number[] = [];
let refreshOnNextNotification = false;

export function refreshDeep(reorder: boolean) {
  const current = useWaftmailStore.getState();
  const rows = Array.from({ length: 300 }, (_, i) => letter(i).summary);
  for (const row of rows) letters.set(row.id, { ...letter(Number(row.id)), summary: row });
  useWaftmailStore.setState({ threads: rows, listLimit: 300, hasMoreThreads: true });
  const changed = letters.get("180")!;
  changed.summary = { ...changed.summary, isStarred: true, lastDate: changed.summary.lastDate + (reorder ? 1000 : 0) };
  listReads.length = 0;
  void current.refreshThreads([{ accountId: account.id, threadIds: ["180"], accountChanged: false, foldersChanged: false }]);
}

export function refreshState() {
  const s = useWaftmailStore.getState();
  return { sizes: listReads, updated: s.threads[180]?.isStarred, more: s.hasMoreThreads };
}

export function search() {
  useWaftmailStore.setState({ commandOpen: true });
}

export function searchState() {
  const s = useWaftmailStore.getState();
  const row = s.threads.find((t) => t.id === "mixed");
  return { folder: s.activeFolderRole, target: s.searchMessageId, reads, rowUnread: row?.isUnread };
}

export function notificationClick(messageId: string, refresh = false) {
  refreshOnNextNotification = refresh;
  return emit("waftmail://open-notification", {
    accountId: account.id, threadId: "mixed", messageId,
  });
}

export function notificationState() {
  const s = useWaftmailStore.getState();
  return { account: s.activeAccountId, mode: s.viewMode, folder: s.activeFolderRole, target: s.searchMessageId };
}

function letter(index: number): ThreadDetail {
  const id = String(index);
  const subject = "Synthetic letter " + index;
  const date = Date.now() - index * 60_000;
  const body = Array.from({ length: 60 }, (_, row) => "<p>" + subject + ", paragraph " + row + "</p>").join("");
  return {
    summary: {
      id, subject, accountId: account.id, accountEmail: account.email, accountColor: account.color,
      snippet: subject, participants: [sender], lastDate: date, messageCount: 1, isUnread: index % 3 === 0,
      inInbox: true, isStarred: false, isAnswered: false, isDraft: false, isSent: false, isTrash: false,
      isImportant: false, isArchived: false, isSpam: false, hasAttachments: false,
      folderId: "inbox", trackerCount: 0, labels: [],
    },
    messages: [{
      id, subject, threadId: id, accountId: account.id, rfcMessageId: id + "@example.test",
      from: sender, replyTo: null, to: [], cc: [], bcc: [], snippet: subject, date,
      isUnread: false, isStarred: false, isAnswered: false, isDraft: false, htmlBody: body,
      textBody: subject, trackerCount: 0, trackerVendors: [], attachments: [],
    }],
  };
}

/**
 * Starts a page the way the desktop window does: it first asks for the view a released
 * predecessor left (`handover`, as the backend would hand it back), then shows the app.
 * `missed` is what the backend kept of what happened while no page was there.
 */
export async function mount(handover: unknown = null, missed: unknown = null) {
  try {
    localStorage.setItem("waftmail.firstRun.intro", "1");
    localStorage.setItem("waftmail.firstRun.tour", "1");
  } catch {}
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  for (let index = 0; index < COUNT; index++) letters.set(String(index), letter(index));
  mockWindows("main");
  mockIPC(async (command, args) => {
    switch (command) {
      case "get_settings": return { ...useWaftmailStore.getState().settings, language: "en" };
      case "list_accounts": return [account];
      case "list_provider_presets":
      case "list_folders": return [];
      case "list_threads": {
        const { onlyUnread, limit, threadIds, folderRole } = args as {
          onlyUnread: boolean; limit: number; threadIds?: string[]; folderRole: string;
        };
        listReads.push(limit);
        if (folderRole === "spam") return [{
          ...letter(0).summary, id: "mixed", isSpam: true, subject: "Delivery notice",
          isUnread: reads.length === 0, snippet: "Later notice", messageCount: 2,
        }];
        return [...letters.values()].map((detail) => detail.summary)
          .filter((summary) => (!threadIds || threadIds.includes(summary.id)) && (!onlyUnread || summary.isUnread))
          .slice(0, limit);
      }
      case "search_messages": return ["spam-hit", "gone"].map((messageId) => ({
        threadId: "mixed", messageId, accountId: account.id, accountColor: account.color, isSpam: true,
        subject: messageId, fromName: sender.name, fromEmail: sender.email, highlightedSnippet: "needle",
        date: Date.now(), isUnread: true, hasAttachments: false,
      }));
      case "get_thread_detail": {
        const { threadId, spam } = args as { threadId: string; spam: boolean };
        if (refreshOnNextNotification && threadId === "mixed" && !spam) {
          refreshOnNextNotification = false;
          // Sync refreshes the old selection before the click's lookup completes.
          await useWaftmailStore.getState().refreshThreads();
        }
        if (threadId !== "mixed") return letters.get(threadId) ?? null;
        const base = letter(0);
        return {
          summary: { ...base.summary, id: threadId, isSpam: spam, messageCount: 2, subject: "Delivery notice",
            isUnread: !spam || reads.length === 0 },
          messages: (spam ? ["spam-hit", "newest"] : ["regular"]).map((id) => ({
            ...base.messages[0], id, threadId, isSpam: spam, isUnread: !spam || reads.length === 0,
            subject: "Delivery notice", snippet: id === "spam-hit" ? "First delivery notice" : "Later notice",
            htmlBody: id === "spam-hit" ? "<p>The first delivery notice matched your search.</p>" : "<p>Later notice</p>",
          })),
        };
      }
      case "mutate_threads": {
        const { req, spamScope, expectedMessageId } = args as {
          req: { threadIds: string[]; action: string }; spamScope: boolean; expectedMessageId?: string;
        };
        if (req.threadIds.includes("mixed")) reads.push([req.action, spamScope, expectedMessageId]);
        return null;
      }
      case "take_released_view": {
        const view = handover;
        handover = null;
        return view;
      }
      case "take_missed_events": {
        const waiting = missed;
        missed = null;
        return waiting;
      }
      case "keep_main_window":
        kept.push((args as { turn: unknown }).turn + ":" + (args as { reasons: string[] }).reasons.join(","));
        return null;
      case "release_main_window":
        releases += 1;
        handedOver = (args as { view: unknown }).view;
        answeredTurn = (args as { turn: unknown }).turn;
        return null;
      default: return null;
    }
  }, { shouldMockEvents: true });
  const view = await api.takeReleasedView().then(parseReleasedView, () => null);
  if (view) restoreView(view);
  const host = document.body.appendChild(document.createElement("div"));
  host.style.height = "100vh";
  const root = createRoot(host);
  flushSync(() => root.render(<App />));
}

const scroller = (name: string) => document.querySelector<HTMLElement>('[data-waft-scroll="' + name + '"]');

export function open(index: number) {
  void useWaftmailStore.getState().selectThread(String(index));
}

export function showUnreadOnly() {
  const button = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Unread");
  if (!button) throw new Error("Missing the Unread filter");
  button.click();
}

export function scroll(name: string, top: number) {
  const el = scroller(name);
  if (!el) throw new Error("Missing scroller " + name);
  el.scrollTop = top;
}

/** The window went out of sight, or came back. */
export function setHidden(value: boolean) {
  hidden = value;
  document.dispatchEvent(new Event("visibilitychange"));
}

export function setSettingsOpen(value: boolean) {
  useWaftmailStore.setState({ settingsOpen: value });
}

/** Puts a field on the page, as a component would: with a value, perhaps read-only. */
export function addField(type: string, value: string, readOnly = false) {
  const field = document.createElement("input");
  field.type = type;
  field.value = value;
  field.readOnly = readOnly;
  field.dataset.fixtureField = "";
  document.body.append(field);
}

export function clearFields() {
  for (const field of document.querySelectorAll("[data-fixture-field]")) field.remove();
}

/** What the backend sends once the window has been hidden for a while. */
export function requestRelease(turn: number) {
  void emit("waftmail://release-main-window", turn);
}

/** The notices on screen, as [kind, text]. */
export function notices() {
  return toast.getToasts().map((notice) => [(notice as { type?: string }).type ?? "", String((notice as { title?: unknown }).title ?? "")]);
}

/** The sync status the page holds for each account, as "account:state". */
export function syncs() {
  return Object.values(useWaftmailStore.getState().syncStatus).map((status) => status.accountId + ":" + status.state);
}

export function released() {
  return { releases, view: handedOver, turn: answeredTurn, kept };
}

export function state() {
  const store = useWaftmailStore.getState();
  return {
    status: store.listStatus,
    rows: store.threads.length,
    selected: store.selectedThreadId,
    opened: store.activeDetail?.summary.id ?? null,
    unread: store.onlyUnread,
    listTop: Math.round(scroller("list")?.scrollTop ?? -1),
    readerTop: Math.round(scroller("reader")?.scrollTop ?? -1),
    readerHeight: scroller("reader")?.scrollHeight ?? 0,
    rendered: document.querySelector('[data-tour="reader"]')?.textContent ?? "",
  };
}
