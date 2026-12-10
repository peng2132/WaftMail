import { ArrowDownToLine, ChevronRight, LoaderCircle, RotateCw, X } from "lucide-react";
import { useState } from "react";
import { ModalDialog } from "@/components/ModalDialog";
import { PressButton } from "@/components/motion/PressButton";
import type { DesktopUpdater } from "@/hooks/useDesktopUpdater";
import { uiText, useUiLanguage } from "@/i18n";
import { updateHistory, updateNotePoints, type UpdateNoteKind } from "@/lib/updateNotes";

function kindLabel(kind: UpdateNoteKind) {
  return kind === "new" ? uiText("新功能") : kind === "improved" ? uiText("改进") : uiText("修复");
}

const POINT =
  "relative pl-4 text-[13px] leading-[1.65] break-words text-[var(--waftmail-ink)] before:absolute before:left-0 before:top-[0.72em] before:h-1 before:w-1 before:rounded-full before:bg-[var(--waftmail-ink-3)]";

export function DesktopUpdateCard({
  updater,
  collapsed,
}: {
  updater: DesktopUpdater;
  collapsed: boolean;
}) {
  const [deferredVersion, setDeferredVersion] = useState<string | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const language = useUiLanguage();
  const { notice, checking, installing } = updater;
  if (!notice) return null;

  const title = uiText("发现新版 Waft {0}", notice.version);
  const downloading = notice.phase === "downloading";
  const failed = notice.phase === "downloadFailed";
  const ready = notice.phase === "ready";
  const busy = installing || downloading;
  const action = installing ? uiText("正在重启更新…")
    : downloading ? uiText("正在下载更新…")
    : failed ? uiText("重新下载")
    : uiText("重启更新");
  const runAction = () => void (failed ? updater.checkForUpdate(true) : updater.restartToUpdate());
  const actionIcon = busy
    ? <LoaderCircle aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none" />
    : <RotateCw aria-hidden className="h-3.5 w-3.5 shrink-0" />;
  const history = updateHistory(notice.history, notice.from, notice.version, language);
  const points = history ? [] : updateNotePoints(notice.notes);
  const dialogTitle = uiText("更新到 Waft {0}", notice.version);
  const later = () => {
    setNotesOpen(false);
    setDeferredVersion(notice.version);
  };

  // The notes come first: a downloaded update is installed from the dialog that lists
  // what it changes, not straight from the sidebar.
  const notes = (
    <ModalDialog
      open={notesOpen}
      onOpenChange={setNotesOpen}
      label={dialogTitle}
      backdropClassName="z-[225] bg-black/35"
      panelClassName="flex max-h-[80vh] w-full max-w-[560px] flex-col overflow-hidden rounded-2xl border border-[var(--waftmail-border)] bg-[var(--waftmail-modal-bg)] shadow-[var(--waftmail-modal-shadow)]"
    >
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--waftmail-border-subtle)] py-2 pl-5 pr-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
          <h2 className="text-[13.5px] font-semibold text-[var(--waftmail-ink)]">{dialogTitle}</h2>
          {history && (
            <p data-update-since className="text-[12px] text-[var(--waftmail-ink-2)]">
              {uiText("自 {0} 以来的更新内容", notice.from)}
            </p>
          )}
        </div>
        {/* Named for screen readers only: the dialog puts the focus here when it opens, and
            a tooltip would pop up over the title every time. */}
        <PressButton size="icon" aria-label={uiText("关闭")} onClick={() => setNotesOpen(false)}>
          <X aria-hidden className="h-4 w-4" />
        </PressButton>
      </div>
      <div data-update-notes className="min-h-0 flex-1 overflow-y-auto px-5 py-4 select-text">
        {history ? (
          <>
            {history.versions.length > 1 && (
              <p data-update-versions className="mb-3 text-[12px] text-[var(--waftmail-ink-2)]">
                {uiText(
                  "{0} 个版本 · {1} – {2}",
                  history.versions.length,
                  history.versions[history.versions.length - 1],
                  history.versions[0],
                )}
              </p>
            )}
            {history.groups.map((group) => (
              <section key={group.kind} data-update-kind={group.kind} className="mb-4 last:mb-0">
                <h3 className="mb-1.5 flex items-baseline gap-1.5 text-[13px] font-semibold text-[var(--waftmail-ink)]">
                  {kindLabel(group.kind)}
                  <span className="text-[12px] font-normal text-[var(--waftmail-ink-3)]">{group.notes.length}</span>
                </h3>
                <ul className="space-y-2">
                  {group.notes.map((note, index) => (
                    <li key={index} className={POINT}>
                      {note.text}
                      {history.versions.length > 1 && (
                        <span className="ml-2 whitespace-nowrap text-[11.5px] tabular-nums text-[var(--waftmail-ink-3)]">
                          {note.version}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </>
        ) : points.length ? (
          <ul className="space-y-2.5">
            {points.map((point, index) => <li key={index} className={POINT}>{point}</li>)}
          </ul>
        ) : (
          <button
            type="button"
            onClick={updater.openReleases}
            className="inline-flex min-h-6 items-center gap-0.5 rounded-md text-[13px] text-[var(--waftmail-accent)] hover:underline"
          >
            {uiText("更新内容见发布页")}
            <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0" />
          </button>
        )}
      </div>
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
  );

  if (collapsed || deferredVersion === notice.version) {
    return (
      <>
        <button
          type="button"
          aria-label={title}
          title={title}
          className="mx-auto mb-2 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--waftmail-wash)] text-[var(--waftmail-accent)] hover:bg-[var(--waftmail-border)]"
          onClick={() => setNotesOpen(true)}
        >
          <ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />
        </button>
        {notes}
      </>
    );
  }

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
        onClick={() => setNotesOpen(true)}
        className="-ml-1.5 mt-0.5 inline-flex min-h-6 items-center gap-0.5 rounded-md px-1.5 text-[11.5px] text-[var(--waftmail-ink-2)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink)]"
      >
        {uiText("更新内容")}
        <ChevronRight aria-hidden className="h-3 w-3 shrink-0" />
      </button>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          disabled={busy || checking}
          onClick={ready ? () => setNotesOpen(true) : runAction}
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
      {notes}
    </section>
  );
}
