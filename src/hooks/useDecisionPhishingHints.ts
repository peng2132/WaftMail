import { useEffect, useState } from "react";
import { api } from "@/lib/tauri";
import { decisionReady, phishingHints } from "@/lib/triage";
import { useWaftmailStore } from "@/store/useWaftmailStore";
import type { MessageTriage } from "@/types/mail";

/** Read the existing model findings for a visible message, independently of its local risk score. */
export function useDecisionPhishingHints(messageId: string, visible: boolean) {
  const active = useWaftmailStore((s) => decisionReady(s.decisionConfig) && !!s.decisionConfig?.phishing);
  const [triage, setTriage] = useState<{ id: string; value: MessageTriage | null } | null>(null);

  useEffect(() => {
    if (!active || !visible) return;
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
  }, [active, visible, messageId]);

  if (!active || !visible || triage?.id !== messageId) return [];
  return phishingHints(triage.value?.phishing);
}
