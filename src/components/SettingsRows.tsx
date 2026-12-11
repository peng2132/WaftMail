import { Children, Fragment, useId, type MouseEvent, type ReactNode } from "react";
import * as Switch from "@radix-ui/react-switch";
import { ChevronRight, ChevronsUpDown } from "lucide-react";
import { cn } from "@/lib/cn";

// The card and rows every settings page is built from.

export const SETTINGS_CARD_CLASS =
  "rounded-[14px] bg-[var(--waftmail-settings-card)] shadow-[var(--waftmail-settings-card-shadow)] overflow-hidden";

export function SettingsCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const valid = Children.toArray(children).filter(Boolean);
  return (
    <div className={cn(SETTINGS_CARD_CLASS, className)}>
      {valid.map((child, idx) => (
        <Fragment key={idx}>
          {idx > 0 && (
            <div className="mx-4 h-[0.5px] bg-[var(--waftmail-border)]" />
          )}
          {child}
        </Fragment>
      ))}
    </div>
  );
}

export function SettingsToggleRow({
  title,
  description,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (val: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3 min-h-[46px]">
      <div className="min-w-0">
        <label htmlFor={id} className="block text-[13px] text-[var(--waftmail-ink)] leading-snug">
          {title}
        </label>
        {description && (
          <div id={`${id}-description`} className="text-[11px] text-[var(--waftmail-ink-3)] mt-0.5 leading-snug">
            {description}
          </div>
        )}
      </div>
      <Switch.Root
        id={id}
        aria-describedby={description ? `${id}-description` : undefined}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        className="w-[38px] h-[22px] rounded-full bg-[var(--waftmail-settings-control-hover)] data-[state=checked]:bg-[#007AFF] transition-colors duration-180 relative shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--waftmail-accent)]"
      >
        <Switch.Thumb className="waftmail-switch-thumb block w-[18px] h-[18px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.28)] translate-x-[2px] data-[state=checked]:translate-x-[18px]" />
      </Switch.Root>
    </div>
  );
}

/** A row that opens a page of its own, saying in one line how that page is set. */
export function SettingsNavRow({
  title,
  summary,
  onClick,
  ...data
}: {
  title: string;
  summary?: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  [data: `data-${string}`]: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      {...data}
      className="group flex w-full min-h-[52px] items-center gap-3 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-[var(--waftmail-wash)] active:bg-[var(--waftmail-settings-control)] cursor-default focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--waftmail-accent)]"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] leading-snug text-[var(--waftmail-ink)]">{title}</span>
        {summary && (
          <span className="mt-0.5 block truncate text-[11px] leading-snug text-[var(--waftmail-ink-3)]">{summary}</span>
        )}
      </span>
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--waftmail-ink-3)] transition-transform duration-150 group-hover:translate-x-0.5" />
    </button>
  );
}

export function SettingsSelectRow({
  title,
  description,
  value,
  onChange,
  options,
}: {
  title: string;
  description?: string;
  value: string;
  onChange: (val: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5 min-h-[46px]">
      <div className="min-w-0 flex-1 basis-[9rem]">
        <label htmlFor={id} className="block text-[13px] text-[var(--waftmail-ink)] leading-snug">
          {title}
        </label>
        {description && (
          <div id={`${id}-description`} className="text-[11px] text-[var(--waftmail-ink-3)] mt-0.5 leading-snug">
            {description}
          </div>
        )}
      </div>
      <div className="relative min-w-0 max-w-full shrink-0">
        <select
          id={id}
          aria-describedby={description ? `${id}-description` : undefined}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="h-[28px] max-w-full appearance-none rounded-[7px] bg-[var(--waftmail-settings-control)] hover:bg-[var(--waftmail-settings-control-hover)] pl-3 pr-7 text-[12.5px] text-[var(--waftmail-ink)] cursor-default transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--waftmail-accent)]"
        >
          {options.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <ChevronsUpDown className="w-3.5 h-3.5 text-[var(--waftmail-ink-3)] pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
      </div>
    </div>
  );
}
