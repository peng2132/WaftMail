// What the optional decision model adds to the window: a "needs a reply" filter and
// categories on the inbox, a second opinion on a forgotten attachment, and phishing hints.
// Everything here is plain data and rules, so it is tested without a window.

export interface DecisionConfigLike {
  enabled: boolean;
  baseUrl: string;
  model?: string;
  hasApiKey: boolean;
  reply: boolean;
  categories: boolean;
  sendCheck: boolean;
  phishing: boolean;
}

/** Category ids as the backend stores them, with the Chinese source text of their names. */
export const TRIAGE_CATEGORIES = [
  { id: "people", label: "往来邮件" },
  { id: "notification", label: "通知" },
  { id: "newsletter", label: "订阅" },
  { id: "receipt", label: "账单与订单" },
  { id: "verification", label: "验证码" },
  { id: "promotion", label: "推广" },
  { id: "other", label: "其他" },
] as const;

export type TriageCategoryId = (typeof TRIAGE_CATEGORIES)[number]["id"];
/** `"reply"` narrows the inbox to mail that needs a reply; the rest are categories. */
export type TriageFilter = "reply" | TriageCategoryId;

const CATEGORY_IDS = new Set<string>(TRIAGE_CATEGORIES.map((category) => category.id));

export function triageCategoryLabel(id: string): string | undefined {
  return TRIAGE_CATEGORIES.find((category) => category.id === id)?.label;
}

/** A service on this computer needs no key. */
export function isLocalService(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl.trim()).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127(\.\d{1,3}){3}$/.test(host);
  } catch {
    return false;
  }
}

/** What a configuration still lacks before the service can be asked anything. */
export type DecisionGap = "address" | "model" | "key";

export function decisionGap(
  config: Pick<DecisionConfigLike, "baseUrl" | "model" | "hasApiKey">
): DecisionGap | null {
  if (!config.baseUrl.trim()) return "address";
  if (config.model !== undefined && !config.model.trim()) return "model";
  if (!config.hasApiKey && !isLocalService(config.baseUrl)) return "key";
  return null;
}

/** Turned on and set up far enough to be asked anything. */
export function decisionReady(config: DecisionConfigLike | null | undefined): boolean {
  return !!config && config.enabled && decisionGap(config) === null;
}

/**
 * The services offered in settings, with the Chinese source text of their names. A known
 * service has a fixed address and interface; `custom` is any other service or small model.
 * "systemone" is a decision model's own interface, "chat" a chat model standing in for one.
 */
export const DECISION_SERVICES = [
  { id: "jev", name: "Jev", note: "TypeSafe 决策模型", model: "jev-latest", protocol: "systemone" },
  { id: "aliyun", name: "阿里云百炼", note: "决策模型", model: "decision-model", protocol: "systemone" },
  { id: "tencent", name: "腾讯云", note: "混元对话模型代答", model: "hy4-flash", protocol: "chat" },
  { id: "custom", name: "自定义", note: "其他服务或小模型", model: "", protocol: "chat" },
] as const;

export type DecisionServiceId = (typeof DECISION_SERVICES)[number]["id"];

export function decisionService(id: string) {
  return DECISION_SERVICES.find((service) => service.id === id) ?? DECISION_SERVICES[0];
}

/** What the settings page edits; the address is what the user typed, not the full endpoint. */
export interface DecisionDraft {
  enabled: boolean;
  provider: DecisionServiceId;
  address: string;
  model: string;
  protocol: string;
  reply: boolean;
  categories: boolean;
  sendCheck: boolean;
  phishing: boolean;
}

export function decisionDraftOf(
  config: (DecisionConfigLike & { provider: string; protocol: string }) | null | undefined
): DecisionDraft {
  const service = decisionService(config?.provider ?? "jev");
  const baseUrl = config?.baseUrl ?? "";
  return {
    enabled: !!config?.enabled,
    provider: service.id,
    address: service.id === "aliyun" ? aliyunHost(baseUrl) : service.id === "custom" ? baseUrl : "",
    model: config?.model?.trim() || service.model,
    protocol: service.id === "custom" ? (config?.protocol === "systemone" ? "systemone" : "chat") : service.protocol,
    reply: config?.reply ?? true,
    categories: config?.categories ?? true,
    sendCheck: config?.sendCheck ?? true,
    phishing: config?.phishing ?? true,
  };
}

/**
 * The draft after choosing another service: that service's own model and interface, or
 * what was typed for it earlier in this visit (`remembered`), so trying another tile and
 * coming back loses nothing.
 */
export function switchDecisionService(
  draft: DecisionDraft,
  to: DecisionServiceId,
  remembered?: Pick<DecisionDraft, "address" | "model" | "protocol">
): DecisionDraft {
  const service = decisionService(to);
  return {
    ...draft,
    provider: service.id,
    address: service.id === "aliyun" || service.id === "custom" ? (remembered?.address ?? "") : "",
    model: remembered?.model.trim() || service.model,
    protocol: service.id === "custom" ? (remembered?.protocol === "systemone" ? "systemone" : "chat") : service.protocol,
  };
}

/** Which filters the inbox offers with this configuration. */
export function triageFiltersOffered(
  config: DecisionConfigLike | null | undefined,
  folderRole: string
): { reply: boolean; categories: boolean } {
  const usable = decisionReady(config) && folderRole === "inbox";
  return { reply: usable && !!config?.reply, categories: usable && !!config?.categories };
}

/**
 * The filter actually sent with a list request: the chosen one while the inbox offers it,
 * otherwise none. A filter left over from before the decision model was turned off, or
 * from the inbox while another folder is shown, never hides mail.
 */
export function effectiveTriageFilter(
  config: DecisionConfigLike | null | undefined,
  folderRole: string,
  chosen: string | null | undefined
): TriageFilter | null {
  if (!chosen) return null;
  const offered = triageFiltersOffered(config, folderRole);
  if (chosen === "reply") return offered.reply ? "reply" : null;
  return offered.categories && CATEGORY_IDS.has(chosen) ? (chosen as TriageCategoryId) : null;
}

/** A phishing trait is mentioned from this probability up. */
export const PHISHING_HINT_THRESHOLD = 0.75;
/** A draft is held back for a forgotten attachment from this probability up. */
export const ATTACHMENT_THRESHOLD = 0.7;

export interface PhishingSignalsLike {
  urgent: number;
  credentials: number;
  impersonation: number;
}

/** Chinese source text of each trait worth mentioning, most likely first. */
export function phishingHints(
  signals: PhishingSignalsLike | null | undefined,
  threshold = PHISHING_HINT_THRESHOLD
): string[] {
  if (!signals) return [];
  const traits: Array<[number, string]> = [
    [signals.credentials, "索要密码、验证码或付款"],
    [signals.urgent, "催促你立刻操作"],
    [signals.impersonation, "自称的机构与发件域名不符"],
  ];
  return traits
    .filter(([p]) => Number.isFinite(p) && p >= threshold)
    .sort((a, b) => b[0] - a[0])
    .map(([, text]) => text);
}

/**
 * Whether the decision model's answer adds a "missing attachment" warning: only when the
 * draft has no attachment, the keyword check has not already raised it, and the model is
 * confident enough. No answer (off, slow, failed) never holds a message back.
 */
export function modelFlagsMissingAttachment(
  probability: number | null | undefined,
  attachmentCount: number,
  alreadyWarned: boolean
): boolean {
  return (
    attachmentCount === 0 &&
    !alreadyWarned &&
    typeof probability === "number" &&
    Number.isFinite(probability) &&
    probability >= ATTACHMENT_THRESHOLD
  );
}

/** The workspace host shown back in the Alibaba Cloud field, from the saved address. */
export function aliyunHost(baseUrl: string): string {
  try {
    const host = new URL(baseUrl.trim()).hostname;
    return host.endsWith(".maas.aliyuncs.com") ? host : "";
  } catch {
    return "";
  }
}
