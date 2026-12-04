/** A small seeded generator (mulberry32), so every run of a randomized test sees the same cases. */
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
    chance: (probability: number) => next() < probability,
  };
}

export type SeededRandom = ReturnType<typeof seededRandom>;

/** JSON-like values, with the cases JSON.stringify treats specially mixed in. */
export function randomJsonValue(random: SeededRandom, depth = 0, exotic = true): unknown {
  const leaf = depth >= 3 || random.chance(0.45);
  if (leaf) {
    switch (random.int(0, exotic ? 13 : 6)) {
      case 0: return null;
      case 1: return random.chance(0.5);
      case 2: return random.int(-3, 3);
      case 3: return random.pick(["", "a", "b", "null", "0", "1", "true", " ", "é", "😀", "a\"b", "a\\b"]);
      case 4: return random.next() * 1000;
      case 5: return random.pick([0, -0, 1e21, 1e-7, 0.1 + 0.2, 123456789012345680000]);
      case 6: return random.pick(["x", "y", "long ".repeat(20)]);
      case 7: return undefined;
      case 8: return random.pick([NaN, Infinity, -Infinity]);
      case 9: return () => 1;
      case 10: return Symbol("s");
      case 11: return new Date(random.int(0, 3) * 86_400_000);
      case 12: return random.pick([new Number(1), new String("a"), new Boolean(false)]);
      default: {
        const written = random.pick([undefined, 1, "a", null]);
        return { toJSON: () => written };
      }
    }
  }
  if (random.chance(0.4)) {
    const list: unknown[] = [];
    const length = random.int(0, 4);
    for (let i = 0; i < length; i++) list.push(randomJsonValue(random, depth + 1, exotic));
    if (exotic && random.chance(0.05)) list.length += 1; // a hole at the end
    return list;
  }
  const object: Record<string, unknown> = exotic && random.chance(0.05) ? Object.create(null) : {};
  const count = random.int(0, 4);
  for (let i = 0; i < count; i++) {
    object[random.pick(["a", "b", "c", "id", "1", "2", "name"])] = randomJsonValue(random, depth + 1, exotic);
  }
  return object;
}

/** A copy that is equal, nearly equal or reordered, to probe both answers of a comparison. */
export function mutateJsonValue(random: SeededRandom, value: unknown): unknown {
  if (random.chance(0.15)) return randomJsonValue(random, 2);
  if (Array.isArray(value)) {
    const copy = value.map((item) => (random.chance(0.25) ? mutateJsonValue(random, item) : item));
    if (random.chance(0.1)) copy.push(randomJsonValue(random, 2));
    if (random.chance(0.1)) copy.pop();
    return copy;
  }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    let keys = Object.keys(value);
    if (random.chance(0.15)) keys = keys.reverse();
    const copy: Record<string, unknown> = {};
    for (const key of keys) {
      if (random.chance(0.08)) continue;
      const item = (value as Record<string, unknown>)[key];
      copy[key] = random.chance(0.25) ? mutateJsonValue(random, item) : item;
    }
    if (random.chance(0.1)) copy.extra = random.pick([undefined, null, 1, () => 0]);
    return copy;
  }
  if (random.chance(0.3)) {
    return random.pick([value, null, undefined, NaN, 0, -0, "", false, value === null ? NaN : value]);
  }
  return value;
}
