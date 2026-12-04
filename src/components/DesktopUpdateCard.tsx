import { ArrowDownToLine, ChevronRight, LoaderCircle, RotateCw, X } from "lucide-react";
import { useState } from "react";
import { ModalDialog } from "@/components/ModalDialog";
import { PressButton } from "@/components/motion/PressButton";
import type { DesktopUpdater } from "@/hooks/useDesktopUpdater";
import { uiText } from "@/i18n";
import { updateNotePoints } from "@/lib/updateNotes";

export function DesktopUpdateCard({
  updater,
  collapsed,
  expand,
}: {
  updater: DesktopUpdater;
  collapsed: boolean;
  expand: () => void;
}) {
  const [deferredVersion, setDeferredVersion] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const { notice, checking, installing } = updater;
  if (!notice) return null;

  const title = uiText("发现新版 Waft {0}", notice.version);
  if (collapsed || deferredVersion === notice.version) {
    return (
      <button
        type="button"
        aria-label={title}
        title={title}
        className="mx-auto mb-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--waftmail-wash)] text-[var(--waftmail-accent)] hover:bg-[var(--waftmail-border)]"
        onClick={() => {
          setDeferredVersion(null);
          if (collapsed) expand();
        }}
      >
        <ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />
      </button>
    );
  }

  const downloading = notice.phase === "downloading";
  const failed = notice.phase === "downloadFailed";
  const busy = installing || downloading;
  const action = installing ? uiText("正在重启更新…")
    : downloading ? uiText("正在下载更新…")
    : failed ? uiText("重新下载")
    : uiText("重启更新");
  const runAction = () => void (failed ? updater.checkForUpdate(true) : updater.restartToUpdate());
  const actionIcon = busy
    ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
    : <RotateCw aria-hidden className="h-3.5 w-3.5 shrink-0" />;
  const points = updateNotePoints(notice.notes);
  const later = () => {
    setNotesOpen(false);
    setDeferredVersion(notice.version);
  };

  return (
    <section
      aria-label={title}
      data-desktop-update
      className="mx-2.5 mb-2 shrink-0 rounded-xl border border-[var(--waftmail-border)] bg-[var(--waftmail-surface)] px-3 py-2.5"
    >
      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--waftmail-ink)]" aria-live="polite">
        <ArrowDownToLine aria-hidden className="h-3.5 w-3.5 shrink-0 text-[var(--waftmail-accent)]" />
        <span className="min-w-0 break-words">{title}</span>
      </div>
      {failed && (
        <p className="mt-1 text-[11px] text-[var(--waftmail-ink-2)]" role="status">
          {uiText("下载或验证失败，可以重新下载")}
        </p>
      )}
      {/* The sidebar is too narrow to read release notes in; they open in a dialog. */}
      <button
        type="button"
        onClick={points.length ? () => setNotesOpen(true) : updater.openReleases}
        className="-ml-1.5 mt-0.5 inline-flex min-h-6 items-center gap-0.5 rounded-md px-1.5 text-[11.5px] text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink)]"
      >
        {uiText("更新内容")}
        <ChevronRight aria-hidden className="h-3 w-3 shrink-0" />
      </button>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={busy || checking}
          onClick={runAction}
          className="inline-flex min-h-7 items-center justify-center gap-1.5 rounded-md bg-[var(--waftmail-wash)] px-2 py-1 text-left text-[11.5px] leading-tight font-semibold text-[var(--waftmail-accent)] hover:bg-[var(--waftmail-border)] disabled:opacity-75"
        >
          {actionIcon}
          {action}
        </button>
        <button
          type="button"
          disabled={installing}
          onClick={failed ? updater.openReleases : later}
          className="min-h-7 rounded-md px-1.5 text-[11px] text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash)] disabled:opacity-60"
        >
          {failed ? uiText("前往下载") : uiText("稍后")}
        </button>
      </div>

      <ModalDialog
        open={notesOpen}
        onOpenChange={setNotesOpen}
        label={uiText("Waft {0} 的更新内容", notice.version)}
        backdropClassName="z-[225] bg-black/35"
        panelClassName="flex max-h-[80vh] w-full max-w-[520px] flex-col overflow-hidden rounded-2xl border border-[var(--waftmail-border)] bg-[var(--waftmail-modal-bg)] shadow-[var(--waftmail-modal-shadow)]"
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--waftmail-border-subtle)] pl-5 pr-3">
          <h2 className="min-w-0 truncate text-[13.5px] font-semibold text-[var(--waftmail-ink)]">
            {uiText("Waft {0} 的更新内容", notice.version)}
          </h2>
          {/* Named for screen readers only: the dialog puts the focus here when it opens, and
              a tooltip would pop up over the title every time. */}
          <PressButton size="icon" aria-label={uiText("关闭")} onClick={() => setNotesOpen(false)}>
            <X aria-hidden className="h-4 w-4" />
          </PressButton>
        </div>
        <ul data-update-notes className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-5 py-4 select-text">
          {points.map((point, index) => (
            <li
              key={index}
              className="relative pl-4 text-[13px] leading-[1.65] break-words text-[var(--waftmail-ink)] before:absolute before:left-0 before:top-[0.72em] before:h-1 before:w-1 before:rounded-full before:bg-[var(--waftmail-ink-3)]"
            >
              {point}
            </li>
          ))}
        </ul>
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--waftmail-border-subtle)] px-4 py-3">
          {!failed && (
            <PressButton size="md" disabled={installing} onClick={later}>
              {uiText("稍后")}
            </PressButton>
          )}
          <PressButton variant="primary" size="md" disabled={busy || checking} onClick={runAction}>
            {actionIcon}
            {action}
          </PressButton>
        </div>
      </ModalDialog>
    </section>
  );
}
