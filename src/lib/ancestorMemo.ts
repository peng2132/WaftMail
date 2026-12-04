export interface AncestorLookup<N, V> {
  parentOf(node: N): N | null | undefined;
  /** The walk stops before this node (the document element). */
  isBoundary(node: N): boolean;
  /** What the node itself contributes, or null to keep looking further up. */
  valueOf(node: N): V | null;
}

/**
 * The value of the nearest node, starting at `start` and going up, that has one.
 * Every call walks the whole way and asks each node again.
 */
export function createAncestorWalker<N, V>(
  lookup: AncestorLookup<N, V>
): (start: N | null | undefined) => V | null {
  return (start) => {
    let node = start;
    while (node && !lookup.isBoundary(node)) {
      const own = lookup.valueOf(node);
      if (own !== null) return own;
      node = lookup.parentOf(node);
    }
    return null;
  };
}

/**
 * The same answer as `createAncestorWalker`, asking each node at most once: the answer for
 * a node is remembered, and a later walk stops at the first node it already knows.
 *
 * Only valid while `valueOf` keeps returning the same thing for a node that has been asked.
 */
export function createAncestorResolver<N, V>(
  lookup: AncestorLookup<N, V>
): (start: N | null | undefined) => V | null {
  const known = new Map<N, V | null>();
  return (start) => {
    const visited: N[] = [];
    let found: V | null = null;
    let node = start;
    while (node && !lookup.isBoundary(node)) {
      if (known.has(node)) {
        found = known.get(node) ?? null;
        break;
      }
      visited.push(node);
      const own = lookup.valueOf(node);
      if (own !== null) {
        found = own;
        break;
      }
      node = lookup.parentOf(node);
    }
    // Every node passed on the way has the same nearest value as the one the walk ended on.
    for (const passed of visited) known.set(passed, found);
    return found;
  };
}

/**
 * Whether a style sheet could contain the `:has()` selector, the one selector through
 * which a change to an element restyles elements before it. Escapes are resolved first,
 * so `:h\61s(` is found too. May say yes for text that only looks like it (in a string).
 */
export function cssMayUseHas(css: string): boolean {
  const plain = css.includes("\\")
    ? css.replace(
        /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?|([^\n\r\f]))/gi,
        (_match, hex: string | undefined, char: string | undefined) => {
          if (hex === undefined) return char ?? "";
          const code = parseInt(hex, 16);
          return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
            ? "�"
            : String.fromCodePoint(code);
        }
      )
    : css;
  return /:has\(/i.test(plain);
}
