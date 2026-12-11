// AI answers that appear as they are written, and the Stop that ends them.

import { Channel, invoke } from "@tauri-apps/api/core";

/** Why an AI request failed; decides what the reader is offered next. */
export type AiFailureKind =
  | "setup"
  | "key"
  | "quota"
  | "rate_limited"
  | "model"
  | "region"
  | "too_long"
  | "refused"
  | "timeout"
  | "network"
  | "server"
  | "rejected"
  | "output"
  | "cancelled"
  | "app";

export interface AiFailure {
  kind: AiFailureKind;
  /** Chinese source text, shown through uiDiagnostic. */
  message: string;
  /** The service's own words, for anyone troubleshooting. */
  detail: string;
}

export interface AiRun<T> {
  result: Promise<T>;
  stop: () => void;
}

/** Fixed by changing the service, key or model: offered as setup, not retry. */
export function needsSetup(failure: AiFailure): boolean {
  return ["setup", "key", "quota", "model", "region"].includes(failure.kind);
}

/** Might work if tried again as it is. */
export function worthRetrying(failure: AiFailure): boolean {
  return ["rate_limited", "timeout", "network", "server", "rejected", "output", "app"].includes(failure.kind);
}

export function asAiFailure(error: unknown): AiFailure {
  if (error && typeof error === "object" && "kind" in error && "message" in error) {
    const { kind, message, detail } = error as Partial<AiFailure>;
    return { kind: kind ?? "app", message: String(message ?? ""), detail: String(detail ?? "") };
  }
  return { kind: "app", message: error instanceof Error ? error.message : String(error), detail: "" };
}

function requestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Runs an AI command that streams its answer. `onText` receives each piece as it is written;
 * the promise settles with the whole result, which is what to keep. A failure rejects with
 * an AiFailure.
 */
export function streamAi<T>(
  command: string,
  args: Record<string, unknown>,
  onText: (piece: string) => void
): AiRun<T> {
  const id = requestId();
  const channel = new Channel<{ delta: string }>();
  let open = true;
  channel.onmessage = (event) => {
    if (open && event?.delta) onText(event.delta);
  };
  const result = invoke<T>(command, { ...args, requestId: id, onEvent: channel })
    .catch((error: unknown) => {
      throw asAiFailure(error);
    })
    .finally(() => {
      open = false;
    });
  return {
    result,
    stop: () => {
      open = false;
      void invoke("ai_cancel", { requestId: id }).catch(() => {});
    },
  };
}
