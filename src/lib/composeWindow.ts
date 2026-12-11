import { emitTo, listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getAllWebviewWindows } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { uiText } from "@/i18n";
import type { ComposeDraft } from "@/types/mail";

// Each message being written has its own desktop window, labelled `compose-<n>` (see
// `src-tauri/src/compose_window.rs`). The main window keeps the follow-up work: the undo
// toast, archive-after-reply and opening settings.
const LABEL_PREFIX = "compose-";
const FINISHED = "waftmail://compose-finished";
const OPEN_SETTINGS = "waftmail://compose-open-settings";
const COMPOSE_REQUESTED = "waftmail://compose-requested";

export type ComposeFinished =
  | { kind: "queued"; deliveryId: string; sendAt: number; isReply: boolean; threadId: string | null }
  | { kind: "saved" }
  | { kind: "discarded"; draftId: string };

function currentLabel(): string | null {
  try {
    return getCurrentWindow().label;
  } catch {
    return null; // Not running inside the desktop app (e.g. a plain browser during development).
  }
}

export const isComposeWindow = () => currentLabel()?.startsWith(LABEL_PREFIX) ?? false;

export function composeWindowTitle(mode: ComposeDraft["mode"]) {
  if (mode === "forward") return uiText("转发邮件");
  if (mode === "new") return uiText("新邮件");
  return uiText("回复邮件");
}

/** Called from a compose window once its message has been queued or saved. */
export const reportComposeFinished = (result: ComposeFinished) => emitTo("main", FINISHED, result);

export const onComposeFinished = (cb: (result: ComposeFinished) => void): Promise<UnlistenFn> =>
  listen<ComposeFinished>(FINISHED, (event) => cb(event.payload));

/** Settings live in the main window; a compose window asks it to open a tab. */
export const requestSettings = (tab: string) => emitTo("main", OPEN_SETTINGS, tab);

export const onSettingsRequested = (cb: (tab: string) => void): Promise<UnlistenFn> =>
  listen<string>(OPEN_SETTINGS, (event) => cb(event.payload));

/** A new message asked for from outside the window (the menu bar item on macOS). */
export const onComposeRequested = (cb: () => void): Promise<UnlistenFn> =>
  listen(COMPOSE_REQUESTED, () => cb());

/**
 * Asks every compose window to close the way the user would: each saves its draft first.
 * Resolves true once all of them are gone, false if one is still open after a few seconds
 * (an attachment still being read, or a save that failed).
 */
export async function closeComposeWindows(): Promise<boolean> {
  const open = async () =>
    (await getAllWebviewWindows()).filter((w) => w.label.startsWith(LABEL_PREFIX));
  const windows = await open();
  if (!windows.length) return true;
  await Promise.all(windows.map((w) => w.close().catch(() => undefined)));
  for (let waited = 0; waited < 6000; waited += 150) {
    if (!(await open()).length) return true;
    await new Promise((resolve) => window.setTimeout(resolve, 150));
  }
  return false;
}
