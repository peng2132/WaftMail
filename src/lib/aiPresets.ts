// The AI services settings offer, each with the address and model it starts on. Models were
// checked against each service's own documentation on 2026-12-11. A saved API key belongs to
// its service and address, so an existing preset's address must not change.

export interface AiPreset {
  id: string;
  /** Chinese source text where the name has one. */
  label: string;
  baseUrl: string;
  model: string;
}

export const AI_PRESETS = [
  {
    id: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-flash",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-6-luna",
  },
  {
    id: "anthropic",
    label: "Claude",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-haiku-5-5",
  },
  {
    id: "gemini",
    label: "Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-6-luna",
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V4-Flash",
  },
  {
    id: "ollama",
    label: "本地 Ollama",
    baseUrl: "http://localhost:11434/v1",
    model: "qwen3.5:9b",
  },
  {
    id: "custom",
    label: "自定义",
    baseUrl: "",
    model: "",
  },
] as const satisfies readonly AiPreset[];

export function aiPreset(id: string): AiPreset | undefined {
  return AI_PRESETS.find((preset) => preset.id === id);
}

/** A service on this computer needs no key. */
export const keyless = (id: string) => id === "ollama";

/** A model on this computer, reached without a key. */
export function onThisComputer(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl.trim()).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127\./.test(host);
  } catch {
    return false;
  }
}

/** Whether AI features can run on these settings, or need setting up first. */
export function aiReady(cfg: { enabled: boolean; hasApiKey: boolean; baseUrl: string } | null | undefined): boolean {
  return !!cfg?.enabled && (cfg.hasApiKey || onThisComputer(cfg.baseUrl));
}
