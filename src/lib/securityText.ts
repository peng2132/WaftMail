import { translate, translateDiagnostic } from "@/i18n/catalog";
import type { UiLanguage } from "@/i18n/languages";
import type { SecurityAnalysis, SecurityFinding } from "@/types/mail";

export function securitySummary(language: UiLanguage, analysis: SecurityAnalysis): string {
  if (analysis.riskLevel === "safe") return translateDiagnostic(language, analysis.summary);
  const reasons = ["danger", "warn"]
    .flatMap((severity) => analysis.findings.filter((item) => item.severity === severity))
    .slice(0, 2)
    .map((item) => translateDiagnostic(language, item.title));
  if (!reasons.length) return translateDiagnostic(language, analysis.summary);
  const list = new Intl.ListFormat(language).format(reasons);
  return translate(language, analysis.riskLevel === "danger"
    ? "检测到高风险特征：{0}。"
    : "存在需要核实的特征：{0}。", [list]);
}

export function securityFindingDetail(language: UiLanguage, finding: SecurityFinding): string {
  // The name is mail content, including when it is written in Chinese.
  const separator = finding.id === "active-attachment" ? finding.detail.lastIndexOf("：") : -1;
  if (separator < 0 || language === "zh-CN") return translateDiagnostic(language, finding.detail);
  const filename = finding.detail.slice(0, separator);
  const reason = translateDiagnostic(language, finding.detail.slice(separator + 1));
  return filename + ": " + reason;
}
