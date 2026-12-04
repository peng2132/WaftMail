import { motion } from "motion/react";
import { cn } from "@/lib/cn";

export interface TabOption<T extends string> {
  id: T;
  label: string;
  badge?: number;
  /** For a tab that stands for something switched on or off: a small dot shows which. */
  on?: boolean;
}

interface SlidingTabsProps<T extends string> {
  layoutId: string;
  options: TabOption<T>[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
}

/**
 * Spring-driven shared layoutId pill for tactile mode switching.
 */
export function SlidingTabs<T extends string>({
  layoutId,
  options,
  value,
  onChange,
  className,
}: SlidingTabsProps<T>) {
  return (
    <div
      role="tablist"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full border border-[var(--waftmail-border)] bg-[var(--waftmail-wash)] p-0.5",
        className
      )}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.id)}
            className={cn(
              "relative z-10 flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium transition-colors duration-150 press-scale",
              active
                ? "text-[var(--waftmail-ink)]"
                : "text-[var(--waftmail-ink-2)] hover:text-[var(--waftmail-ink)]"
            )}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={{ type: "spring", stiffness: 460, damping: 34 }}
                className="absolute inset-0 -z-10 rounded-full bg-[var(--waftmail-surface)] shadow-[var(--waftmail-shadow-sm)] border border-[var(--waftmail-border)]"
              />
            )}
            <span>{opt.label}</span>
            {opt.on !== undefined && (
              <span
                aria-hidden
                data-on={opt.on}
                className={cn(
                  "size-[6px] rounded-full",
                  opt.on ? "bg-[var(--waftmail-green)]" : "bg-[var(--waftmail-ink-3)] opacity-40"
                )}
              />
            )}
            {opt.badge !== undefined && opt.badge > 0 && (
              <span
                className={cn(
                  "rounded-full px-1.5 py-0 text-[10px] font-semibold tabular-nums",
                  active
                    ? "bg-[var(--waftmail-accent-soft)] text-[var(--waftmail-accent-text)]"
                    : "bg-[var(--waftmail-wash-strong)] text-[var(--waftmail-ink-2)]"
                )}
              >
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
