import { AlertCircle } from "lucide-react";
import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { needsSetup, worthRetrying, type AiFailure } from "@/lib/aiStream";

/**
 * What went wrong with an AI request, in plain words, with the one thing to do next:
 * fix the setup in place, or try again. The service's own words are in the tooltip.
 */
export function AiFailureNotice({
  failure,
  onRetry,
  onSetup,
}: {
  failure: AiFailure;
  onRetry?: () => void;
  onSetup?: () => void;
}) {
  useUiLanguage();
  if (failure.kind === "cancelled") return null;
  const setup = needsSetup(failure) && onSetup;
  const retry = !setup && worthRetrying(failure) && onRetry;
  return (
    <div
      role="alert"
      data-ai-failure={failure.kind}
      title={failure.detail || undefined}
      className="flex items-start gap-1.5 rounded-[8px] bg-[rgba(220,38,38,0.1)] px-2.5 py-1.5 text-[11.5px] leading-snug text-[var(--waftmail-red)]"
    >
      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px" />
      <span className="min-w-0 flex-1 break-words">{uiDiagnostic(failure.message)}</span>
      {setup && (
        <button
          type="button"
          onClick={onSetup}
          className="shrink-0 font-medium underline-offset-2 hover:underline cursor-default"
        >
          {failure.kind === "key" ? uiText("更新密钥") : uiText("修改 AI 设置")}
        </button>
      )}
      {retry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 font-medium underline-offset-2 hover:underline cursor-default"
        >
          {uiText("重试")}
        </button>
      )}
    </div>
  );
}
