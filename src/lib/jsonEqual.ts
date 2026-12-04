/**
 * `jsonEqual(a, b)` answers exactly what `JSON.stringify(a) === JSON.stringify(b)` answers,
 * without building the two strings: it stops at the first difference and never copies the
 * long texts (mail bodies, snippets) it compares.
 *
 * The comparison keeps every rule of JSON.stringify: keys are compared in their own order,
 * a property holding `undefined` (or a function or symbol) counts as absent, such a value
 * inside an array counts as `null`, and NaN and the infinities count as `null`. Anything
 * that is not plain data (class instances, dates, objects with `toJSON`, boxed primitives,
 * bigints) is handed to JSON.stringify itself, so the answer is the same there too. Like
 * JSON.stringify, it does not terminate normally on cyclic data.
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  const quick = quickSame(a, b);
  if (quick !== UNSURE) return quick === SAME;
  const absentA = isAbsent(a);
  const absentB = isAbsent(b);
  // JSON.stringify returns undefined for both, and undefined === undefined.
  if (absentA || absentB) return absentA && absentB;
  return sameValue(a, b);
}

// ---- The quick path: plain data as the backend sends it ----
// It answers only when it is certain and otherwise says UNSURE, leaving the pair to the
// complete comparison below. Certain means: strings, booleans, finite numbers, null, and
// plain objects and arrays made of those, with the same keys in the same order.

const SAME = 1;
const DIFFERENT = 0;
const UNSURE = -1;

function isPlainData(value: object): boolean {
  if ((value as { toJSON?: unknown }).toJSON !== undefined) return false;
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function quickSame(a: unknown, b: unknown): number {
  const typeA = typeof a;
  if (typeA === "string" || typeA === "boolean") {
    if (a === b) return SAME;
    return typeof b === typeA ? DIFFERENT : quickOther(b);
  }
  if (typeA === "number") {
    if (!Number.isFinite(a)) return UNSURE;
    if (a === b) return SAME;
    return typeof b === "number" && Number.isFinite(b) ? DIFFERENT : quickOther(b);
  }
  if (a === null) return b === null ? SAME : quickOther(b);
  if (typeA !== "object" || !isPlainData(a as object)) return UNSURE;
  if (typeof b !== "object" || b === null) return quickOther(b);
  if (!isPlainData(b as object)) return UNSURE;

  const arrayA = Array.isArray(a);
  if (arrayA !== Array.isArray(b)) return DIFFERENT;
  if (arrayA) {
    const listA = a as unknown[];
    const listB = b as unknown[];
    if (listA.length !== listB.length) return DIFFERENT;
    for (let i = 0; i < listA.length; i++) {
      const item = quickSame(listA[i], listB[i]);
      if (item !== SAME) return item;
    }
    return SAME;
  }
  const objectA = a as Record<string, unknown>;
  const objectB = b as Record<string, unknown>;
  const keysA = Object.keys(objectA);
  const keysB = Object.keys(objectB);
  // A different number or order of keys may still be the same text once properties that
  // are not written are left out; only the complete comparison can tell.
  if (keysA.length !== keysB.length) return UNSURE;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i];
    if (keysB[i] !== key) return UNSURE;
    const item = quickSame(objectA[key], objectB[key]);
    if (item !== SAME) return item;
  }
  return SAME;
}

/** `a` is a simple value and `b` is of another kind: different, unless `b` needs a closer look. */
function quickOther(b: unknown): number {
  const typeB = typeof b;
  if (typeB === "string" || typeB === "boolean" || b === null) return DIFFERENT;
  if (typeB === "number") return Number.isFinite(b) ? DIFFERENT : UNSURE;
  if (typeB === "object") return isPlainData(b as object) ? DIFFERENT : UNSURE;
  return UNSURE;
}

// ---- The complete comparison ----

function isPlain(value: object): boolean {
  if (typeof (value as { toJSON?: unknown }).toJSON === "function") return false;
  if (Array.isArray(value)) return true;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Values JSON.stringify can treat specially; they are compared through it. */
function isExotic(value: unknown): boolean {
  return typeof value === "bigint" || (typeof value === "object" && value !== null && !isPlain(value));
}

/** True when JSON.stringify leaves the value out of an object (and writes null in an array). */
function isAbsent(value: unknown): boolean {
  const type = typeof value;
  if (type === "undefined" || type === "function" || type === "symbol") return true;
  return isExotic(value) && JSON.stringify(value) === undefined;
}

/** Both values are present. */
function sameValue(a: unknown, b: unknown): boolean {
  if (isExotic(a) || isExotic(b)) return JSON.stringify(a) === JSON.stringify(b);
  if (a === b) return true;
  if (typeof a === "number") {
    // NaN and the infinities are written as null.
    return !Number.isFinite(a) && (b === null || (typeof b === "number" && !Number.isFinite(b)));
  }
  if (a === null) return typeof b === "number" && !Number.isFinite(b);
  if (typeof a !== "object" || typeof b !== "object" || b === null) return false;

  const arrayA = Array.isArray(a);
  if (arrayA !== Array.isArray(b)) return false;
  if (arrayA) {
    const listA = a as unknown[];
    const listB = b as unknown[];
    if (listA.length !== listB.length) return false;
    for (let i = 0; i < listA.length; i++) {
      const itemA = listA[i];
      const itemB = listB[i];
      if (itemA === itemB && !isExotic(itemA)) continue;
      const absentA = isAbsent(itemA);
      const absentB = isAbsent(itemB);
      if (absentA || absentB) {
        if (!sameValue(absentA ? null : itemA, absentB ? null : itemB)) return false;
      } else if (!sameValue(itemA, itemB)) {
        return false;
      }
    }
    return true;
  }

  const objectA = a as Record<string, unknown>;
  const objectB = b as Record<string, unknown>;
  const keysA = Object.keys(objectA);
  const keysB = Object.keys(objectB);
  let indexB = 0;
  for (let indexA = 0; indexA < keysA.length; indexA++) {
    const key = keysA[indexA];
    const valueA = objectA[key];
    if (isAbsent(valueA)) continue;
    while (indexB < keysB.length && isAbsent(objectB[keysB[indexB]])) indexB++;
    if (indexB >= keysB.length || keysB[indexB] !== key) return false;
    if (!sameValue(valueA, objectB[key])) return false;
    indexB++;
  }
  while (indexB < keysB.length && isAbsent(objectB[keysB[indexB]])) indexB++;
  return indexB === keysB.length;
}
