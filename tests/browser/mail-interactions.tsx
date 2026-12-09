import * as Tooltip from "@radix-ui/react-tooltip";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { AddAccountModal } from "@/components/AddAccountModal";
import { ComposeWindowRoot } from "@/components/ComposeWindow";
import { DecisionSettings } from "@/components/DecisionSettings";
import { SnoozePopover } from "@/components/SnoozePopover";
import { applyUiLanguage } from "@/i18n";
import type { UiLanguage } from "@/i18n/languages";
import { replyFields } from "@/lib/reply";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import type { ComposeDraft, MessageDetail, ProviderPreset } from "@/types/mail";

const account = { id: "demo", displayName: "Example", email: "sender@example.test", provider: "demo" };
const preset = { id: "customImap", name: "自定义邮箱", authMethod: "password",
  imapHost: "imap.example.test", imapPort: 993, smtpHost: "smtp.example.test", smtpPort: 465,
  imapTls: true, smtpTls: "tls", accentColor: "#2563eb" } as ProviderPreset;
const baseDraft: ComposeDraft = { accountId: "demo", mode: "new", to: [], cc: [], bcc: [], subject: "", htmlBody: "<p>请查阅附件。</p>", attachments: [] };
const originalReplyMessage: MessageDetail = {
  id: "orig-1",
  threadId: "thread-orig-1",
  accountId: "demo",
  rfcMessageId: "<orig-1@example.test>",
  subject: "项目报价核对",
  snippet: "请查阅附件中的报价单。",
  from: { name: "林知夏", email: "zhixia@example.test" },
  replyTo: [],
  to: [{ name: "Example", email: "sender@example.test" }],
  cc: [],
  bcc: [],
  date: Date.UTC(2026, 11, 9, 10, 30),
  isUnread: false,
  isStarred: false,
  isDraft: false,
  htmlBody: `<p>请查阅附件中的报价单。</p><img src="https://tracker.example.test/open.gif" width="1" height="1" /><table><tr><td>项目</td><td>价格</td></tr></table><p><a href="https://example.test/quote">查看详情</a></p>`,
  textBody: "请查阅附件中的报价单。\n项目 价格",
  trackerCount: 1,
  trackerVendors: ["tracker.example.test"],
  attachments: [],
};
let activeDraft: ComposeDraft = baseDraft;
let root: Root | undefined;
const sent: unknown[] = [];
const sendDelays: number[] = [];
const reminders: number[] = [];
const accountRequests: { command: string; args: unknown }[] = [];
const decisions: boolean[] = [];
const backfills: boolean[] = [];
const pastedFiles: string[] = [];
export const decisionSaves = () => decisions;
export const backfillActions = () => backfills;
export const deliveries = () => sent;
export const deliveryDelays = () => sendDelays;
export const pickedTimes = () => reminders;
export const accountsSubmitted = () => accountRequests;
export const stagedImages = () => pastedFiles;

export function open(
  view: "compose" | "snooze" | "account" | "decision",
  language: UiLanguage = "zh-CN",
  customDraft?: ComposeDraft
) {
  root?.unmount();
  activeDraft = customDraft ?? baseDraft;
  sent.length = reminders.length = 0;
  sendDelays.length = 0;
  accountRequests.length = 0;
  decisions.length = 0;
  backfills.length = 0;
  pastedFiles.length = 0;
  let decision = {
    enabled: false, provider: "jev", baseUrl: "https://decision.example.test", model: "synthetic",
    protocol: "systemone", reply: true, categories: true, sendCheck: true, phishing: true, hasApiKey: false,
  };
  let backfill = false;
  applyUiLanguage(language);
  mockWindows(view === "compose" ? "compose-fixture" : "main");
  mockIPC(async (command, args) => {
    switch (command) {
      case "get_settings": return { ...useWaftmailStore.getState().settings, language };
      case "list_accounts": return [account];
      case "compose_window_draft": return activeDraft;
      case "stage_attachment": {
        const { dataBase64 } = args as { dataBase64: string };
        pastedFiles.push(dataBase64);
        return { stagedId: "synthetic-image", size: atob(dataBase64).length };
      }
      case "suggest_contacts": {
        const { query } = args as { query: string };
        const address = query === "old" ? "stale" : "lin";
        if (query === "old") await new Promise((resolve) => setTimeout(resolve, 300));
        return [1, 2].map(n => ({ name: "林", email: address + n + "@example.test", score: 3 - n }));
      }
      case "queue_delivery": {
        const { req, delaySeconds } = args as { req: unknown; delaySeconds: number };
        sent.push(req);
        sendDelays.push(delaySeconds);
        return { deliveryId: "demo-id", sendAt: Date.now() + delaySeconds * 1000 };
      }
      case "discover_email_autoconfig": {
        const { email } = args as { email: string };
        if (email.endsWith("@imap-only.example.test")) {
          return {
            found: true, imapHost: "imap.imap-only.example.test", imapPort: 993, imapTls: true,
            smtpHost: "smtp.imap-only.example.test", smtpPort: 465, smtpTls: "tls",
            imapVerified: true, smtpVerified: true, needsImapId: false,
          };
        }
        return {
          found: false, imapHost: "", imapPort: 0, imapTls: false,
          smtpHost: "smtp.example.test", smtpPort: 465, smtpTls: "tls",
          imapVerified: false, smtpVerified: true, needsImapId: false,
          pop3Only: true, pop3Host: "pop.example.test", pop3Port: 110, pop3Security: "starttls",
        };
      }
      case "test_imap_connection": {
        accountRequests.push({ command, args });
        const { email, serverConfig } = args as { email: string; serverConfig: { pop3?: { port: number } } };
        if (email === "certificate@example.test") {
          return { ok: false, message: "无法验证 IMAP 服务器的证书。请检查网络或联系邮箱管理员。" };
        }
        if (serverConfig.pop3?.port === 465) {
          return { ok: false, message: "这个端口提供的是 SMTP 发信服务，请填写 POP3 收信端口。" };
        }
        return serverConfig.pop3
          ? { ok: true, message: "Fixture POP3 passed" }
          : { ok: false, message: "Fixture timeout" };
      }
      case "get_decision_config": return decision;
      case "test_decision_connection": return { ok: true, message: "Connection available", latencyMs: 1 };
      case "save_decision_config": {
        const { req } = args as { req: typeof decision & { apiKey: string | null } };
        decisions.push(req.enabled);
        const { apiKey, ...saved } = req;
        decision = {
          ...saved,
          baseUrl: saved.provider === "jev" ? "https://decision.example.test" : saved.baseUrl,
          hasApiKey: apiKey ? true : decision.hasApiKey,
        };
        return decision;
      }
      case "decision_backfill": {
        const { start } = args as { start?: boolean };
        if (typeof start === "boolean") {
          backfill = start;
          backfills.push(start);
        }
        return backfill;
      }
      case "add_password_account": accountRequests.push({ command, args }); return account;
      case "list_folders":
      case "list_threads": return [];
      default: return null;
    }
  }, { shouldMockEvents: true });
  useWaftmailStore.setState({ presets: [preset], addAccountOpen: view === "account" });
  const host = document.getElementById("root") ?? document.body.appendChild(document.createElement("div"));
  host.id = "root";
  root = createRoot(host);
  flushSync(() => root!.render(<Tooltip.Provider>
    {view === "compose" ? <ComposeWindowRoot /> : view === "account" ? <AddAccountModal /> : view === "decision" ? <DecisionSettings /> :
      <SnoozePopover onSelect={(time) => reminders.push(time)}><button>稍后提醒</button></SnoozePopover>}
  </Tooltip.Provider>));
}

export function type(selector: string, value: string) {
  const node = document.querySelector<HTMLInputElement>(selector)!;
  node.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
}
export function select(selector: string, value: string) {
  const node = document.querySelector<HTMLSelectElement>(selector)!;
  node.value = value;
  node.dispatchEvent(new Event("change", { bubbles: true }));
}
export function key(selector: string, key: string, composing = false) {
  document.querySelector(selector)!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, isComposing: composing }));
}
export function paste(selector: string, text: string) {
  const data = new DataTransfer();
  data.setData("text/plain", text);
  document.querySelector(selector)!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}
export function pasteImage(selector: string) {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  const data = new DataTransfer();
  data.items.add(new File([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], "截图.png", { type: "image/png" }));
  document.querySelector(selector)!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}
export function openReplyFixture(language: UiLanguage = "zh-CN") {
  applyUiLanguage(language);
  const replyDraft: ComposeDraft = {
    ...replyFields(originalReplyMessage, "reply", account.email),
    cc: [],
    bcc: [],
    attachments: [],
    draftId: "draft:reply-quote-fixture",
  };
  open("compose", language, replyDraft);
}

export function reopenReplyDraftHtml(savedHtmlBody: string, language: UiLanguage = "zh-CN") {
  const savedDraft: ComposeDraft = {
    ...replyFields(originalReplyMessage, "reply", account.email, { includeQuote: false }),
    cc: [],
    bcc: [],
    attachments: [],
    htmlBody: savedHtmlBody,
    quotedReply: null,
    draftId: "draft:reply-quote-reopened",
  };
  open("compose", language, savedDraft);
}

export function click(text: string) {
  const button = [...document.querySelectorAll("button")].find(item => (item.textContent ?? "").trim().startsWith(text));
  if (!button) throw new Error("Missing button " + text);
  button.click();
}
