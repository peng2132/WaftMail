/**
 * The release notes of an update as separate points, without their list marks.
 *
 * The notes arrive as plain text: usually one "- " line per change, sometimes with a line
 * that continues the point above it, sometimes just a sentence or two. Each point becomes
 * one entry; a line that does not start a new point belongs to the one before it.
 */
export function updateNotePoints(notes: string | null | undefined): string[] {
  const points: string[] = [];
  let open = false;
  for (const raw of (notes ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) {
      // A blank line ends the point; the next text starts a new one.
      open = false;
      continue;
    }
    // "- text", "1. text", "2) text", "3、text"; a mark with nothing after it is an empty point.
    const mark = /^(?:[-*•·](?:\s+|$)|\d+[.)]\s+|\d+、\s*)(.*)$/.exec(line);
    if (mark) {
      const text = mark[1].trim();
      if (text) {
        points.push(text);
        open = true;
      }
    } else if (/^#{1,6}\s/.test(line)) {
      // Headings ("## 更新内容") only label the list.
      open = false;
    } else if (open) {
      points[points.length - 1] += needsSpace(points[points.length - 1], line) ? ` ${line}` : line;
    } else {
      points.push(line);
      open = true;
    }
  }
  return points;
}

/** Latin text is joined with a space; Chinese and Japanese text continues without one. */
function needsSpace(before: string, after: string): boolean {
  const cjk = /[　-〿぀-ヿ㐀-鿿＀-￯]/;
  return !cjk.test(before.slice(-1)) && !cjk.test(after.slice(0, 1));
}

export const UPDATE_NOTE_KINDS = ["new", "improved", "fixed"] as const;
export type UpdateNoteKind = (typeof UPDATE_NOTE_KINDS)[number];

export interface UpdateHistory {
  /** The versions the notes come from, newest first. */
  versions: string[];
  /** The kinds that have notes, in reading order; each note names the version it shipped in. */
  groups: { kind: UpdateNoteKind; notes: { text: string; version: string }[] }[];
}

function versionParts(version: unknown): [number, number, number] | null {
  const parts = typeof version === "string" ? /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim()) : null;
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3])] : null;
}

function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * What changed in every version after the installed one, up to the offered one.
 *
 * `history` is the list the update manifest carries: one entry per version with its notes by
 * language and kind. Someone several versions behind sees all of them, not only the newest.
 * Returns null when the manifest has no usable history for this update, so the caller can
 * fall back to the plain notes of the offered version.
 */
export function updateHistory(
  history: unknown,
  installed: string | null | undefined,
  offered: string,
  language: string,
): UpdateHistory | null {
  const newest = versionParts(offered);
  if (!newest || !Array.isArray(history)) return null;
  const current = versionParts(installed);
  const order = language.toLowerCase().startsWith("zh") ? ["zh", "en"] : ["en", "zh"];

  const entries: { version: [number, number, number]; notes: Record<string, unknown> }[] = [];
  for (const entry of history) {
    if (!entry || typeof entry !== "object") continue;
    const { version, notes } = entry as { version?: unknown; notes?: unknown };
    const parts = versionParts(version);
    if (!parts || !notes || typeof notes !== "object") continue;
    if (compareVersions(parts, newest) > 0) continue;
    // Without a known installed version only the offered one is certain to be new.
    if (current ? compareVersions(parts, current) <= 0 : compareVersions(parts, newest) !== 0) continue;
    if (entries.some((seen) => compareVersions(seen.version, parts) === 0)) continue;
    const byLanguage = notes as Record<string, unknown>;
    const chosen = order.map((name) => byLanguage[name]).find((value) => value && typeof value === "object");
    if (chosen) entries.push({ version: parts, notes: chosen as Record<string, unknown> });
  }
  entries.sort((a, b) => compareVersions(b.version, a.version));

  const versions: string[] = [];
  const groups: UpdateHistory["groups"] = UPDATE_NOTE_KINDS.map((kind) => ({ kind, notes: [] }));
  for (const entry of entries) {
    const version = entry.version.join(".");
    let listed = false;
    for (const group of groups) {
      const lines = entry.notes[group.kind];
      if (!Array.isArray(lines)) continue;
      for (const line of lines) {
        const text = typeof line === "string" ? line.trim() : "";
        if (!text) continue;
        group.notes.push({ text, version });
        listed = true;
      }
    }
    if (listed) versions.push(version);
  }
  // The offered version itself must be described; otherwise the plain notes say more.
  if (versions[0] !== newest.join(".")) return null;
  return { versions, groups: groups.filter((group) => group.notes.length > 0) };
}
