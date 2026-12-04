import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { SecurityCard } from "@/components/SecurityCard";
import { applyUiLanguage } from "@/i18n";
import { translate, translateDiagnostic } from "@/i18n/catalog";
import type { UiLanguage } from "@/i18n/languages";
import type { MessageDetail, SecurityAnalysis } from "@/types/mail";

const approvalText = "链接文字显示的网站与实际打开的网站不同。";
const attachmentWarning = "这个 Office 文件可以包含宏。";
const filename = "測試文件.docm";
const legacyAiNote = "既有的简中复核内容";
const analysis: SecurityAnalysis = {
  messageId: "mock-security-mail",
  riskLevel: "danger",
  score: 65,
  summary: "检测到高风险特征：变更收款账户并指定了其他回复域、邮件要求填写密码或验证码。",
  senderVerdict: "",
  domainVerdict: "",
  recommendation: "建议通过官方网站独立核对，避免在邮件链接内操作。",
  findings: [
    {
      id: "payment-reply-change",
      category: "sender",
      severity: "danger",
      title: "变更收款账户并指定了其他回复域",
      detail: "邮件从 sender@example.invalid 发出，要求变更收款账户，回复将发往 reply@unrelated.invalid。请用已有联系方式核实。",
    },
    {
      id: "credential-fields",
      category: "content",
      severity: "warn",
      title: "邮件要求填写密码或验证码",
      detail: "正文在账户处置通知中要求提供资料，并列出了密码或验证码填写项。",
    },
    {
      id: "active-attachment",
      category: "attachment",
      severity: "info",
      title: "含需核实的附件",
      detail: filename + "：" + attachmentWarning,
    },
  ],
  domainHealth: { domain: "example.invalid", checkedLive: true },
  aiReview: { cacheKey: "fixture-old", note: legacyAiNote },
  analyzedAt: 0,
};

export function inspect(language: UiLanguage) {
  applyUiLanguage(language);
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const message = {
    id: analysis.messageId,
    accountId: "fixture-account",
    from: { email: "sender@example.invalid", name: "Fixture" },
    subject: "Notice",
    isSpam: false,
    isDraft: false,
    securityAnalysis: analysis,
  } as MessageDetail;
  try {
    flushSync(() => root.render(createElement(SecurityCard, {
      message,
      blockedTrackers: 1,
      trackerVendors: ["微型远程图片", "SendGrid"],
    })));
    const details = [...host.querySelectorAll("button")].find((button) =>
      button.textContent === translate(language, "查看详情"),
    );
    if (!details) throw new Error("Missing security details button");
    flushSync(() => details.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const text = dialog.textContent ?? "";
    const summary = [...dialog.querySelectorAll("p")].find((paragraph) => {
      const firstTitle = translate(language, analysis.findings[0].title);
      return paragraph.textContent?.includes(firstTitle);
    })?.textContent ?? "";
    const localizedLink = translateDiagnostic(language, approvalText);
    const localizedOtp = translate(language, "验证码 {0} 已复制", ["052193"]);
    return JSON.stringify({
      language: document.documentElement.lang,
      heading: text.includes(translate(language, "高危钓鱼警报")),
      summaryShowsBothReasons: analysis.findings.slice(0, 2).every(({ title }) =>
        summary.includes(translate(language, title)),
      ),
      rawChineseSummary: summary.includes("邮件要求填写密码或验证码"),
      keepsAddresses: text.includes("sender@example.invalid") && text.includes("reply@unrelated.invalid"),
      attachment: text.includes(filename) && text.includes(translate(language, attachmentWarning)),
      tracker: text.includes(translate(language, "微型远程图片")) && text.includes("SendGrid"),
      legacyNoteVisible: text.includes(legacyAiNote),
      linkTranslated: localizedLink !== approvalText,
      otpTranslated: localizedOtp !== "验证码 052193 已复制" && localizedOtp.includes("052193"),
    });
  } finally {
    flushSync(() => root.unmount());
    host.remove();
  }
}
