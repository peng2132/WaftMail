import { useRef } from "react";
import { jsonEqual } from "@/lib/jsonEqual";

/**
 * Returns the value it was first given for as long as later values hold the same data.
 * A refresh hands back freshly decoded objects even when nothing changed; passing them
 * through here lets memoized children and effect dependencies see a change only when the
 * data really is different.
 */
export function useJsonStable<T>(value: T): T {
  const kept = useRef(value);
  if (kept.current !== value && !jsonEqual(kept.current, value)) kept.current = value;
  return kept.current;
}
