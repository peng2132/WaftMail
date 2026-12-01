import { useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import { uiText } from "@/i18n";
import { api } from "@/lib/tauri";
import { cn } from "@/lib/cn";
import {
  TRIAGE_CATEGORIES,
  effectiveTriageFilter,
  triageCategoryLabel,
  triageFiltersOffered,
} from "@/lib/triage";
import { useWaftmailSelect } from "@/store/useWaftmailStore";
import type { TriageCounts } from "@/types/mail";

const CHIP =
  "min-h-6 px-2.5 rounded-full text-[11px] font-medium transition-colors press-scale cursor-default whitespace-nowrap";
const CHIP_ON = "bg-[var(--waftmail-accent-soft)] text-[var(--waftmail-accent-text)]";
const CHIP_OFF =
  "text-[var(--waftmail-ink-3)] hover:bg-[var(--waftmail-wash)] hover:text-[var(--waftmail-ink-2)]";

/**
 * The inbox filters the decision model makes possible: mail that needs a reply, and mail
 * by category. They sit after the built-in filters and are absent while the decision model
 * is off, so the list looks exactly as before for anyone who has not turned it on.
 */
export function TriageChips() {
  const { decisionConfig, activeFolderRole, activeAccountId, triageFilter, setTriageFilter } =
    useWaftmailSelect(
      "decisionConfig",
      "activeFolderRole",
      "activeAccountId",
      "triageFilter",
      "setTriageFilter"
    );
  const [counts, setCounts] = useState<TriageCounts | null>(null);
  const offered = triageFiltersOffered(decisionConfig, activeFolderRole);
  if (!offered.reply && !offered.categories) return null;

  const active = effectiveTriageFilter(decisionConfig, activeFolderRole, triageFilter);
  const category = active && active !== "reply" ? active : null;
  const categoryLabel = category ? triageCategoryLabel(category) : undefined;

  return (
    <>
      {offered.reply && (
        <button
          type="button"
          onClick={() => void setTriageFilter(active === "reply" ? null : "reply")}
          aria-pressed={active === "reply"}
          title={uiText("由决策模型判断：对方在等你答复的邮件")}
          className={cn(CHIP, active === "reply" ? CHIP_ON : CHIP_OFF)}
        >
          {uiText("待回复")}
        </button>
      )}
      {offered.categories && (
        <DropdownMenu.Root
          onOpenChange={(open) => {
            // The numbers are read when the menu opens, not kept up to date behind it.
            if (open) void api.getTriageCounts(activeAccountId).then(setCounts).catch(() => setCounts(null));
          }}
        >
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-pressed={category !== null}
              className={cn(CHIP, "inline-flex items-center gap-0.5 pr-1.5", category ? CHIP_ON : CHIP_OFF)}
            >
              {categoryLabel ? uiText(categoryLabel) : uiText("分类")}
              <ChevronDown aria-hidden className="h-3 w-3 opacity-70" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="start"
              sideOffset={6}
              data-ignore-keyboard
              className="waftmail-dropdown-menu z-[230] min-w-[176px] rounded-[14px] p-1.5 text-[13px] text-[var(--waftmail-ink)] outline-none select-none"
            >
              {TRIAGE_CATEGORIES.map((item) => (
                <DropdownMenu.Item
                  key={item.id}
                  onSelect={() => void setTriageFilter(category === item.id ? null : item.id)}
                  className="group flex items-center gap-2 rounded-[9px] px-2.5 py-1.5 outline-none cursor-default data-[highlighted]:bg-[var(--waftmail-accent)] data-[highlighted]:text-white"
                >
                  <Check
                    aria-hidden
                    className={cn("h-3.5 w-3.5 shrink-0", category === item.id ? "opacity-100" : "opacity-0")}
                  />
                  <span className="flex-1">{uiText(item.label)}</span>
                  <span className="tabular-nums text-[11.5px] text-[var(--waftmail-ink-3)] group-data-[highlighted]:text-white/80">
                    {counts?.categories[item.id] ?? ""}
                  </span>
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </>
  );
}
