import type { Channel } from "@tauri-apps/api/core";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { App } from "@/App";
import { applyUiLanguage } from "@/i18n";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import type { AiConfig, SaveAiConfigRequest, ThreadDetail, TranslateSegmentsRequest } from "@/types/mail";

export const passage = "Please confirm the delivery date by Friday.";
const aiConfig: AiConfig = {
  enabled: true, providerPreset: "custom", baseUrl: "https://ai.example.test",
  model: "sample", autoAnalyzePhishing: false, hasApiKey: true,
};
const account = {
  id: "work", email: "alex@example.test", displayName: "Alex", provider: "gmail",
  authMethod: "password", serverConfig: { imapHost: "imap.gmail.com" },
  color: "#3875ff", signature: "", unreadCount: 3,
};
const senders = [
  { name: "Maya Chen", email: "maya@example.test" },
  { name: "Luca Park", email: "luca@example.test" },
  { name: "设计团队", email: "design@example.test" },
];
const details = ["交付时间确认", "下周的项目评审", "新版设计稿"].map((subject, index): ThreadDetail => {
  const id = "thread-" + index;
  const date = Date.now() - index * 3600_000;
  const from = senders[index];
  const note = "Our warehouse team will book a loading slot after your confirmation.";
  const html = index === 0
    ? "<p>Hi Alex,</p><p id='passage'>Please confirm the <strong>delivery date</strong> by Friday.</p><p>" + note + "</p><p>Thanks,<br>Maya</p>"
    : "<p id='passage'>请查看下周的项目安排。</p>";
  const text = index === 0 ? "Hi Alex,\n" + passage + "\n" + note + "\nThanks, Maya" : "请查看下周的项目安排。";
  return {
    summary: {
      id, subject, accountId: account.id, accountEmail: account.email, accountColor: account.color,
      snippet: text, participants: [from], lastDate: date, messageCount: 1, isUnread: true, inInbox: true,
      isStarred: false, isDraft: false, isSent: false, isTrash: false, isImportant: false, isArchived: false,
      isSpam: false, hasAttachments: false, trackerCount: 0, labels: [],
    },
    messages: [{
      id: "message-" + index, accountId: account.id, threadId: id, subject, from, date,
      to: [{ name: "Alex", email: account.email }], cc: [], bcc: [],
      htmlBody: index === 1 ? "" : html, textBody: text, snippet: text, trackerCount: 0, trackerVendors: [],
      isUnread: true, isStarred: false, isDraft: false, attachments: [],
      securityAnalysis: {
        messageId: "message-" + index, riskLevel: "safe", score: 0, summary: "", findings: [],
        domainHealth: { domain: "example.test", checkedLive: true },
      },
    }],
  };
});

const translated = { "zh-CN": "请在周五前确认交付日期。", fr: "Veuillez confirmer la date de livraison d’ici vendredi." };
const translationRequests: TranslateSegmentsRequest[] = [];
const aiRequests: unknown[] = [];
const aiCancels: string[] = [];
const aiSetups: SaveAiConfigRequest[] = [];
let stopPending: (() => void) | undefined;
const replyRequests: unknown[] = [];
let holdReply = false;
const clipboard: string[] = [];
const cancellations: string[] = [];
const reopenedDrafts: unknown[] = [];
let pending: (() => void) | undefined;
let failNext = false;
let failNextAi: string | false = false;
let deferNext = false;

export function mount() {
  // The blank browser-test page lacks secure-context APIs available in the desktop WebView.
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
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async (text: string) => { clipboard.push(text); },
  }});
  applyUiLanguage("zh-CN");
  mockWindows("main");
  mockIPC((command, raw) => {
    switch (command) {
      case "get_settings": return {
        ...useWaftmailStore.getState().settings, language: "zh-CN", theme: "light", markReadOnOpen: false,
      };
      case "list_accounts": return [account];
      case "list_provider_presets":
      case "list_folders":
      case "list_allowed_image_senders":
      case "review_sync_ops":
      case "list_mail_todos": return [];
      case "get_cache_stats": return [0, 0];
      case "list_threads": return details.map(({ summary }) => summary);
      case "get_thread_detail": return details.find(({ summary }) => summary.id === (raw as { threadId: string }).threadId) ?? null;
      case "get_ai_config": return aiConfig;
      case "undo_scheduled_delivery": {
        const { id } = raw as { id: string };
        cancellations.push(id);
        return id === "draft:undo" ? { accountId: account.id, to: ["maya@example.test"], subject: "交付时间确认" } : null;
      }
      case "open_compose_window":
        reopenedDrafts.push((raw as { draft: unknown }).draft);
        return null;
      case "translate_segments": {
        const { req } = raw as { req: TranslateSegmentsRequest };
        translationRequests.push(req);
        const response = { translations: req.segments.map(() => translated[req.targetLang as keyof typeof translated] ?? "Late translation") };
        if (failNext) { failNext = false; return Promise.reject("Temporary translation failure"); }
        if (deferNext) {
          deferNext = false;
          return new Promise((resolve) => { pending = () => resolve(response); });
        }
        return response;
      }
      case "ai_ask_mail_selection": {
        const { text, question, contextMessageId, requestId, onEvent } = raw as {
          text: string; question: string; contextMessageId?: string; requestId: string;
          onEvent: Channel<{ delta: string }>;
        };
        aiRequests.push({ text, question, contextMessageId });
        if (failNextAi) {
          const kind = failNextAi;
          failNextAi = false;
          return Promise.reject(kind === "key"
            ? { kind, message: "AI 服务不认这个密钥，可能填错了或已失效", detail: "Incorrect API key provided" }
            : { kind, message: "Temporary AI failure", detail: "" });
        }
        const response = "对方希望你在周五前确认交付日期。你需要回复具体的交付日期。";
        // The answer arrives in pieces before the command returns it whole.
        const say = (delta: string) => onEvent.onmessage({ delta });
        if (deferNext) {
          deferNext = false;
          say("Unrelated early words");
          return new Promise((resolve, reject) => {
            pending = () => resolve("Unrelated late response");
            stopPending = () => reject({ kind: "cancelled", message: "已停止", detail: "" });
            void requestId;
          });
        }
        say("对方希望你在周五前");
        say("确认交付日期。");
        return response;
      }
      case "ai_generate_reply": {
        const { req, onEvent } = raw as { req: unknown; onEvent: Channel<{ delta: string }> };
        replyRequests.push(req);
        onEvent.onmessage({ delta: "Maya，你好！\n\n交付日期" });
        if (holdReply) {
          holdReply = false;
          return new Promise((_, reject) => {
            stopPending = () => reject({ kind: "cancelled", message: "已停止", detail: "" });
          });
        }
        onEvent.onmessage({ delta: "定在周四。" });
        return {
          subject: "Re: 交付时间确认",
          htmlBody: "<p>Maya，你好！</p><p>交付日期定在周四。</p>",
          textBody: "Maya，你好！\n\n交付日期定在周四。",
        };
      }
      case "ai_cancel":
        aiCancels.push((raw as { requestId: string }).requestId);
        stopPending?.();
        stopPending = undefined;
        return true;
      case "test_ai_connection":
        return { ok: true, message: "连接成功（模型：sample）", detail: "", latencyMs: 4 };
      case "save_ai_config": {
        const { req } = raw as { req: SaveAiConfigRequest };
        aiSetups.push(req);
        const saved = { ...aiConfig, ...req, hasApiKey: true };
        delete (saved as Partial<SaveAiConfigRequest>).apiKey;
        return saved;
      }
      default: return null;
    }
  }, { shouldMockEvents: true });
  document.title = "WaftMail";
  createRoot(document.body.appendChild(document.createElement("div"))).render(<App />);
}

export const readThread = (index: number) => useWaftmailStore.getState().selectThread(details[index].summary.id);
export const dark = () => useWaftmailStore.getState().updateSettings({ theme: "dark", darkenMessages: true });
export const disableAi = () => useWaftmailStore.getState().setAiConfig({ ...aiConfig, enabled: false });
export const clearToasts = () => toast.dismiss();
export const fail = () => { failNext = true; };
export const failAi = (kind = "server") => { failNextAi = kind; };
export const defer = () => { deferNext = true; };
export const resolve = () => { pending?.(); pending = undefined; };
export const requests = () => ({ translationRequests, aiRequests, aiCancels, aiSetups, clipboard });
export const queued = (deliveryId: string, remaining: number) => useWaftmailStore.getState().finishCompose({
  kind: "queued", deliveryId, sendAt: Date.now() + remaining, isReply: false, threadId: null,
});
export const undoResults = () => ({ cancellations, reopenedDrafts });
export const holdNextReply = () => { holdReply = true; };
export const replies = () => ({ replyRequests, aiCancels, reopenedDrafts });
