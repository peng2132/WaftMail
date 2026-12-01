import { DEFAULT_UI_LANGUAGE, type UiLanguage } from "./languages";
import en from "./messages/en.json";
import es from "./messages/es.json";
import fr from "./messages/fr.json";
import ja from "./messages/ja.json";
import zhHant from "./messages/zh-Hant.json";

const catalogs: Record<UiLanguage, Readonly<Record<string, string>>> = {
  "zh-CN": {},
  "zh-Hant": zhHant,
  en,
  ja,
  fr,
  es,
};

interface DiagnosticPattern {
  key: string;
  prefix: string;
  indexes: number[];
  source: string;
  /** Compiled the first time a message starts with this pattern's prefix. */
  pattern?: RegExp;
}

// Only needed to translate an error message that carries values, which most sessions never
// do: the list is made on first use, and each expression when a message first reaches it.
let diagnosticPatterns: DiagnosticPattern[] | undefined;

function getDiagnosticPatterns(): DiagnosticPattern[] {
  return (diagnosticPatterns ??= Object.keys(en)
    .filter((key) => /\{\d+\}/.test(key))
    .map((key) => {
      const parts = key.split(/(\{\d+\})/);
      const indexes: number[] = [];
      const pattern = parts.map((part, index) => {
        if (index % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        indexes.push(Number(part.slice(1, -1)));
        return "(.+?)";
      }).join("");
      return { key, prefix: parts[0], indexes, source: "^" + pattern + "$" };
    }));
}

export function translate(
  language: UiLanguage,
  source: string,
  values: readonly unknown[] = [],
): string {
  const messages = catalogs[language] ?? catalogs[DEFAULT_UI_LANGUAGE];
  const pattern = Object.prototype.hasOwnProperty.call(messages, source) ? messages[source] : source;
  return values.length
    ? pattern.replace(/\{(\d+)\}/g, (token, index: string) =>
        Number(index) < values.length ? String(values[Number(index)]) : token,
      )
    : pattern;
}

export function translateDiagnostic(language: UiLanguage, source: string): string {
  if (language === DEFAULT_UI_LANGUAGE || !/\p{Script=Han}/u.test(source)) return source;
  const exact = translate(language, source);
  if (exact !== source) return exact;
  for (const entry of getDiagnosticPatterns()) {
    const { key, prefix, indexes } = entry;
    if (!prefix || !source.startsWith(prefix)) continue;
    const match = (entry.pattern ??= new RegExp(entry.source, "s")).exec(source);
    if (match) {
      const values: string[] = [];
      indexes.forEach((index, position) => {
        values[index] = translateDiagnostic(language, match[position + 1]);
      });
      return translate(language, key, values);
    }
  }
  const separator = source.search(/[:：]/);
  if (separator < 0) return source;
  const heading = source.slice(0, separator);
  // A leading account address ("name@example.com: …") stays; the message after it is translated.
  if (!/\p{Script=Han}/u.test(heading)) {
    const rest = source.slice(separator + 1).trimStart();
    return heading + ": " + translateDiagnostic(language, rest);
  }
  const translated = translate(language, heading);
  return heading === translated
    ? source
    : translated + " · " + source.slice(separator + 1).trimStart();
}
