import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, ChevronLeft, ChevronRight, RotateCcw, Sparkles, Square, X } from "lucide-react";
import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { api } from "@/lib/tauri";
import { asAiFailure, needsSetup, worthRetrying, type AiFailure } from "@/lib/aiStream";
import { signatureHtml } from "@/lib/reply";
import { EASE_APPLE, SPRING_GENTLE } from "@/lib/motion";
import { cn } from "@/lib/cn";
import type { AiReplyRequest } from "@/types/mail";

export type Revision = "different" | "shorter" | "longer";

const WORKING: Record<Revision, string> = {
  different: "正在换一版…",
  shorter: "正在写短一些…",
  longer: "正在写长一些…",
};

/**
 * Writing an AI reply again from the compose window: another version, shorter or longer.
 * Each version is kept, edits included, so the user can step back to one they liked.
 */
export function useAiDraftRedo(editor: Editor | null, request: AiReplyRequest | null | undefined, signature: string) {
  const [versions, setVersions] = useState<string[]>([]);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState<Revision | null>(null);
  const [written, setWritten] = useState("");
  const [failure, setFailure] = useState<{ failure: AiFailure; revision: Revision } | null>(null);
  // The request on screen; pieces and results of any other are ignored.
  const running = useRef<{ stop?: () => void } | null>(null);

  useEffect(() => () => running.current?.stop?.(), []);

  // The words of the reply, without the signature placed under it.
  const bodyText = () => {
    const text = editor?.getText().trim() ?? "";
    const sig = signature.trim();
    return sig && text.endsWith(sig) ? text.slice(0, -sig.length).trim() : text;
  };

  // The versions so far, with the one on screen as it now reads.
  const kept = () => {
    const current = editor?.getHTML() ?? "";
    return versions.length ? versions.map((v, i) => (i === at ? current : v)) : [current];
  };

  const redo = async (revision: Revision) => {
    if (!editor || !request || running.current) return;
    const previous = bodyText();
    const list = kept();
    const job: { stop?: () => void } = {};
    running.current = job;
    setFailure(null);
    setWritten("");
    setBusy(revision);
    editor.setEditable(false, false);
    const run = api.aiGenerateReply({ ...request, previousVersion: previous, revision }, (piece) => {
      if (running.current === job) setWritten((text) => text + piece);
    });
    job.stop = run.stop;
    try {
      const res = await run.result;
      if (running.current !== job) return;
      editor.setEditable(true, false);
      editor.commands.setContent(res.htmlBody + signatureHtml(signature));
      const next = [...list, editor.getHTML()];
      setVersions(next);
      setAt(next.length - 1);
    } catch (e) {
      if (running.current !== job) return;
      const failed = asAiFailure(e);
      if (failed.kind !== "cancelled") setFailure({ failure: failed, revision });
    } finally {
      if (running.current === job) {
        running.current = null;
        if (!editor.isDestroyed) editor.setEditable(true, false);
        setBusy(null);
        setWritten("");
      }
    }
  };

  const stop = () => {
    running.current?.stop?.();
    running.current = null;
    if (editor && !editor.isDestroyed) editor.setEditable(true, false);
    setBusy(null);
    setWritten("");
  };

  const step = (by: -1 | 1) => {
    if (!editor || busy) return;
    const list = kept();
    const to = at + by;
    if (to < 0 || to >= list.length) return;
    setVersions(list);
    setAt(to);
    editor.commands.setContent(list[to]);
  };

  return {
    versions: versions.length,
    at,
    busy,
    written,
    failure,
    redo,
    stop,
    step,
    clearFailure: () => setFailure(null),
  };
}

export type AiDraftRedo = ReturnType<typeof useAiDraftRedo>;

function BarButton({
  children,
  label,
  onClick,
  className,
  disabled,
}: {
  children: React.ReactNode;
  label?: string;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11.5px] font-medium text-[var(--waftmail-ink-2)] transition-colors duration-150 hover:bg-[var(--waftmail-wash-strong)] hover:text-[var(--waftmail-ink)] press-scale cursor-default disabled:opacity-40 disabled:hover:bg-transparent",
        className
      )}
    >
      {children}
    </button>
  );
}

const SWAP = {
  initial: { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -4 },
  transition: { duration: 0.14, ease: EASE_APPLE },
};

/** The small floating bar on an AI-written reply. */
export function AiDraftBar({
  redo,
  onSetup,
  onDismiss,
}: {
  redo: AiDraftRedo;
  onSetup: () => void;
  onDismiss: () => void;
}) {
  useUiLanguage();
  const state = redo.busy ? "busy" : redo.failure ? "failed" : "idle";
  const failure = redo.failure?.failure;
  const setup = failure && needsSetup(failure);
  const retry = failure && !setup && worthRetrying(failure);

  return (
    <motion.div
      layout
      data-ai-draft-bar
      data-state={state}
      initial={{ opacity: 0, y: 10, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 8, scale: 0.97, transition: { duration: 0.15, ease: EASE_APPLE } }}
      transition={SPRING_GENTLE}
      style={{ borderRadius: 999 }}
      className="pointer-events-auto flex h-8 max-w-[calc(100%-24px)] items-center overflow-hidden border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] pl-2.5 pr-1 shadow-[var(--waftmail-shadow-md)]"
    >
      <AnimatePresence mode="popLayout" initial={false}>
        {state === "busy" ? (
          <motion.div key="busy" layout="position" {...SWAP} className="flex items-center gap-1.5 whitespace-nowrap">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--waftmail-accent)] waftmail-ai-breathe" />
            <span role="status" className="waftmail-ai-shimmer text-[11.5px] font-medium">
              {uiText(WORKING[redo.busy!])}
            </span>
            <BarButton onClick={redo.stop} className="ml-1">
              <Square className="h-2.5 w-2.5 fill-current" />
              {uiText("停止")}
            </BarButton>
          </motion.div>
        ) : state === "failed" && failure ? (
          <motion.div
            key="failed"
            layout="position"
            {...SWAP}
            role="alert"
            data-ai-failure={failure.kind}
            title={failure.detail || undefined}
            className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[var(--waftmail-red)]"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 max-w-[300px] truncate text-[11.5px]">{uiDiagnostic(failure.message)}</span>
            {setup && (
              <BarButton onClick={onSetup} className="text-[var(--waftmail-red)] hover:text-[var(--waftmail-red)]">
                {failure.kind === "key" ? uiText("更新密钥") : uiText("修改 AI 设置")}
              </BarButton>
            )}
            {retry && (
              <BarButton
                onClick={() => void redo.redo(redo.failure!.revision)}
                className="text-[var(--waftmail-red)] hover:text-[var(--waftmail-red)]"
              >
                {uiText("重试")}
              </BarButton>
            )}
            <BarButton label={uiText("关闭")} onClick={redo.clearFailure} className="w-6 justify-center px-0">
              <X className="h-3 w-3" />
            </BarButton>
          </motion.div>
        ) : (
          <motion.div key="idle" layout="position" {...SWAP} className="flex items-center gap-0.5 whitespace-nowrap">
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--waftmail-accent)]" />
            <span className="ml-1 mr-1.5 text-[11.5px] font-medium text-[var(--waftmail-ink-3)]">{uiText("AI 草稿")}</span>
            <span aria-hidden className="mr-1 h-3.5 w-px bg-[var(--waftmail-border)]" />
            <BarButton onClick={() => void redo.redo("different")}>
              <RotateCcw className="h-3 w-3" />
              {uiText("换一版")}
            </BarButton>
            <BarButton onClick={() => void redo.redo("shorter")}>{uiText("更短")}</BarButton>
            <BarButton onClick={() => void redo.redo("longer")}>{uiText("更长")}</BarButton>
            {redo.versions > 1 && (
              <motion.div
                initial={{ opacity: 0, x: -4 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.18, ease: EASE_APPLE }}
                className="ml-0.5 flex items-center"
              >
                <span aria-hidden className="mr-0.5 h-3.5 w-px bg-[var(--waftmail-border)]" />
                <BarButton
                  label={uiText("上一版")}
                  disabled={redo.at === 0}
                  onClick={() => redo.step(-1)}
                  className="w-6 justify-center px-0"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </BarButton>
                <span data-ai-draft-version className="min-w-[2.25rem] text-center text-[11px] tabular-nums text-[var(--waftmail-ink-3)]">
                  {redo.at + 1}/{redo.versions}
                </span>
                <BarButton
                  label={uiText("下一版")}
                  disabled={redo.at === redo.versions - 1}
                  onClick={() => redo.step(1)}
                  className="w-6 justify-center px-0"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </BarButton>
              </motion.div>
            )}
            <span aria-hidden className="mx-0.5 h-3.5 w-px bg-[var(--waftmail-border)]" />
            <BarButton label={uiText("收起")} onClick={onDismiss} className="w-6 justify-center px-0 text-[var(--waftmail-ink-3)]">
              <X className="h-3 w-3" />
            </BarButton>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

/** The new version as it is written, laid over the editor in the editor's own type. */
export function AiDraftWriting({ text }: { text: string }) {
  const end = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [text]);
  return (
    <motion.div
      data-ai-draft-writing
      aria-live="polite"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16, ease: EASE_APPLE }}
      className="absolute inset-x-0 top-0 min-h-full bg-[var(--waftmail-paper)] text-[14px] leading-[1.65] text-[var(--waftmail-ink)] whitespace-pre-wrap break-words"
    >
      {text ? (
        <>
          {/* Paragraphs sit as close as the editor sets them, so nothing moves when the draft lands. */}
          {text.replace(/\n{2,}/g, "\n")}
          <span ref={end} aria-hidden className="waftmail-ai-caret" />
        </>
      ) : (
        <div className="space-y-2.5 pt-1.5" aria-hidden>
          {[88, 72, 80, 46].map((width, i) => (
            <div
              key={i}
              className="waftmail-ai-skeleton h-3 rounded-full"
              style={{ width: `${width}%`, animationDelay: `${i * 90}ms` }}
            />
          ))}
        </div>
      )}
    </motion.div>
  );
}
