import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { uiText } from "@/i18n";
import { api } from "@/lib/tauri";
import { decisionReady, phishingHints } from "@/lib/triage";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import type { MessageTriage } from "@/types/mail";

/**
 * What the decision model noticed about a message that the local rules may not have: it
 * presses for action, asks for secrets or money, or speaks for an organisation its sender
 * does not belong to. Shown as a note of its own, next to the local result and never
 * instead of it: the risk level stays the local rules' call, and nothing here ever says a
 * message is safe.
 */
export function DecisionPhishingHint({ messageId, hidden }: { messageId: string; hidden?: boolean }) {
  const active = useWaftmailStore((s) => decisionReady(s.decisionConfig) && !!s.decisionConfig?.phishing);
  const [triage, setTriage] = useState<{ id: string; value: MessageTriage | null } | null>(null);

  useEffect(() => {
    if (!active || hidden) return;
    let cancelled = false;
    let retry: number | undefined;
    const read = (again: boolean) =>
      void api
        .getMessageTriage(messageId)
        .then((value) => {
          if (cancelled) return;
          setTriage({ id: messageId, value });
          // A message that has just arrived may not have been looked at yet.
          if (!value?.phishing && again) retry = window.setTimeout(() => read(false), 4000);
        })
        .catch(() => {});
    read(true);
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
    };
  }, [active, hidden, messageId]);

  if (!active || hidden || triage?.id !== messageId) return null;
  const hints = phishingHints(triage.value?.phishing);
  if (hints.length === 0) return null;

  return (
    <div
      role="note"
      data-decision-hint
      className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-[rgba(217,119,6,0.2)] bg-[rgba(217,119,6,0.05)] px-2.5 py-1.5 text-[11.5px] leading-snug text-[var(--waftmail-ink-2)]"
    >
      <AlertTriangle aria-hidden className="mt-[1px] h-3.5 w-3.5 shrink-0 text-[var(--waftmail-amber)]" />
      <span className="min-w-0">
        <span className="font-medium text-[var(--waftmail-ink)]">{uiText("决策模型提示")}</span>
        {uiText("：这封邮件{0}。", hints.map((hint) => uiText(hint)).join(uiText("，")))}
        <span className="text-[var(--waftmail-ink-3)]"> {uiText("仅供参考，风险等级仍由本地规则判断。")}</span>
      </span>
    </div>
  );
}
