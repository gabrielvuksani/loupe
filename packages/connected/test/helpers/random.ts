// Small and good enough. Each page has a generator of its own, so one can be built again by its number.
export function random(seed: number): () => number {
  let s = Math.imul(seed, 0x9e3779b1);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
