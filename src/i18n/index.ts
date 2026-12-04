import { useSyncExternalStore } from "react";
import { translate, translateDiagnostic } from "./catalog";
import {
  DEFAULT_UI_LANGUAGE,
  detectUiLanguage,
  isUiLanguage,
  normalizeUiLanguage,
  type UiLanguage,
} from "./languages";

const LANGUAGE_KEY = "waftmail.ui-language";

/** The interface language the operating system prefers, mapped to a supported one. */
export function systemUiLanguage(): UiLanguage {
  if (typeof navigator === "undefined") return detectUiLanguage([]);
  const preferred = navigator.languages?.length ? navigator.languages : [navigator.language];
  return detectUiLanguage(preferred);
}

// The last applied choice is cached so the first frame already uses it. Without one this is a
// first run: follow the system until the saved settings arrive (and then keep that choice).
function readCachedLanguage(): UiLanguage {
  try {
    const cached = window.localStorage.getItem(LANGUAGE_KEY);
    if (isUiLanguage(cached)) return cached;
  } catch {
    // Fall through to the system preference.
  }
  return systemUiLanguage();
}

let uiLanguage = readCachedLanguage();
const listeners = new Set<() => void>();

if (typeof document !== "undefined") document.documentElement.lang = uiLanguage;

export function getUiLanguage() {
  return uiLanguage;
}

export function applyUiLanguage(value: unknown) {
  const language = normalizeUiLanguage(value);
  const changed = language !== uiLanguage;
  uiLanguage = language;
  if (typeof document !== "undefined") document.documentElement.lang = language;
  try {
    window.localStorage.setItem(LANGUAGE_KEY, language);
  } catch {
    // The database is authoritative when WebView storage is unavailable.
  }
  if (changed) listeners.forEach((listener) => listener());
  return language;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useUiLanguage() {
  return useSyncExternalStore(subscribe, getUiLanguage, () => DEFAULT_UI_LANGUAGE);
}

export function uiText(source: string, ...values: unknown[]) {
  return translate(uiLanguage, source, values);
}

export function uiDiagnostic(value: unknown) {
  return translateDiagnostic(uiLanguage, value instanceof Error ? value.message : String(value));
}
