export const UI_LANGUAGES = [
  { value: "zh-CN", label: "简体中文" },
  { value: "zh-Hant", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "fr", label: "Français" },
  { value: "es", label: "Español" },
] as const;

export type UiLanguage = (typeof UI_LANGUAGES)[number]["value"];

/** The language the interface is written in; the other catalogs translate from it. */
export const DEFAULT_UI_LANGUAGE: UiLanguage = "zh-CN";

/** Used on first run when none of the system's preferred languages is supported. */
export const FALLBACK_UI_LANGUAGE: UiLanguage = "en";

export function isUiLanguage(value: unknown): value is UiLanguage {
  return UI_LANGUAGES.some((language) => language.value === value);
}

export function normalizeUiLanguage(value: unknown): UiLanguage {
  return isUiLanguage(value) ? value : DEFAULT_UI_LANGUAGE;
}

/** Maps one BCP 47 tag (zh-Hant-TW, en-GB, ja…) to an interface language, if supported. */
export function uiLanguageForTag(tag: string): UiLanguage | null {
  const parts = tag.trim().replaceAll("_", "-").toLowerCase().split("-");
  switch (parts[0]) {
    case "zh": {
      // An explicit script wins over the region: zh-Hant-CN is Traditional, zh-Hans-HK Simplified.
      if (parts.includes("hant")) return "zh-Hant";
      if (parts.includes("hans")) return "zh-CN";
      return parts.some((part) => part === "tw" || part === "hk" || part === "mo")
        ? "zh-Hant"
        : "zh-CN";
    }
    case "en":
      return "en";
    case "es":
      return "es";
    case "fr":
      return "fr";
    case "ja":
      return "ja";
    default:
      return null;
  }
}

/** The first supported language in the system's preference order; English otherwise. */
export function detectUiLanguage(preferred: readonly (string | null | undefined)[]): UiLanguage {
  for (const tag of preferred) {
    const language = tag ? uiLanguageForTag(tag) : null;
    if (language) return language;
  }
  return FALLBACK_UI_LANGUAGE;
}
