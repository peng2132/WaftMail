import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { readMessageBody } from "@/lib/messageBody";
import { replyFields } from "@/lib/reply";
import type { MessageDetail } from "@/types/mail";
import { useEffect, useRef, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ReplyAll, Sparkles, Send, Settings2, Square } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { EASE_APPLE } from "@/lib/motion";
import { toast } from "sonner";
import { api } from "@/lib/tauri";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import { PressButton } from "@/components/motion/PressButton";
import { KeyCap } from "@/components/KeyCap";
import { cn } from "@/lib/cn";
import { aiReplyOf, startingTone } from "@/lib/aiReplyPresets";
import type { AiReplyPreset, AiReplyRequest, Participant } from "@/types/mail";
import { aiReady } from "@/lib/aiPresets";
import { asAiFailure, type AiFailure } from "@/lib/aiStream";
import { AiFailureNotice } from "@/components/AiFailureNotice";
import { AiQuickSetup } from "@/components/AiQuickSetup";

interface ReplyAsk {
  choice: AiReplyPreset | null;
  instruction: string;
}

/** "Name <address>" for each address, using the names the message gives. */
function audienceOf(message: MessageDetail, addresses: string[]): string[] {
  const people: Participant[] = [message.from, ...(message.replyTo ?? []), ...message.to, ...message.cc];
  return addresses.map((address) => {
    const key = address.trim().toLowerCase();
    const name = people.find((p) => p.email.trim().toLowerCase() === key)?.name.trim();
    return name && name.toLowerCase() !== key ? `${name} <${address}>` : address;
  });
}

/** Addresses are listed, not joined with "and": the Chinese and Japanese comma, a comma elsewhere. */
const addressSeparator = (language: string) => (/^(zh|ja)/.test(language) ? "、" : ", ");

/** Up to three addresses, then a count. */
function addressLine(addresses: string[], language: string): string {
  const list = (items: string[]) => items.join(addressSeparator(language));
  if (addresses.length <= 3) return list(addresses);
  return uiText("{0} 等 {1} 人", list(addresses.slice(0, 2)), String(addresses.length));
}

export function AiReplyPopover({
  message,
  ownEmail,
  side = "top",
  compact = false,
}: {
  message: MessageDetail;
  ownEmail?: string;
  side?: "top" | "bottom";
  compact?: boolean;
}) {
  const language = useUiLanguage();
  const { aiConfig, openCompose, setSettingsOpen, settings, updateSettings } = useWaftmailSelect(
    "aiConfig",
    "openCompose",
    "setSettingsOpen",
    "settings",
    "updateSettings"
  );
  const reply = replyFields(message, "reply", ownEmail, { includeQuote: false });
  const everyone = replyFields(message, "replyAll", ownEmail, { includeQuote: false });
  const everyoneList = [...everyone.to, ...everyone.cc];
  // Offered only when the message went to more people than the one being answered.
  const canReplyAll = everyoneList.length > reply.to.length;
  const [toAll, setToAll] = useState(false);
  const replyMode = toAll && canReplyAll ? "replyAll" : "reply";
  const recipients = replyMode === "replyAll" ? everyoneList : reply.to;
  const prefs = aiReplyOf(settings);
  const [open, setOpen] = useState(false);
  // Null follows the default tone, which may have changed since this button was first drawn.
  const [toneId, setToneId] = useState<string | null>(null);
  const tone = prefs.tones.find((t) => t.id === toneId) ?? startingTone(prefs);
  // However it is opened (click or the I key), start from the current default tone.
  // Each time it opens it answers the sender only, until "everyone" is chosen again.
  useEffect(() => {
    if (open) {
      setToneId(null);
      setToAll(false);
    }
  }, [open]);
  // The tone picked last time is the one offered next time.
  const pickTone = (id: string) => {
    setToneId(id);
    if (id !== prefs.defaultTone) {
      void updateSettings((saved) => ({ aiReply: { ...aiReplyOf(saved), defaultTone: id } }));
    }
  };
  const [customPrompt, setCustomPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  // The reply as the model writes it, before it opens in a compose window.
  const [written, setWritten] = useState("");
  const [failure, setFailure] = useState<AiFailure | null>(null);
  // Setup shown because the last request needs it (a refused key, a missing model).
  const [fixing, setFixing] = useState(false);
  const lastAsk = useRef<ReplyAsk | null>(null);
  // The request on screen; pieces and results of any other are ignored.
  const running = useRef<{ stop?: () => void } | null>(null);
  const writtenBox = useRef<HTMLDivElement>(null);
  const ready = aiReady(aiConfig);

  // The I key opens this for the message on screen (see useHotkeys).
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("waftmail:ai-reply", show);
    return () => window.removeEventListener("waftmail:ai-reply", show);
  }, []);

  // The newest words stay in view while the reply is written.
  useEffect(() => {
    const box = writtenBox.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [written]);

  const runGenerate = async (choice: AiReplyPreset | null, instruction = customPrompt) => {
    lastAsk.current = { choice, instruction };
    setFailure(null);
    setWritten("");
    setGenerating(true);
    const job: { stop?: () => void } = {};
    running.current = job;
    const mode = replyMode;
    const request: AiReplyRequest = {
      threadId: message.threadId,
      intent: choice?.id ?? "custom",
      tone: tone?.id ?? "",
      customInstruction: instruction,
      intentPrompt: choice?.prompt ?? "",
      tonePrompt: tone?.prompt ?? "",
      guidance: prefs.guidance,
      audience: mode === "replyAll" ? audienceOf(message, everyoneList) : [],
    };
    const run = api.aiGenerateReply(
      request,
      (piece) => {
        if (running.current === job) setWritten((text) => text + piece);
      }
    );
    job.stop = run.stop;
    try {
      const [res, fullMessage] = await Promise.all([
        run.result,
        readMessageBody(message).catch(() => message),
      ]);
      if (running.current !== job) return;
      const fullReply = replyFields(fullMessage, mode, ownEmail);
      openCompose({
        ...fullReply,
        subject: res.subject,
        htmlBody: res.htmlBody,
        aiReply: request,
      });
      setOpen(false);
      setCustomPrompt("");
      toast.success(uiText("AI 已生成回复草稿，可继续微调或润色"));
    } catch (e) {
      if (running.current !== job) return;
      const failed = asAiFailure(e);
      if (failed.kind !== "cancelled") setFailure(failed);
    } finally {
      if (running.current === job) {
        running.current = null;
        setGenerating(false);
        setWritten("");
      }
    }
  };

  const stop = () => {
    running.current?.stop?.();
    running.current = null;
    setGenerating(false);
    setWritten("");
  };

  const retry = () => {
    const ask = lastAsk.current;
    if (ask) void runGenerate(ask.choice, ask.instruction);
  };

  // Once AI works, whatever was asked before setup is asked again.
  const setUp = () => {
    setFixing(false);
    if (failure) retry();
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {compact ? (
          <PressButton
            size="icon"
            tooltip={uiText("AI 智能回复")}
            shortcut="I"
            className="waftmail-liquid-seg w-[34px] text-[var(--waftmail-accent-text)] hover:bg-[var(--waftmail-accent-soft)]"
          >
            <Sparkles className="w-[15px] h-[15px]" />
          </PressButton>
        ) : (
          <PressButton
            size="md"
            tooltip={uiText("AI 回复")}
            className="rounded-full pr-2"
          >
            <Sparkles className="w-4 h-4 text-[var(--waftmail-accent)]" />
            <span className="@max-3xl:hidden">{uiText("AI 回复")}</span>
            <KeyCap>I</KeyCap>
          </PressButton>
        )}
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          side={side}
          align="center"
          sideOffset={side === "bottom" ? 8 : 10}
          data-ignore-keyboard
          className="waftmail-popover-content z-[220] w-80 rounded-2xl border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] p-3 shadow-[var(--waftmail-modal-shadow)] space-y-3"
        >
          <div className="space-y-0.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--waftmail-ink)]">
                <Sparkles className="w-3.5 h-3.5 text-[var(--waftmail-accent)]" />
                <span>{uiText("AI 智能起草回复")}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setSettingsOpen(true, "ai");
                }}
                className="inline-flex items-center gap-1 text-[11px] text-[var(--waftmail-ink-3)] hover:text-[var(--waftmail-ink)] cursor-default"
              >
                <Settings2 className="w-3 h-3" />
                <span>{aiConfig?.enabled ? aiConfig.model : uiText("未配置")}</span>
              </button>
            </div>
            {reply.to.length > 0 && (
              <div className="flex items-center gap-2">
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={replyMode}
                    data-ai-reply-to
                    initial={{ opacity: 0, y: 3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    transition={{ duration: 0.12, ease: EASE_APPLE }}
                    title={recipients.join(addressSeparator(language))}
                    className="min-w-0 flex-1 truncate text-[11px] text-[var(--waftmail-ink-3)]"
                  >
                    {uiText("回复给 {0}", addressLine(recipients, language))}
                  </motion.div>
                </AnimatePresence>
                {canReplyAll && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={toAll}
                    disabled={generating}
                    onClick={() => setToAll((all) => !all)}
                    title={uiText("回复全部 {0} 人", String(everyoneList.length))}
                    className={cn(
                      "shrink-0 inline-flex items-center gap-1 text-[11px] font-medium transition-colors duration-150 cursor-default disabled:opacity-50",
                      toAll
                        ? "text-[var(--waftmail-accent-text)]"
                        : "text-[var(--waftmail-ink-3)] hover:text-[var(--waftmail-ink)]"
                    )}
                  >
                    <ReplyAll className="w-3 h-3" />
                    <span>{uiText("回复全部")}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {!ready || fixing ? (
            <AiQuickSetup
              onReady={setUp}
              intro={
                fixing && failure
                  ? uiDiagnostic(failure.message)
                  : uiText("选一个 AI 服务，粘贴它的密钥，就能结合往来邮件一键起草回复。")
              }
            />
          ) : (
            <>
              {prefs.tones.length > 0 && (
                <div className="flex items-center gap-1">
                  {prefs.tones.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      title={t.prompt}
                      onClick={() => pickTone(t.id)}
                      className={cn(
                        "flex-1 min-w-0 truncate rounded-lg px-1 py-1 text-[11px] font-medium transition-colors cursor-default",
                        tone?.id === t.id
                          ? "bg-[var(--waftmail-wash-strong)] text-[var(--waftmail-ink)]"
                          : "text-[var(--waftmail-ink-3)] hover:bg-[var(--waftmail-wash)]"
                      )}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>
              )}

              {prefs.quickReplies.length > 0 && (
                <div className="grid grid-cols-2 gap-1.5">
                  {prefs.quickReplies.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      title={item.prompt}
                      disabled={generating}
                      onClick={() => void runGenerate(item)}
                      className="truncate rounded-xl border border-[var(--waftmail-border-subtle)] bg-[var(--waftmail-wash)] hover:bg-[var(--waftmail-wash-strong)] px-2.5 py-2 text-left text-[12px] font-medium text-[var(--waftmail-ink)] transition-colors press-scale cursor-default disabled:opacity-50"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (customPrompt.trim()) {
                    void runGenerate(null, customPrompt.trim());
                  }
                }}
                className="flex items-center gap-1.5 rounded-xl border border-[var(--waftmail-border)] bg-[var(--waftmail-paper)] px-2.5 py-1.5"
              >
                <input
                  value={customPrompt}
                  onChange={(e) => setCustomPrompt(e.target.value)}
                  disabled={generating}
                  placeholder={uiText("输入你的回复要点…")}
                  className="flex-1 bg-transparent text-[12px] text-[var(--waftmail-ink)] outline-none placeholder:text-[var(--waftmail-ink-3)]"
                />
                <button
                  type="submit"
                  disabled={generating || !customPrompt.trim()}
                  className="w-6 h-6 rounded-lg bg-[var(--waftmail-accent)] text-white flex items-center justify-center disabled:opacity-40 press-scale"
                >
                  <Send className="w-3 h-3" />
                </button>
              </form>

              {failure && !generating && (
                <AiFailureNotice failure={failure} onRetry={retry} onSetup={() => setFixing(true)} />
              )}

              {generating ? (
                <div className="space-y-2">
                  <div
                    ref={writtenBox}
                    data-ai-writing
                    aria-live="polite"
                    className="max-h-40 overflow-y-auto rounded-xl bg-[var(--waftmail-wash)] px-2.5 py-2 text-[12px] leading-relaxed text-[var(--waftmail-ink)] whitespace-pre-wrap break-words"
                  >
                    {written || (
                      <span className="text-[11px] text-[var(--waftmail-accent-text)] animate-pulse">
                        {uiText("AI 正在结合往来邮件上下文撰写草稿…")}
                      </span>
                    )}
                  </div>
                  <div className="flex justify-end">
                    <PressButton size="sm" variant="subtle" onClick={stop} className="rounded-lg">
                      <Square className="w-3 h-3 fill-current" />
                      {uiText("停止")}
                    </PressButton>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setSettingsOpen(true, "aiReply");
                  }}
                  className="block w-full text-center text-[11px] text-[var(--waftmail-ink-3)] hover:text-[var(--waftmail-ink)] cursor-default"
                >
                  {uiText("编辑快捷回复与语气")}
                </button>
              )}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
