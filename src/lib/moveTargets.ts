import { uiText } from "@/i18n";
import type { Folder, ThreadSummary } from "@/types/mail";

export type MoveDestination =
  | { kind: "inbox" }
  | { kind: "archive" }
  /** One folder per account, so a selection from several accounts can go to a shared name. */
  | { kind: "folder"; name: string; folderIds: Record<string, string> };

export interface MoveOption {
  key: string;
  name: string;
  color?: string | null;
  destination: MoveDestination;
}

const RECENT_KEY = "waftmail.moveTargets.v1";
const RECENT_MAX = 12;

/** Destination keys, most recently used first: "inbox", "archive" or folder ids. */
export function recentMoveTargets(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

function destinationKeys(destination: MoveDestination): string[] {
  return destination.kind === "folder" ? Object.values(destination.folderIds) : [destination.kind];
}

export function rememberMoveTarget(destination: MoveDestination) {
  const keys = destinationKeys(destination);
  const next = [...keys, ...recentMoveTargets().filter((key) => !keys.includes(key))];
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next.slice(0, RECENT_MAX)));
  } catch {
    // Ordering by recent use is a convenience only.
  }
}

/** Position in the recent list, or Infinity when never used. */
export function recentRank(option: MoveOption, recent: string[]): number {
  const ranks = destinationKeys(option.destination)
    .map((key) => recent.indexOf(key))
    .filter((rank) => rank >= 0);
  return ranks.length ? Math.min(...ranks) : Infinity;
}

export function destinationName(destination: MoveDestination): string {
  if (destination.kind === "inbox") return uiText("收件箱");
  if (destination.kind === "archive") return uiText("归档邮件");
  return destination.name;
}

/**
 * Where these conversations can be moved: Inbox, Archive and every folder their accounts
 * share by name. Places that already hold all of them are left out.
 */
export function moveOptions(
  targets: ThreadSummary[],
  folders: Folder[],
  currentFolderId: string | null = null
): MoveOption[] {
  if (!targets.length) return [];
  const accounts = [...new Set(targets.map((t) => t.accountId))];
  const options: MoveOption[] = [];
  if (targets.some((t) => !t.inInbox || t.isTrash || t.isSpam)) {
    options.push({ key: "inbox", name: uiText("收件箱"), destination: { kind: "inbox" } });
  }
  if (targets.some((t) => !t.isArchived || t.isTrash || t.isSpam)) {
    options.push({ key: "archive", name: uiText("归档邮件"), destination: { kind: "archive" } });
  }
  const byName = new Map<string, { color?: string | null; folderIds: Record<string, string> }>();
  for (const folder of folders) {
    if (folder.role !== "label" || !accounts.includes(folder.accountId)) continue;
    const entry = byName.get(folder.name) ?? { color: folder.color, folderIds: {} };
    entry.folderIds[folder.accountId] ??= folder.id;
    byName.set(folder.name, entry);
  }
  for (const [name, { color, folderIds }] of byName) {
    if (Object.keys(folderIds).length !== accounts.length) continue;
    const ids = Object.values(folderIds);
    if (currentFolderId && ids.includes(currentFolderId)) continue;
    if (targets.every((t) => t.folderId === folderIds[t.accountId])) continue;
    options.push({
      key: "folder:" + ids.join("|"),
      name,
      color,
      destination: { kind: "folder", name, folderIds },
    });
  }
  return options;
}
