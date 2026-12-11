import * as Popover from "@radix-ui/react-popover";
import { Check, Copy, Languages, LoaderCircle, Send, Sparkles, Square, X } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { cn } from "@/lib/cn";
import { languageLabel, TRANSLATION_LANGUAGES } from "@/lib/emailTranslator";
import { MAIL_TEXT_ACTION, readMailTextSelection, type MailTextAction, type MailTextSelection } from "@/lib/mailTextSelection";
import { api } from "@/lib/tauri";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import { aiReady } from "@/lib/aiPresets";
import { asAiFailure, type AiFailure, type AiRun } from "@/lib/aiStream";
import { AiFailureNotice } from "@/components/AiFailureNotice";
import { AiQuickSetup } from "@/components/AiQuickSetup";

type View = {
  kind: "menu" | "translate" | "ai";
  selection: MailTextSelection;
};

const actionStyle = "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[var(--waftmail-ink)] hover:bg-[var(--waftmail-wash-strong)] focus-visible:outline-2 focus-visible:outline-[var(--waftmail-accent)] disabled:opacity-50";
const iconButtonStyle = cn(actionStyle, "size-7 min-h-0 justify-center p-0 text-[var(--waftmail-ink-2)]");

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    toast.error(uiDiagnostic(error));
    return false;
  }
}

export function MailTextActions({
  readerRef,
  translateSelectionRef,
  defaultTarget,
}: {
  readerRef: RefObject<HTMLElement | null>;
  translateSelectionRef: RefObject<() => boolean>;
  defaultTarget: string;
}) {
  useUiLanguage();
  const [view, setView] = useState<View | null>(null);
  const viewRef = useRef<View | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const show = (next: View | null) => {
    viewRef.current = next;
    setView(next);
  };

  useEffect(() => {
    const reader = readerRef.current;
    if (!reader) return;

    const focusedFrame = () => {
      const element = document.activeElement;
      return element instanceof HTMLIFrameElement && reader.contains(element) ? element : null;
    };
    const dismiss = () => {
      if (viewRef.current) show(null);
    };
    const read = (frame: HTMLIFrameElement, point?: { x: number; y: number }) => {
      if (!reader.contains(frame) || !frame.getClientRects().length) return null;
      const selection = readMailTextSelection(frame, point);
      const bounds = reader.getBoundingClientRect();
      return selection && selection.anchor.bottom > bounds.top && selection.anchor.top < bounds.bottom
        ? selection
        : null;
    };

    const onAction = (event: Event) => {
      if (!(event.target instanceof HTMLIFrameElement)) return;
      const { action, point } = (event as CustomEvent<{
        action: MailTextAction;
        point?: { x: number; y: number };
      }>).detail;
      const selection = read(event.target, point);
      if (!selection) {
        if (action === "menu") dismiss();
        return;
      }
      event.preventDefault();
      show({ kind: action, selection });
    };
    translateSelectionRef.current = () => {
      const frame = focusedFrame();
      const selection = frame && read(frame);
      if (!selection) return false;
      show({ kind: "translate", selection });
      return true;
    };

    const onScroll = (event: Event) => {
      const target = event.target;
      if (viewRef.current && target instanceof Element && target.contains(viewRef.current.selection.frame)) {
        dismiss();
      }
    };
    const onContextMenu = (event: MouseEvent) => {
      if (event.target instanceof Node && !contentRef.current?.contains(event.target)) dismiss();
    };
    reader.addEventListener(MAIL_TEXT_ACTION, onAction);
    reader.addEventListener("scroll", onScroll, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("resize", dismiss);
    return () => {
      reader.removeEventListener(MAIL_TEXT_ACTION, onAction);
      reader.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("resize", dismiss);
      translateSelectionRef.current = () => false;
    };
  }, [readerRef, translateSelectionRef]);

  useEffect(() => {
    if (view?.kind !== "menu") return;
    const { frame, text } = view.selection;
    // Script-disabled WebKit frames don't relay selection changes to the app.
    // Only watch an open menu so another drag or click can dismiss it.
    const timer = window.setInterval(() => {
      if (viewRef.current === view && (!frame.isConnected || frame.contentDocument?.getSelection()?.toString() !== text)) {
        show(null);
      }
    }, 120);
    return () => window.clearInterval(timer);
  }, [view]);

  if (!view) return null;
  const { kind, selection } = view;
  const panel = kind === "translate" || kind === "ai";
  const menu = kind === "menu";
  const label = kind === "translate" ? uiText("翻译所选文字") : kind === "ai" ? uiText("问 AI") : uiText("选中文字操作");
  const bounds = readerRef.current?.getBoundingClientRect();
  const closeAndFocus = () => {
    show(null);
    readerRef.current?.focus({ preventScroll: true });
  };
  const actions = [
    { icon: Copy, label: uiText("复制"), run: () => {
      void copyText(selection.text).then(ok => { if (ok) toast.success(uiText("已复制"), { duration: 1000 }); });
      closeAndFocus();
    } },
    { icon: Languages, label: uiText("翻译"), run: () => show({ kind: "translate", selection }) },
    { icon: Sparkles, label: uiText("问 AI"), run: () => show({ kind: "ai", selection }) },
  ];
  return (
    <Popover.Root open onOpenChange={(open) => { if (!open) show(null); }}>
      <Popover.Anchor asChild>
        <span
          aria-hidden
          className="pointer-events-none absolute w-px"
          style={{
            left: selection.anchor.x - (bounds?.left ?? 0),
            top: selection.anchor.top - (bounds?.top ?? 0),
            height: selection.anchor.bottom - selection.anchor.top,
          }}
        />
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          key={kind}
          ref={contentRef}
          aria-label={label}
          role={menu ? "menu" : "dialog"}
          data-mail-text-actions={kind}
          data-ignore-keyboard=""
          align="start"
          sideOffset={6}
          collisionBoundary={readerRef.current}
          collisionPadding={8}
          onOpenAutoFocus={(event) => {
            if (panel) {
              event.preventDefault();
              contentRef.current?.focus({ preventScroll: true });
            }
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            event.stopPropagation();
            closeAndFocus();
          }}
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest("[data-reader-translate]")) {
              event.preventDefault();
            }
          }}
          onKeyDown={(event) => {
            if (!menu || !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]")];
            const index = items.findIndex((item) => item === document.activeElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
              : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
            event.preventDefault();
            items[next]?.focus();
          }}
          className={cn(
            "z-[235] border border-[var(--waftmail-border)] bg-[var(--waftmail-surface-elevated)] text-[var(--waftmail-ink)] shadow-[var(--waftmail-menu-shadow)] outline-none",
            panel ? "flex w-[332px] flex-col overflow-hidden rounded-xl" : "flex min-w-32 flex-col gap-0.5 rounded-lg p-1"
          )}
          style={{ maxWidth: "var(--radix-popover-content-available-width)", maxHeight: "var(--radix-popover-content-available-height)" }}
        >
          {panel ? (
            <SelectionPanel
              kind={kind}
              selection={selection}
              defaultTarget={defaultTarget}
              onClose={closeAndFocus}
            />
          ) : actions.map(({ icon: Icon, label: actionLabel, run }) => (
            <button
              key={actionLabel}
              type="button"
              role="menuitem"
              className={cn(actionStyle, "focus-visible:bg-[var(--waftmail-wash-strong)] focus-visible:outline-none")}
              onClick={run}
            >
              <Icon className="size-3.5 shrink-0 text-[var(--waftmail-ink-2)]" aria-hidden />
              {actionLabel}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SelectionPanel({
  kind,
  selection,
  defaultTarget,
  onClose,
}: {
  kind: "translate" | "ai";
  selection: MailTextSelection;
  defaultTarget: string;
  onClose: () => void;
}) {
  const { aiConfig } = useWaftmailSelect("aiConfig");
  const [target, setTarget] = useState(defaultTarget);
  const [retry, setRetry] = useState(0);
  const [question, setQuestion] = useState("");
  const [includeContext, setIncludeContext] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(kind === "translate");
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);
  const aiRequest = useRef<{ question: string; contextMessageId?: string } | undefined>(undefined);
  const generation = useRef(0);
  const translating = kind === "translate";
  const [aiFailure, setAiFailure] = useState<AiFailure | null>(null);
  // Setup shown because the last question needs it (a refused key, a missing model).
  const [fixing, setFixing] = useState(false);
  const running = useRef<AiRun<string> | null>(null);
  const aiUsable = aiReady(aiConfig);

  useEffect(() => () => {
    generation.current++;
    running.current?.stop();
    window.clearTimeout(copiedTimer.current);
  }, []);

  useEffect(() => {
    if (!translating) return;
    let current = true;
    // If the card was closed or the target changed before the request starts,
    // send only the still-current request, including under React Strict Mode.
    void Promise.resolve().then(async () => {
      if (!current) return;
      try {
        const response = await api.translateSegments({
          messageId: selection.messageId,
          targetLang: target,
          segments: [selection.text],
        });
        if (!current) return;
        const translation = response.translations[0]?.trim();
        if (translation) setResult(translation);
        else setError(uiText("翻译失败，请重试"));
      } catch (cause) {
        if (current) setError(uiDiagnostic(cause));
      } finally {
        if (current) setBusy(false);
      }
    });
    return () => { current = false; };
  }, [translating, selection, target, retry]);

  const resetResult = () => {
    generation.current++;
    setResult("");
    setError("");
    setAiFailure(null);
    setBusy(true);
    window.clearTimeout(copiedTimer.current);
    setCopied(false);
  };
  const ask = async (request: { question: string; contextMessageId?: string }) => {
    if (!request.question || busy) return;
    aiRequest.current = request;
    resetResult();
    const attempt = generation.current;
    const run = api.aiAskMailSelection(selection.text, request.question, request.contextMessageId, (piece) => {
      if (attempt === generation.current) setResult((answer) => answer + piece);
    });
    running.current = run;
    try {
      const response = await run.result;
      if (attempt === generation.current) setResult(response);
    } catch (cause) {
      const failed = asAiFailure(cause);
      if (attempt === generation.current && failed.kind !== "cancelled") setAiFailure(failed);
    } finally {
      if (attempt === generation.current) {
        running.current = null;
        setBusy(false);
      }
    }
  };
  // What was written so far stays; the request ends.
  const stop = () => {
    generation.current++;
    running.current?.stop();
    running.current = null;
    setBusy(false);
  };
  const submit = (prompt: string) => ask({
    question: prompt.trim(),
    contextMessageId: includeContext ? selection.messageId : undefined,
  });
  const copyResult = async () => {
    const attempt = generation.current;
    if (!await copyText(result) || attempt !== generation.current) return;
    setCopied(true);
    window.clearTimeout(copiedTimer.current);
    copiedTimer.current = window.setTimeout(() => setCopied(false), 1100);
  };
  const Icon = translating ? Languages : Sparkles;
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--waftmail-border)] px-2.5 py-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-[var(--waftmail-accent-soft)] text-[var(--waftmail-accent-text)]">
          <Icon className="size-3.5" aria-hidden />
        </span>
        <h3 className="me-auto min-w-0 text-[13px] font-semibold">{translating ? uiText("翻译") : uiText("问 AI")}</h3>
        {translating && (
          <select
            aria-label={uiText("译文语言")}
            value={target}
            className="min-w-0 max-w-32 rounded-md border border-[var(--waftmail-border)] bg-[var(--waftmail-wash)] px-1.5 py-1 text-xs text-[var(--waftmail-ink)]"
            onChange={(event) => { resetResult(); setTarget(event.target.value); }}
          >
            {!TRANSLATION_LANGUAGES.some(({ code }) => code === target) && (
              <option value={target}>{languageLabel(target)}</option>
            )}
            {TRANSLATION_LANGUAGES.map(({ code }) => <option key={code} value={code}>{languageLabel(code)}</option>)}
          </select>
        )}
        {result && (
          <button type="button" aria-label={uiText(copied ? "已复制" : "复制结果")} title={uiText(copied ? "已复制" : "复制结果")}
            className={iconButtonStyle} onClick={() => void copyResult()}>
            {copied
              ? <Check className="size-3.5 text-[var(--waftmail-green)]" aria-hidden />
              : <Copy className="size-3.5" aria-hidden />}
          </button>
        )}
        <button type="button" aria-label={uiText("关闭")} className={iconButtonStyle} onClick={onClose}>
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 space-y-2.5 overflow-auto overscroll-contain px-3.5 py-3 waftmail-scroll">
        {!translating && (aiUsable && !fixing ? (
          <>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" disabled={busy} className={cn(actionStyle, "min-h-7 bg-[var(--waftmail-wash)]")}
                onClick={() => void submit(uiText("解释这段"))}>{uiText("解释这段")}</button>
              <button type="button" disabled={busy} className={cn(actionStyle, "min-h-7 bg-[var(--waftmail-wash)]")}
                onClick={() => void submit(uiText("提炼要点"))}>{uiText("提炼要点")}</button>
            </div>
            <form className="flex gap-1.5" onSubmit={(event) => { event.preventDefault(); void submit(question); }}>
              <input
                aria-label={uiText("输入问题")}
                placeholder={uiText("输入问题")}
                value={question}
                maxLength={2000}
                onChange={(event) => setQuestion(event.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-[var(--waftmail-border)] bg-[var(--waftmail-surface)] px-2 text-xs focus-visible:outline-2 focus-visible:outline-[var(--waftmail-accent)]"
              />
              <button type="submit" aria-label={uiText("问 AI")} disabled={busy || !question.trim()}
                className={cn(actionStyle, "bg-[var(--waftmail-accent-soft)] text-[var(--waftmail-accent-text)]")}>
                <Send className="size-3.5" aria-hidden />
              </button>
            </form>
            <label className="flex items-center gap-2 text-xs text-[var(--waftmail-ink-2)]">
              <input type="checkbox" checked={includeContext} disabled={busy}
                onChange={(event) => setIncludeContext(event.target.checked)} />
              {uiText("附上邮件正文")}
            </label>
          </>
        ) : (
          <AiQuickSetup
            intro={fixing && aiFailure ? uiDiagnostic(aiFailure.message) : undefined}
            onReady={() => {
              setFixing(false);
              if (aiFailure && aiRequest.current) void ask(aiRequest.current);
            }}
          />
        ))}
        {busy && (
          <div role="status" className="flex items-center gap-1.5 text-xs text-[var(--waftmail-ink-2)]">
            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
            <span className="me-auto">{translating ? uiText("正在翻译…") : uiText("生成中…")}</span>
            {!translating && (
              <button type="button" className={cn(actionStyle, "min-h-6 bg-[var(--waftmail-wash)]")} onClick={stop}>
                <Square className="size-3 fill-current" aria-hidden />
                {uiText("停止")}
              </button>
            )}
          </div>
        )}
        {aiFailure && !busy && !fixing && (
          <AiFailureNotice
            failure={aiFailure}
            onRetry={() => aiRequest.current && void ask(aiRequest.current)}
            onSetup={() => setFixing(true)}
          />
        )}
        {error && (
          <div role="alert" className="space-y-1 text-xs text-[var(--waftmail-ink-2)]">
            <p className="break-words">{error}</p>
            {(translating || aiRequest.current) && (
              <button type="button" className={cn(actionStyle, "bg-[var(--waftmail-wash)]")}
                onClick={() => {
                  if (translating) { resetResult(); setRetry((value) => value + 1); }
                  else if (aiRequest.current) void ask(aiRequest.current);
                }}>{uiText("重试")}</button>
            )}
          </div>
        )}
        {result && (
          <p role="status" dir="auto" data-mail-text-result className={cn(
            "waftmail-selectable whitespace-pre-wrap break-words text-sm leading-relaxed",
            !translating && "border-t border-[var(--waftmail-border)] pt-2.5"
          )}>{result}</p>
        )}
      </div>
    </>
  );
}
