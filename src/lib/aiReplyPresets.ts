import { uiText } from "@/i18n";
import type { AiReplyPreset, AiReplySettings, AppSettings } from "@/types/mail";

export const PRESET_LABEL_LIMIT = 16;
export const PRESET_PROMPT_LIMIT = 500;
export const GUIDANCE_LIMIT = 1000;

/**
 * The choices every new install starts with. Built on each call so their names and wording
 * follow the interface language until the user edits them.
 */
export function defaultAiReply(): AiReplySettings {
  return {
    quickReplies: [
      { id: "confirm", label: uiText("礼貌确认"), prompt: uiText("礼貌确认收到并同意/配合推进") },
      { id: "followup", label: uiText("追问细节"), prompt: uiText("礼貌追问关键细节、时间节点或下一步行动") },
      { id: "thanks", label: uiText("真诚致谢"), prompt: uiText("真诚致谢并简洁收尾") },
      { id: "decline", label: uiText("委婉拒绝"), prompt: uiText("温和得体地婉拒或暂缓") },
    ],
    tones: [
      { id: "professional", label: uiText("专业得体"), prompt: uiText("专业、克制、礼貌") },
      { id: "concise", label: uiText("简明扼要"), prompt: uiText("简明扼要、直接切入重点") },
      { id: "friendly", label: uiText("亲切自然"), prompt: uiText("温暖自然、有人情味但保持得体") },
    ],
    defaultTone: "professional",
    guidance: "",
  };
}

export const aiReplyOf = (settings: AppSettings): AiReplySettings =>
  settings.aiReply ?? defaultAiReply();

/** The tone to start with: the default if it still exists, else the first one. */
export function startingTone(prefs: AiReplySettings): AiReplyPreset | undefined {
  return prefs.tones.find((t) => t.id === prefs.defaultTone) ?? prefs.tones[0];
}

export const newPresetId = () => "custom-" + crypto.randomUUID().slice(0, 8);
