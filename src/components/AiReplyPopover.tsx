import { uiDiagnostic, uiText, useUiLanguage } from "@/i18n";
import { readMessageBody } from "@/lib/messageBody";
import { replyFields } from "@/lib/reply";
import type { MessageDetail } from "@/types/mail";
import { useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Sparkles, Send, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/tauri";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import { PressButton } from "@/components/motion/PressButton";
import { KeyCap } from "@/components/KeyCap";
import { cn } from "@/lib/cn";
import { aiReplyOf, startingTone } from "@/lib/aiReplyPresets";
import type { AiReplyPreset } from "@/types/mail";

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
  useUiLanguage();
  const { aiConfig, openCompose, setSettingsOpen, settings, updateSettings } = useWaftmailSelect(
    "aiConfig",
    "openCompose",
    "setSettingsOpen",
    "settings",
    "updateSettings"
  );
  const reply = replyFields(message, "reply", ownEmail, { includeQuote: false });
  const prefs = aiReplyOf(settings);
  const [open, setOpen] = useState(false);
  // Null follows the default tone, which may have changed since this button was first drawn.
  const [toneId, setToneId] = useState<string | null>(null);
  const tone = prefs.tones.find((t) => t.id === toneId) ?? startingTone(prefs);
  // However it is opened (click or the I key), start from the current default tone.
  useEffect(() => {
    if (open) setToneId(null);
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

  // The I key opens this for the message on screen (see useHotkeys).
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("waftmail:ai-reply", show);
    return () => window.removeEventListener("waftmail:ai-reply", show);
  }, []);

  const runGenerate = async (choice: AiReplyPreset | null, instruction = customPrompt) => {
    if (!aiConfig?.enabled) {
      setOpen(false);
      toast.info(uiText("请先在「设置 → AI 助手」配置模型与 API Key"));
      setSettingsOpen(true, "ai");
      return;
    }
    setGenerating(true);
    try {
      const [res, fullMessage] = await Promise.all([
        api.aiGenerateReply({
          threadId: message.threadId,
          intent: choice?.id ?? "custom",
          tone: tone?.id ?? "",
          customInstruction: instruction,
          intentPrompt: choice?.prompt ?? "",
          tonePrompt: tone?.prompt ?? "",
          guidance: prefs.guidance,
        }),
        readMessageBody(message).catch(() => message),
      ]);
      const fullReply = replyFields(fullMessage, "reply", ownEmail);
      setOpen(false);
      setCustomPrompt("");
      openCompose({
        ...fullReply,
        subject: res.subject,
        htmlBody: res.htmlBody,
      });
      toast.success(uiText("AI 已生成回复草稿，可继续微调或润色"));
    } catch (e) {
      toast.error(uiDiagnostic(e));
    } finally {
      setGenerating(false);
    }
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
              <div className="text-[11px] text-[var(--waftmail-ink-3)] truncate">
                {uiText("回复给 {0}", reply.to.join("、"))}
              </div>
            )}
          </div>

          {!aiConfig?.enabled ? (
            <div className="rounded-xl bg-[var(--waftmail-wash)] p-3 text-[12px] text-[var(--waftmail-ink-2)] space-y-2.5">
              <p className="leading-relaxed">
                {uiText("配置 DeepSeek、OpenAI 或本地 Ollama 后，即可结合上下文一键起草高质量回复。")}
              </p>
              <PressButton
                variant="primary"
                size="sm"
                onClick={() => {
                  setOpen(false);
                  setSettingsOpen(true, "ai");
                }}
                className="w-full rounded-lg"
              >
                {uiText("前往配置 AI 助手")}
              </PressButton>
            </div>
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

              {generating ? (
                <div className="text-[11px] text-center text-[var(--waftmail-accent-text)] animate-pulse">
                  {uiText("AI 正在结合往来邮件上下文撰写草稿…")}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setSettingsOpen(true, "ai");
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
