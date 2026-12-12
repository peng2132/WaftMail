import * as Tooltip from "@radix-ui/react-tooltip";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { FlowView } from "@/components/FlowView";
import { ThreadReader } from "@/components/ThreadReader";
import { applyUiLanguage } from "@/i18n";
import { readMessageBody } from "@/lib/messageBody";
import { api } from "@/lib/tauri";
import { trimInactiveCaches, useWaftmailStore } from "@/store/useWaftmailStore";
import "@/styles/index.css";
import type { Account, MessageDetail, ThreadDetail, ThreadSummary } from "@/types/mail";

const from = { name: "Mira Chen", email: "mira@example.test" };
const subject = "Design review on Friday";
const text = "Hello everyone, please find the proposed schedule for Friday's design review below.";
const recipients = Array.from({ length: 32 }, (_, n) => ({
  name: n === 31 ? "" : "Review " + (n + 1),
  email: n === 31 ? "long-recipient-address-for-the-final-design-review@example.test" : "review-" + (n + 1) + "@example.test",
}));

function example(id: string, conversation = false): ThreadDetail {
  const summary = {
    id, subject, accountId: "example", accountEmail: "ari@example.test", participants: [from], snippet: text, labels: ["Follow-up"],
    lastDate: 1764486000000, messageCount: conversation ? 2 : 1, folderId: "inbox",
  } as ThreadSummary;
  const message = {
    id, threadId: id, accountId: "example", from, subject, date: summary.lastDate, snippet: text,
    to: [{ name: "Ari", email: "ari@example.test" }], cc: recipients,
    bcc: [{ name: "Sam", email: "sam@example.test" }], attachments: [], trackerVendors: [],
    htmlBody: "<p>" + text + "</p>", textBody: text,
    securityAnalysis: { messageId: id, riskLevel: "safe", score: 0, summary: "", findings: [], domainHealth: { domain: "example.test", checkedLive: true } },
  } as MessageDetail;
  return { summary, messages: conversation ? [{ ...message, id: id + "-earlier", cc: [], bcc: [] }, message] : [message] };
}

const first = example("first");
const next = example("second");
const thread = example("thread", true);
const layoutMail = example("layout", true);
function inlineExample(id: string) {
  const detail = example(id);
  detail.messages[0].bodyVersion = 2;
  detail.messages[0].attachments = [{
    id: id + ":att:1", messageId: id, filename: "screen.png",
    mimeType: "image/png", size: 70, isInline: true,
  }];
  return detail;
}
const inlineMail = inlineExample("example:graph:inline");
const inlineBody = {
  htmlBody: '<p>Welcome to the meeting.</p><img id="meeting-screenshot" src="cid:screen@example.test">',
  textBody: "Welcome to the meeting.",
  inlinePreviews: {},
};
const pendingInline = new Map<string, () => void>();
let requestedInline: string[] = [];
export function resolveInline() {
  for (const [id, resolve] of pendingInline) {
    pendingInline.delete(id);
    resolve();
  }
}
export const fetchingInline = () => pendingInline.size > 0;
export const inlineRequests = () => requestedInline;
export function selectInline(index: number) {
  const detail = inlineExample("example:graph:inline:" + index);
  flushSync(() => useWaftmailStore.setState({ activeDetail: detail, selectedThreadId: detail.summary.id }));
}
layoutMail.messages.forEach((message, index) => {
  message.attachments = [{
    id: "review-" + index, messageId: message.id, filename: index ? "review-summary.pdf" : "review-notes.pdf",
    mimeType: "application/pdf", size: 4096, isInline: false,
  }];
});
layoutMail.messages[1].htmlBody = [
  '<meta name="color-scheme" content="light dark">',
  '<div style="background:#141414"><p id="low-contrast" style="color:#070707">Hello, please review the latest figures.</p>',
  '<p id="good-contrast" style="color:#ececec">This text is already readable.</p></div>',
  '<div style="min-width:2000px"><a href="https://example.test/tail" style="display:block;text-align:right">The final column</a></div>',
  '<div id="divRplyFwdMsg"><p><b>From:</b> Desk<br><b>Sent:</b> Monday<br><b>To:</b> Team<br><b>Subject:</b> Review</p></div>',
  '<p id="prior-reply">This message quotes a previous discussion.</p>',
].join("");
let root: Root | undefined;
let requests: string[] = [];
let submitted: string[] = [];
let templateSequence = 0;
export const translations = () => requests;
export const translationInput = () => submitted;
export function open(view = "reader", mode = "suggest", { conversation = false, hasLocalResult = true, layout = false, inline = false, body = "" } = {}) {
  if (root) flushSync(() => root!.unmount());
  applyUiLanguage("zh-CN");
  const source = body ? example("template-" + (++templateSequence))
    : inline ? inlineMail : layout ? layoutMail : conversation ? thread : first;
  if (body) source.messages[0].htmlBody = body;
  const detail = hasLocalResult ? source : {
    ...source, messages: source.messages.map((message) => ({ ...message, securityAnalysis: undefined })),
  };
  requests = [];
  submitted = [];
  api.getThreadDetail = async (id) => id === next.summary.id ? next : detail;
  pendingInline.clear();
  requestedInline = [];
  api.getMessageBody = async (id) => ({ ...inlineBody, htmlBody: inlineBody.htmlBody + "<p>" + id + "</p>" });
  api.loadInlineImages = (id, _version, ids) => new Promise((resolve) => {
    requestedInline.push(id);
    pendingInline.set(id, () => resolve(inlineExample(id).messages[0].attachments.filter((attachment) => ids.includes(attachment.id)).map((attachment) => ({
      ...attachment, contentId: "screen@example.test",
      previewDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rXCsAAAAASUVORK5CYII=",
    }))));
  });
  api.analyzeEmailSecurity = async () => { throw new Error("Local check unavailable"); };
  api.getMessageTriage = async (id) => ({ source: "fixture", phishing: {
    urgent: id === next.summary.id ? 0 : 0.96, credentials: 0, impersonation: 0,
  } });
  api.translateSegments = async (req) => {
    requests.push(req.messageId);
    submitted.push(...req.segments);
    return { provider: "fixture", providerLabel: "Fixture", translations: req.segments.map(() => "译文"), fromCache: false };
  };
  useWaftmailStore.setState({
    accounts: [
      { id: "example", email: "ari@example.test", provider: "qq" },
      { id: "personal", email: "personal@example.test", provider: "gmail" },
    ] as Account[],
    activeDetail: detail, selectedThreadId: detail.summary.id, threads: [detail.summary, next.summary],
    flowIndex: 0, listStatus: "ready", resolvedTheme: layout ? "dark" : "light",
    translationConfig: { provider: "google", targetLanguage: "zh-CN", autoTranslate: mode, deeplEndpoint: "", microsoftRegion: "global", customBaseUrl: "", customModel: "", hasApiKey: false },
    decisionConfig: { enabled: true, hasApiKey: true, baseUrl: "https://model.example.test", model: "synthetic", provider: "custom", protocol: "chat", reply: false, categories: false, sendCheck: false, phishing: true },
  });
  const host = document.getElementById("root") ?? document.body.appendChild(document.createElement("div"));
  host.id = "root";
  host.style.width = layout ? "480px" : "";
  root = createRoot(host);
  flushSync(() => root!.render(<Tooltip.Provider>{view === "flow" ? <FlowView /> : <ThreadReader />}</Tooltip.Provider>));
}

export function nextMail() {
  flushSync(() => useWaftmailStore.setState({ activeDetail: next, selectedThreadId: next.summary.id, flowIndex: 1 }));
}

export async function trimDuringReads() {
  root?.unmount();
  const active = inlineExample("active");
  const previous = inlineExample("previous");
  const neighbour = inlineExample("neighbour");
  const calls: string[] = [];
  api.getMessageBody = async (id) => {
    calls.push(id);
    return { ...inlineBody, textBody: id };
  };
  useWaftmailStore.setState({
    activeDetail: active, selectedThreadId: active.summary.id, threads: [active.summary, neighbour.summary],
  });
  const readBoth = () => Promise.all([active, previous].map((thread) => readMessageBody(thread.messages[0])));
  const waiting = readBoth();
  trimInactiveCaches();
  const delivered = (await waiting).map((message) => message.textBody);
  await readBoth();

  // Trim just as a speculative detail finishes, before it can warm another body.
  await new Promise<void>((resolve) => {
    api.getThreadDetail = async (id) => {
      if (id === active.summary.id) return active;
      neighbour.messages[0].htmlBody = neighbour.messages[0].textBody = "";
      trimInactiveCaches();
      window.setTimeout(resolve, 0);
      return neighbour;
    };
    void useWaftmailStore.getState().selectThread(active.summary.id);
  });
  return { calls, delivered };
}
