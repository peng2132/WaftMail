import type { Channel } from "@tauri-apps/api/core";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { applyUiLanguage } from "@/i18n";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import type { AiConfig, AiReplyRequest, ComposeDraft, MailTodo, ThreadDetail, ThreadTriageChange } from "@/types/mail";

const aiConfig: AiConfig = {
  enabled: true, providerPreset: "custom", baseUrl: "https://ai.example.test",
  model: "sample", autoAnalyzePhishing: false, hasApiKey: true,
};
const decision = {
  enabled: true, provider: "jev", baseUrl: "https://decision.example.test", model: "synthetic",
  protocol: "systemone", reply: true, categories: true, sendCheck: true, phishing: true, hasApiKey: true,
};
const account = {
  id: "work", email: "alex@example.test", displayName: "Alex", provider: "gmail",
  authMethod: "password", serverConfig: { imapHost: "imap.gmail.com" },
  color: "#3875ff", signature: "", unreadCount: 2,
};
const alex = { name: "Alex", email: account.email };
const maya = { name: "Maya Chen", email: "maya@example.test" };
const luca = { name: "Luca Park", email: "luca@example.test" };
const design = { name: "设计团队", email: "design@example.test" };

// The first conversation goes to several people and is waiting for an answer; the second is a notice.
const details = [
  { subject: "季度预算评审", from: maya, to: [alex, luca], cc: [design], needsReply: true, category: "people" },
  { subject: "系统维护通知", from: design, to: [alex], cc: [], needsReply: false, category: "notification" },
].map((mail, index): ThreadDetail => {
  const id = "thread-" + index;
  const date = Date.now() - index * 3600_000;
  const text = index === 0 ? "请大家周五前确认预算，我汇总后发给财务。" : "本周六凌晨系统维护两小时。";
  return {
    summary: {
      id, subject: mail.subject, accountId: account.id, accountEmail: account.email, accountColor: account.color,
      snippet: text, participants: [mail.from], lastDate: date, messageCount: 1, isUnread: true, inInbox: true,
      isStarred: false, isDraft: false, isSent: false, isTrash: false, isImportant: false, isArchived: false,
      isSpam: false, hasAttachments: false, trackerCount: 0, labels: [],
      needsReply: mail.needsReply, triageCategory: mail.category,
    },
    messages: [{
      id: "message-" + index, accountId: account.id, threadId: id, subject: mail.subject, from: mail.from, date,
      to: mail.to, cc: mail.cc, bcc: [], htmlBody: "<p>" + text + "</p>", textBody: text, snippet: text,
      trackerCount: 0, trackerVendors: [], isUnread: true, isStarred: false, isDraft: false, attachments: [],
      rfcMessageId: "<message-" + index + "@example.test>",
      securityAnalysis: {
        messageId: "message-" + index, riskLevel: "safe", score: 0, summary: "", findings: [],
        domainHealth: { domain: "example.test", checkedLive: true },
      },
    }],
  };
});

const replyRequests: AiReplyRequest[] = [];
const opened: ComposeDraft[] = [];
const filed: ThreadTriageChange[] = [];
const added: { title: string; accountId: string | null }[] = [];
const renamed: { id: string; title: string }[] = [];
let todos: MailTodo[] = [];
let sequence = 0;

export function mount() {
  let draftSequence = 0;
  if (!crypto.randomUUID) {
    Object.defineProperty(crypto, "randomUUID", { value: () => `fixture-draft-${++draftSequence}` });
  }
  const storage = new Map([["waftmail.firstRun.intro", "1"], ["waftmail.firstRun.tour", "1"]]);
  Object.defineProperty(window, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  }});
  todos = [{
    id: "todo-mail", messageId: "message-1", threadId: "thread-1", sourceSubject: "系统维护通知",
    title: "周六前保存手头的工作", dueOn: null, completed: false,
  }];
  applyUiLanguage("zh-CN");
  mockWindows("main");
  mockIPC((command, raw) => {
    const args = raw as Record<string, unknown>;
    switch (command) {
      case "get_settings": return {
        ...useWaftmailStore.getState().settings, language: "zh-CN", theme: "light", markReadOnOpen: false,
        autoExtractTodos: true,
      };
      case "list_accounts": return [account];
      case "list_provider_presets":
      case "list_folders":
      case "list_allowed_image_senders":
      case "review_sync_ops": return [];
      case "get_cache_stats": return [0, 0];
      case "list_threads": return details.map(({ summary }) => summary);
      case "get_thread_detail": return details.find(({ summary }) => summary.id === args.threadId) ?? null;
      case "get_ai_config": return aiConfig;
      case "get_decision_config": return decision;
      case "get_decision_status": return { working: false, decided: 0 };
      case "set_thread_triage": {
        const change = args.change as ThreadTriageChange;
        filed.push(change);
        for (const { summary } of details) {
          if (!change.threadIds.includes(summary.id)) continue;
          if (change.category) summary.triageCategory = change.category;
          if (typeof change.needsReply === "boolean") summary.needsReply = change.needsReply;
        }
        return change.threadIds.length;
      }
      case "ai_generate_reply": {
        const { req, onEvent } = args as { req: AiReplyRequest; onEvent: Channel<{ delta: string }> };
        replyRequests.push(req);
        onEvent.onmessage({ delta: "Maya，你好！\n\n预算我这边没有问题。" });
        return {
          subject: "Re: 季度预算评审",
          htmlBody: "<p>Maya，你好！</p><p>预算我这边没有问题。</p>",
          textBody: "Maya，你好！\n\n预算我这边没有问题。",
        };
      }
      case "open_compose_window":
        opened.push(args.draft as ComposeDraft);
        return null;
      case "list_mail_todos": return todos.map((todo) => ({ ...todo }));
      case "add_mail_todo": {
        const title = String(args.title);
        added.push({ title, accountId: (args.accountId as string | null) ?? null });
        const id = "todo-own-" + ++sequence;
        todos = [{ id, messageId: null, threadId: null, sourceSubject: "", title, dueOn: null, completed: false }, ...todos];
        return id;
      }
      case "rename_mail_todo": {
        const { id, title } = args as { id: string; title: string };
        renamed.push({ id, title });
        todos = todos.map((todo) => (todo.id === id ? { ...todo, title } : todo));
        return null;
      }
      case "update_mail_todo": {
        const { id, completed } = args as { id: string; completed: boolean | null };
        todos = completed === null
          ? todos.filter((todo) => todo.id !== id)
          : todos.map((todo) => (todo.id === id ? { ...todo, completed } : todo));
        return null;
      }
      default: return null;
    }
  }, { shouldMockEvents: true });
  const host = document.getElementById("root") ?? document.body.appendChild(document.createElement("div"));
  host.id = "root";
  createRoot(host).render(<App />);
}

export const readThread = (index: number) => useWaftmailStore.getState().selectThread(details[index].summary.id);
export const showTodos = () => useWaftmailStore.getState().setViewMode("todos");
export const results = () => ({ replyRequests, opened, filed, added, renamed, todos });
