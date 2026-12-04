import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

const usesAppleKeys = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const PRIMARY_MODIFIER = usesAppleKeys ? "⌘" : "Ctrl+";
export const SEND_SHORTCUT = usesAppleKeys ? "⌘↩" : "Ctrl+Enter";

/** The key that moves a message to the trash, as printed on this keyboard. */
export const DELETE_KEY = usesAppleKeys ? "⌫" : "Del";

/**
 * The keyboard shortcut shown inside a button. One size for every button so labels, icons
 * and keys line up along the same centre line.
 */
export function KeyCap({ children, onAccent = false }: { children: ReactNode; onAccent?: boolean }) {
  return (
    <kbd
      aria-hidden="true"
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] px-1 font-sans text-[10.5px] font-semibold leading-none",
        onAccent
          ? "bg-white/20 text-white"
          : "bg-[var(--waftmail-keycap-bg)] text-[var(--waftmail-ink)]"
      )}
    >
      {children}
    </kbd>
  );
}
