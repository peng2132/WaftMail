import { uiText, useUiLanguage } from "@/i18n";
import { Fragment, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import {
  GUIDANCE_LIMIT,
  PRESET_LABEL_LIMIT,
  PRESET_PROMPT_LIMIT,
  aiReplyOf,
  newPresetId,
} from "@/lib/aiReplyPresets";
import { EASE_APPLE } from "@/lib/motion";
import { cn } from "@/lib/cn";
import type { AiReplyPreset, AiReplySettings as Prefs } from "@/types/mail";

const Divider = () => <div className="mx-4 h-[0.5px] bg-[var(--waftmail-border)]" />;

const FIELD =
  "w-full rounded-[8px] border border-[var(--waftmail-border)] bg-[var(--waftmail-settings-bg)] px-2.5 text-[12.5px] text-[var(--waftmail-ink)] outline-none focus:border-[var(--waftmail-accent)]";

/**
 * Settings → AI: the quick replies and tones offered when drafting a reply with AI, and the
 * preferences every reply follows. Edits save as you type; deleting can be undone.
 */
export function AiReplySettings({ cardClassName }: { cardClassName: string }) {
  useUiLanguage();
  const { settings, updateSettings } = useWaftmailSelect("settings", "updateSettings");
  const [prefs, setPrefs] = useState<Prefs>(() => aiReplyOf(settings));
  const [editing, setEditing] = useState<string | null>(null);
  const pending = useRef<Prefs | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const flush = () => {
    window.clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (next) void updateSettings({ aiReply: next });
  };
  const change = (next: Prefs, now = false) => {
    setPrefs(next);
    pending.current = next;
    window.clearTimeout(timer.current);
    if (now) flush();
    else timer.current = window.setTimeout(flush, 400);
  };

  // Follow changes made elsewhere (the reply popover remembers the last tone) unless a save
  // from here is still on its way.
  useEffect(() => {
    if (!pending.current) setPrefs(aiReplyOf(settings));
  }, [settings.aiReply, settings.language]);
  useEffect(() => flush, []);

  const remove = (list: "quickReplies" | "tones", item: AiReplyPreset) => {
    const before = prefs;
    change({ ...prefs, [list]: prefs[list].filter((p) => p.id !== item.id) }, true);
    toast(uiText("已删除「{0}」", item.label || uiText("未命名")), {
      action: { label: uiText("撤销"), onClick: () => change(before, true) },
    });
  };
  const add = (list: "quickReplies" | "tones") => {
    const item: AiReplyPreset = {
      id: newPresetId(),
      label: list === "tones" ? uiText("新的语气") : uiText("新的快捷回复"),
      prompt: "",
    };
    change({ ...prefs, [list]: [...prefs[list], item] }, true);
    setEditing(item.id);
  };
  const edit = (list: "quickReplies" | "tones", id: string, patch: Partial<AiReplyPreset>) =>
    change({ ...prefs, [list]: prefs[list].map((p) => (p.id === id ? { ...p, ...patch } : p)) });

  const restoreDefaults = () => {
    const before = settings.aiReply ?? null;
    window.clearTimeout(timer.current);
    pending.current = null;
    setEditing(null);
    void updateSettings({ aiReply: null });
    toast(uiText("已恢复默认的快捷回复与语气"), {
      action: { label: uiText("撤销"), onClick: () => void updateSettings({ aiReply: before }) },
    });
  };

  const renderList = (list: "quickReplies" | "tones") => (
    <>
      {prefs[list].map((item) => {
        const open = editing === item.id;
        const isDefaultTone = list === "tones" && prefs.defaultTone === item.id;
        return (
          <Fragment key={item.id}>
            <Divider />
            <div className="px-4 py-2.5">
              <div className="flex items-center gap-2.5">
                {list === "tones" && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={isDefaultTone}
                    title={uiText("设为默认语气")}
                    onClick={() => change({ ...prefs, defaultTone: item.id }, true)}
                    className={cn(
                      "w-4 h-4 shrink-0 rounded-full border transition-colors cursor-default",
                      isDefaultTone
                        ? "border-[#007AFF] bg-[#007AFF] shadow-[inset_0_0_0_3px_var(--waftmail-settings-card)]"
                        : "border-[var(--waftmail-border-strong)] hover:border-[var(--waftmail-ink-3)]"
                    )}
                  />
                )}
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setEditing(open ? null : item.id)}
                  className="min-w-0 flex-1 text-left cursor-default"
                >
                  <span className="block truncate text-[13px] text-[var(--waftmail-ink)]">
                    {item.label || uiText("未命名")}
                    {isDefaultTone && (
                      <span className="ml-1.5 text-[11px] text-[var(--waftmail-ink-3)]">{uiText("默认")}</span>
                    )}
                  </span>
                  {!open && (
                    <span className="block truncate text-[11px] text-[var(--waftmail-ink-3)] mt-0.5">
                      {item.prompt || uiText("点这里写下要 AI 怎么写")}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  title={uiText("删除")}
                  aria-label={uiText("删除")}
                  onClick={() => remove(list, item)}
                  className="w-7 h-7 shrink-0 rounded-[7px] flex items-center justify-center text-[var(--waftmail-ink-3)] hover:text-[var(--waftmail-red)] hover:bg-[var(--waftmail-wash)] cursor-default"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <AnimatePresence initial={false}>
                {open && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.16, ease: EASE_APPLE }}
                    className="overflow-hidden"
                  >
                    <div className={cn("pt-2.5 space-y-2", list === "tones" && "pl-[26px]")}>
                      <input
                        autoFocus
                        value={item.label}
                        maxLength={PRESET_LABEL_LIMIT}
                        aria-label={uiText("名称")}
                        placeholder={uiText("名称")}
                        onChange={(e) => edit(list, item.id, { label: e.target.value })}
                        onFocus={(e) => e.currentTarget.select()}
                        className={cn(FIELD, "h-8")}
                      />
                      <textarea
                        value={item.prompt}
                        maxLength={PRESET_PROMPT_LIMIT}
                        rows={3}
                        aria-label={uiText("要 AI 怎么写")}
                        placeholder={
                          list === "tones"
                            ? uiText("例如：轻松一点，可以用口语，但不要用表情")
                            : uiText("例如：提出下周二或周三下午两个可选时间，请对方选一个")
                        }
                        onChange={(e) => edit(list, item.id, { prompt: e.target.value })}
                        className={cn(FIELD, "py-2 leading-relaxed resize-none")}
                      />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </Fragment>
        );
      })}
      <Divider />
      <button
        type="button"
        onClick={() => add(list)}
        className="w-full flex items-center gap-2 px-4 py-2.5 text-[12.5px] text-[#007AFF] hover:bg-[var(--waftmail-wash)] cursor-default"
      >
        <Plus className="w-3.5 h-3.5" />
        <span>{list === "tones" ? uiText("添加语气") : uiText("添加快捷回复")}</span>
      </button>
    </>
  );

  const heading = (title: string, hint: string) => (
    <div className="px-4 pt-3 pb-1">
      <div className="text-[13px] font-medium text-[var(--waftmail-ink)]">{title}</div>
      <div className="text-[11px] text-[var(--waftmail-ink-3)] mt-0.5">{hint}</div>
    </div>
  );

  return (
    <>
      <div className={cardClassName}>
        {heading(uiText("快捷回复"), uiText("在「AI 回复」里点一下，就按这段要求起草"))}
        {renderList("quickReplies")}
      </div>

      <div className={cardClassName}>
        {heading(uiText("语气"), uiText("起草时用的语气。圆点选中的是默认，上次用过的会自动成为默认"))}
        {renderList("tones")}
      </div>

      <div className={cardClassName}>
        {heading(uiText("每次回复都遵守"), uiText("写给 AI 的长期偏好，所有 AI 回复都会照做"))}
        <div className="px-4 pb-3.5 pt-1.5">
          <textarea
            value={prefs.guidance}
            maxLength={GUIDANCE_LIMIT}
            rows={3}
            aria-label={uiText("每次回复都遵守")}
            placeholder={uiText("例如：落款写「张三」；英文来信也用中文回复；不用感叹号")}
            onChange={(e) => change({ ...prefs, guidance: e.target.value })}
            className={cn(FIELD, "py-2 leading-relaxed resize-none")}
          />
        </div>
      </div>

      {settings.aiReply && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={restoreDefaults}
            className="text-[12px] text-[var(--waftmail-ink-3)] hover:text-[var(--waftmail-ink)] cursor-default"
          >
            {uiText("恢复默认")}
          </button>
        </div>
      )}
    </>
  );
}
