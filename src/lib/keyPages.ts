// Where each service's API keys are created, so settings can take the user straight there.
// Each address is the one the service's own documentation links to (checked 2026-12-02;
// Claude and Gemini 2026-12-11).
// TypeSafe only publishes its console's front page, so Jev links there.

export interface KeyPage {
  /** Who issues the key, in Chinese source text where the name has one. */
  name: string;
  url: string;
}

const KEY_PAGES: Record<string, KeyPage> = {
  // AI model presets
  deepseek: { name: "DeepSeek", url: "https://platform.deepseek.com/api_keys" },
  openai: { name: "OpenAI", url: "https://platform.openai.com/api-keys" },
  anthropic: { name: "Claude", url: "https://platform.claude.com/settings/keys" },
  gemini: { name: "Google AI Studio", url: "https://aistudio.google.com/apikey" },
  openrouter: { name: "OpenRouter", url: "https://openrouter.ai/keys" },
  siliconflow: { name: "硅基流动", url: "https://cloud.siliconflow.cn/account/ak" },
  // Decision model services
  jev: { name: "TypeSafe", url: "https://console.typesafe.ai/" },
  aliyun: { name: "阿里云百炼", url: "https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key" },
  tencent: { name: "腾讯云", url: "https://console.cloud.tencent.com/tokenhub/apikey" },
};

/** The key page of a service chosen in settings; none for a local or custom service. */
export function keyPage(service: string): KeyPage | undefined {
  return Object.hasOwn(KEY_PAGES, service) ? KEY_PAGES[service] : undefined;
}

export const KEY_PAGE_SERVICES = Object.keys(KEY_PAGES);
