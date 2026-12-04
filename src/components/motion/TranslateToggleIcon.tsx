import { motion, type Transition, type Variants } from "motion/react";
import { cn } from "@/lib/cn";

// Same strokes as lucide's `Languages`, split into its two glyphs so they can trade places:
// the CJK mark sits top-left (x 2–14) and the "A" bottom-right (x 12–22). When translation
// is on they swap sides (A on the left, CJK on the right) and pass each other at the centre,
// the CJK mark shrinking as it slides behind the "A".
const SWAP: Transition = { duration: 0.42, ease: [0.65, 0, 0.35, 1] };

// `null` starts each keyframe run from the current value, so a toggle that lands mid-swap
// reverses smoothly instead of snapping back to full size first.
const hanVariants: Variants = {
  original: { x: 0, scale: [null, 0.62, 1] },
  translated: { x: 8, scale: [null, 0.62, 1] },
};

const latinVariants: Variants = {
  original: { x: 0, scale: [null, 0.86, 1] },
  translated: { x: -10, scale: [null, 0.86, 1] },
};

export function TranslateToggleIcon({
  translated,
  className,
}: {
  translated: boolean;
  className?: string;
}) {
  const state = translated ? "translated" : "original";

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={24}
      height={24}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cn("lucide lucide-languages overflow-visible", className)}
    >
      <motion.g
        initial={false}
        animate={state}
        variants={hanVariants}
        transition={SWAP}
      >
        <path d="m5 8 6 6" />
        <path d="m4 14 6-6 2-3" />
        <path d="M2 5h12" />
        <path d="M7 2h1" />
      </motion.g>
      <motion.g
        initial={false}
        animate={state}
        variants={latinVariants}
        transition={SWAP}
      >
        <path d="m22 22-5-10-5 10" />
        <path d="M14 18h6" />
      </motion.g>
    </svg>
  );
}
