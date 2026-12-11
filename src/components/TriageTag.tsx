import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown } from "lucide-react";
import { uiText, useUiLanguage } from "@/i18n";
import { cn } from "@/lib/cn";
import { EASE_APPLE, SPRING_TACTILE } from "@/lib/motion";
import { TRIAGE_CATEGORIES, triageCategoryLabel, triageFiltersOffered } from "@/lib/triage";
import { useWaftmailSelect } from "@/store/useWaftmailStore";

/** The small "needs a reply" mark, as the list and the reader show it. */
export function ReplyBadge({ className }: { className?: string }) {
  useUiLanguage();
  return (
    <motion.span
      data-reply-badge
      initial={{ opacity: 0, scale: 0.8 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.12, ease: EASE_APPLE } }}
      transition={SPRING_TACTILE}
      title={uiText("对方在等你答复")}
      className={cn(
        "inline-flex h-4 shrink-0 items-center rounded-full bg-[var(--waftmail-accent-soft)] px-1.5 text-[10px] font-semibold leading-none text-[var(--waftmail-accent-text)]",
        className
      )}
    >
      {uiText("待回复")}
    </motion.span>
  );
}

const ITEM =
  "group flex items-center gap-2 rounded-[9px] px-2.5 py-1.5 outline-none cursor-default data-[highlighted]:bg-[var(--waftmail-accent)] data-[highlighted]:text-white";

/**
 * In the reader, next to the subject: how the conversation was sorted, and a menu to
 * correct it. Absent while the decision model is off or has not looked at it yet.
 */
export function TriageTag({
  threadId,
  category,
  needsReply,
}: {
  threadId: string;
  category?: string | null;
  needsReply?: boolean;
}) {
  useUiLanguage();
  const { decisionConfig, activeFolderRole, fileThreads } = useWaftmailSelect(
    "decisionConfig",
    "activeFolderRole",
    "fileThreads"
  );
  const offered = triageFiltersOffered(decisionConfig, activeFolderRole);
  const label = category ? triageCategoryLabel(category) : undefined;
  const showReply = offered.reply && !!needsReply;
  const showCategory = offered.categories && !!label;
  if (!showReply && !showCategory) return null;

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          data-triage-tag
          title={uiText("更改分类")}
          className="group/tag inline-flex items-center gap-1 rounded-full py-0.5 pl-0.5 pr-1.5 text-[10.5px] font-medium text-[var(--waftmail-ink-2)] transition-colors duration-150 hover:bg-[var(--waftmail-wash)] data-[state=open]:bg-[var(--waftmail-wash)] cursor-default"
        >
          <AnimatePresence initial={false}>{showReply && <ReplyBadge key="reply" />}</AnimatePresence>
          {showCategory && (
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={category}
                initial={{ opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.12, ease: EASE_APPLE }}
                className="rounded-full bg-[var(--waftmail-wash)] px-2 py-0.5 group-hover/tag:bg-transparent"
              >
                {uiText(label!)}
              </motion.span>
            </AnimatePresence>
          )}
          <ChevronDown
            aria-hidden
            className="h-3 w-3 text-[var(--waftmail-ink-3)] transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-data-[state=open]/tag:rotate-180"
          />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          data-triage-tag-menu
          data-ignore-keyboard
          className="waftmail-dropdown-menu z-[230] min-w-[176px] rounded-[14px] p-1.5 text-[13px] text-[var(--waftmail-ink)] outline-none select-none"
        >
          {offered.reply && (
            <DropdownMenu.CheckboxItem
              checked={!!needsReply}
              onCheckedChange={(checked) => void fileThreads([threadId], { needsReply: checked })}
              className={ITEM}
            >
              <Check aria-hidden className={cn("h-3.5 w-3.5 shrink-0", needsReply ? "opacity-100" : "opacity-0")} />
              <span className="flex-1">{uiText("待回复")}</span>
            </DropdownMenu.CheckboxItem>
          )}
          {offered.reply && offered.categories && (
            <DropdownMenu.Separator className="mx-1 my-1 h-px bg-[var(--waftmail-border-subtle)]" />
          )}
          {offered.categories &&
            TRIAGE_CATEGORIES.map((item) => (
              <DropdownMenu.Item
                key={item.id}
                onSelect={() => {
                  if (item.id !== category) void fileThreads([threadId], { category: item.id });
                }}
                className={ITEM}
              >
                <Check aria-hidden className={cn("h-3.5 w-3.5 shrink-0", item.id === category ? "opacity-100" : "opacity-0")} />
                <span className="flex-1">{uiText(item.label)}</span>
              </DropdownMenu.Item>
            ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
