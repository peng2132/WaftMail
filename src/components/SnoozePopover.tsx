import { uiText, useUiLanguage } from "@/i18n";
import { CustomSnoozeDialog } from "@/components/CustomSnoozeDialog";
import * as Popover from "@radix-ui/react-popover";
import { Clock, Sun, Sunset, Calendar, CalendarDays, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import {
  OPEN_SNOOZE_EVENT,
  lastSnoozeChoice,
  rememberSnoozeChoice,
  snoozeChoices,
  takePendingSnoozeRequest,
  type OpenSnoozeDetail,
  type SnoozeChoice,
  type SnoozeChoiceId,
  type SnoozeScope,
} from "@/lib/snooze";

interface SnoozePopoverProps {
  children: ReactNode;
  onSelect: (untilMs: number) => void;
  /** Which L press this button answers: the open thread (default) or the checked rows. */
  scope?: SnoozeScope;
}

export const SNOOZE_ICONS: Record<SnoozeChoiceId, LucideIcon> = {
  hour: Clock,
  evening: Sunset,
  morning: Sun,
  weekend: Calendar,
  monday: CalendarDays,
};

export function SnoozePopover({ children, onSelect, scope = "thread" }: SnoozePopoverProps) {
  useUiLanguage();
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [choices, setChoices] = useState<SnoozeChoice[]>([]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // Where focus was when a key press opened the choices; closing puts it back there.
  const returnFocus = useRef<Element | null | undefined>(undefined);

  // Times are worked out when the choices open, so the labels match the clock.
  const show = (fromKeyboard: boolean) => {
    setChoices(snoozeChoices());
    returnFocus.current = fromKeyboard ? document.activeElement : undefined;
    setOpen(true);
  };
  const showRef = useRef(show);
  showRef.current = show;

  useEffect(() => {
    const onScreen = () => {
      const trigger = triggerRef.current;
      return Boolean(trigger?.isConnected && !trigger.disabled && trigger.getClientRects().length);
    };
    const onRequest = (event: Event) => {
      const detail = (event as CustomEvent<OpenSnoozeDetail>).detail;
      if (event.defaultPrevented || detail?.scope !== scope || !onScreen()) return;
      event.preventDefault();
      showRef.current(true);
    };
    window.addEventListener(OPEN_SNOOZE_EVENT, onRequest);
    if (onScreen() && takePendingSnoozeRequest(scope)) showRef.current(true);
    return () => window.removeEventListener(OPEN_SNOOZE_EVENT, onRequest);
  }, [scope]);

  const pick = (choice: SnoozeChoice) => {
    rememberSnoozeChoice(choice.id);
    setOpen(false);
    onSelect(choice.until);
  };

  const preferred = Math.max(
    0,
    choices.findIndex((choice) => choice.id === lastSnoozeChoice())
  );

  return (
    <>
    <Popover.Root
      open={open}
      onOpenChange={(next) => (next ? show(false) : setOpen(false))}
    >
      <Popover.Trigger asChild ref={triggerRef}>
        {children}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-ignore-keyboard
          sideOffset={8}
          align="end"
          aria-label={uiText("稍后提醒我 (L)")}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            optionRefs.current[preferred]?.focus();
          }}
          onCloseAutoFocus={(event) => {
            const back = returnFocus.current;
            returnFocus.current = undefined;
            // Opened with the mouse: let focus return to the button as usual.
            if (back === undefined) return;
            event.preventDefault();
            if (back instanceof HTMLElement && back.isConnected && back !== document.body) {
              back.focus();
            }
          }}
          // Escape only closes the choices; it must not also clear the checked rows.
          onEscapeKeyDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => {
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            const number = Number(event.key);
            if (Number.isInteger(number) && number >= 1 && number <= choices.length) {
              event.preventDefault();
              event.stopPropagation();
              pick(choices[number - 1]);
              return;
            }
            const options = optionRefs.current.filter(
              (el): el is HTMLButtonElement => el !== null
            );
            const at = options.indexOf(document.activeElement as HTMLButtonElement);
            const to =
              event.key === "ArrowDown" ? (at + 1) % options.length
              : event.key === "ArrowUp" ? (at - 1 + options.length) % options.length
              : event.key === "Home" ? 0
              : event.key === "End" ? options.length - 1
              : -1;
            if (to < 0) return;
            event.preventDefault();
            event.stopPropagation();
            options[to]?.focus();
          }}
          className="waftmail-popover-content z-[180] w-max min-w-56 max-w-[calc(100vw-16px)] rounded-xl border border-[var(--waftmail-border-strong)] bg-[var(--waftmail-surface-elevated)] p-1.5 shadow-[var(--waftmail-modal-shadow)]"
        >
          <div className="px-2.5 py-1 text-[11px] font-semibold text-[var(--waftmail-ink-3)]">
            {uiText("稍后提醒我 (L)")}
          </div>
          {choices.map((choice, index) => {
            const Icon = SNOOZE_ICONS[choice.id];
            return (
              <button
                key={choice.id}
                ref={(el) => {
                  optionRefs.current[index] = el;
                }}
                type="button"
                onClick={() => pick(choice)}
                onPointerMove={(event) => {
                  if (document.activeElement !== event.currentTarget) event.currentTarget.focus();
                }}
                className="w-full flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[12.5px] text-[var(--waftmail-ink)] outline-none focus:bg-[var(--waftmail-wash)] press-scale cursor-default"
              >
                <Icon className="w-3.5 h-3.5 shrink-0 text-[var(--waftmail-amber)]" />
                <span className="flex-1 text-left whitespace-nowrap">{choice.label}</span>
                <span className="pl-3 text-[11px] text-[var(--waftmail-ink-3)] tabular-nums whitespace-nowrap">
                  {choice.hint}
                </span>
                <kbd className="ml-1 w-4 text-center font-mono text-[10.5px] text-[var(--waftmail-ink-3)]">
                  {index + 1}
                </kbd>
              </button>
            );
          })}
          <button type="button" ref={(el) => { optionRefs.current[choices.length] = el; }}
            onClick={() => { setOpen(false); setCustom(true); }}
            className="mt-1 w-full flex items-center gap-2 rounded-lg border-t border-[var(--waftmail-border)] px-2.5 py-1.5 text-[12.5px] text-[var(--waftmail-ink)] outline-none hover:bg-[var(--waftmail-wash)] focus:bg-[var(--waftmail-wash)]">
            <CalendarDays className="w-3.5 h-3.5 text-[var(--waftmail-amber)]" />
            {uiText("自定义提醒时间")}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
    {custom && <CustomSnoozeDialog onSelect={onSelect} onClose={() => { setCustom(false); triggerRef.current?.focus(); }} />}
    </>
  );
}
