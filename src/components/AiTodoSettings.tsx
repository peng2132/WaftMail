import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Plus } from "lucide-react";
import { toast } from "sonner";
import { uiText, useUiLanguage } from "@/i18n";
import { cn } from "@/lib/cn";
import { EASE_APPLE, SPRING_TACTILE } from "@/lib/motion";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import { SETTINGS_CARD_CLASS, SettingsCard, SettingsSelectRow, SettingsToggleRow } from "@/components/SettingsRows";

/** As much of the rules as is sent to the AI service. */
export const TODO_RULES_LIMIT = 1000;

/** Rules most people want, one tap to add or take out again. */
const EXAMPLES = [
  "只提取需要我本人去做的事",
  "忽略营销、订阅和系统通知",
  "会议邀请也算一项待办",
  "待办标题不超过 15 个字",
];

export const TODO_SCAN_RANGES = [
  { value: "24", label: "近 24 小时" },
  { value: "48", label: "近 48 小时" },
  { value: "168", label: "近 7 天" },
];

const lines = (rules: string) => rules.split("\n").map((line) => line.trim()).filter(Boolean);

/**
 * Settings → AI → 待办提取: when to-dos are extracted, and the user's own rules for which
 * to extract and how to word them. The rules are added after the built-in ones.
 */
export function AiTodoSettings({ aiReady, onSetUpAi }: { aiReady: boolean; onSetUpAi: () => void }) {
  useUiLanguage();
  const { settings, updateSettings } = useWaftmailSelect("settings", "updateSettings");
  const [rules, setRules] = useState(settings.todoRules ?? "");
  const pending = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const flush = () => {
    window.clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (next !== null) void updateSettings({ todoRules: next });
  };
  const change = (next: string, now = false) => {
    const text = next.slice(0, TODO_RULES_LIMIT);
    setRules(text);
    pending.current = text;
    window.clearTimeout(timer.current);
    if (now) flush();
    else timer.current = window.setTimeout(flush, 400);
  };
  useEffect(() => {
    if (pending.current === null) setRules(settings.todoRules ?? "");
  }, [settings.todoRules]);
  useEffect(() => flush, []);

  const chosen = lines(rules);
  const toggleExample = (example: string) => {
    const text = uiText(example);
    if (chosen.includes(text)) {
      change(rules.split("\n").filter((line) => line.trim() !== text).join("\n").replace(/^\n+|\n+$/g, ""), true);
    } else {
      change(rules.trim() ? rules.replace(/\s+$/, "") + "\n" + text : text, true);
    }
  };

  const restore = () => {
    const before = rules;
    change("", true);
    toast(uiText("已恢复默认的提取规则"), {
      action: { label: uiText("撤销"), onClick: () => change(before, true) },
    });
  };

  return (
    <>
      <AnimatePresence initial={false}>
        {!aiReady && (
          <motion.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.18, ease: EASE_APPLE }}
            className="flex items-center justify-between gap-3 rounded-[10px] bg-[var(--waftmail-settings-control)] px-3.5 py-2.5 text-[12px] text-[var(--waftmail-ink-2)]"
          >
            <span>{uiText("提取待办要用到 AI 模型，先在上一页开启并设置好。")}</span>
            <button
              type="button"
              onClick={onSetUpAi}
              className="shrink-0 font-medium text-[#007AFF] hover:underline underline-offset-2 cursor-default"
            >
              {uiText("去设置")}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <SettingsCard>
        <SettingsToggleRow
          title={uiText("自动提取待办事项")}
          description={uiText("开启后，所有邮箱中符合范围的未读来信主题和正文片段会发给你配置的 AI 服务。")}
          checked={settings.autoExtractTodos}
          onChange={(value) => void updateSettings({ autoExtractTodos: value })}
        />
        <SettingsSelectRow
          title={uiText("待办扫描范围")}
          value={String(settings.todoScanHours)}
          onChange={(value) => void updateSettings({ todoScanHours: Number(value) })}
          options={TODO_SCAN_RANGES.map((range) => ({ value: range.value, label: uiText(range.label) }))}
        />
      </SettingsCard>

      <div className={SETTINGS_CARD_CLASS}>
        <div className="px-4 pt-3 pb-1">
          <div className="text-[13px] font-medium text-[var(--waftmail-ink)]">{uiText("提取规则")}</div>
          <div className="mt-0.5 text-[11px] leading-snug text-[var(--waftmail-ink-3)]">
            {uiText("AI 判断哪些算待办、怎么写标题时会照这里做，自动和手动提取都一样。")}
          </div>
        </div>
        <div className="px-4 pb-3.5 pt-1.5">
          <textarea
            data-todo-rules
            value={rules}
            maxLength={TODO_RULES_LIMIT}
            rows={4}
            aria-label={uiText("提取规则")}
            placeholder={uiText("例如：只提取需要我本人去做的事；忽略营销和系统通知；有截止时间的写明日期")}
            onChange={(e) => change(e.target.value)}
            onBlur={flush}
            className="w-full resize-none rounded-[8px] border border-[var(--waftmail-border)] bg-[var(--waftmail-settings-bg)] px-2.5 py-2 text-[12.5px] leading-relaxed text-[var(--waftmail-ink)] outline-none transition-colors duration-150 focus:border-[var(--waftmail-accent)]"
          />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {EXAMPLES.map((example) => {
              const on = chosen.includes(uiText(example));
              return (
                <button
                  key={example}
                  type="button"
                  data-todo-rule-example
                  aria-pressed={on}
                  onClick={() => toggleExample(example)}
                  className={cn(
                    "inline-flex h-[26px] items-center gap-1 rounded-full border px-2.5 text-[11.5px] transition-colors duration-150 cursor-default",
                    on
                      ? "border-[var(--waftmail-accent)] text-[var(--waftmail-accent)]"
                      : "border-[var(--waftmail-border)] text-[var(--waftmail-ink-2)] hover:border-[var(--waftmail-border-strong)] hover:text-[var(--waftmail-ink)]"
                  )}
                >
                  <span className="relative grid h-3 w-3 place-items-center">
                    <AnimatePresence initial={false} mode="popLayout">
                      <motion.span
                        key={on ? "on" : "off"}
                        initial={{ scale: 0.4, opacity: 0, rotate: on ? -45 : 45 }}
                        animate={{ scale: 1, opacity: 1, rotate: 0 }}
                        exit={{ scale: 0.4, opacity: 0 }}
                        transition={SPRING_TACTILE}
                        className="grid place-items-center"
                      >
                        {on ? <Check className="h-3 w-3" strokeWidth={2.5} /> : <Plus className="h-3 w-3" />}
                      </motion.span>
                    </AnimatePresence>
                  </span>
                  {uiText(example)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex min-h-[18px] items-center justify-between gap-3 px-1 text-[11px] text-[var(--waftmail-ink-3)]">
        <span>{uiText("改完后，之后提取的待办都会按这里来。")}</span>
        <AnimatePresence initial={false}>
          {rules.trim() && (
            <motion.button
              type="button"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15, ease: EASE_APPLE }}
              onClick={restore}
              className="shrink-0 text-[12px] hover:text-[var(--waftmail-ink)] cursor-default"
            >
              {uiText("恢复默认")}
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </>
  );
}
