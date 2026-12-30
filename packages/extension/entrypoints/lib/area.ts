// Rectangles in the window. Without a page, so that they can be tested without one.
export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const isWithin = (a: Area, b: Area): boolean => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
export const grow = (a: Area, by: number): Area => ({ left: a.left - by, top: a.top - by, right: a.right + by, bottom: a.bottom + by });

// The part that two share, or null.
export function meet(a: Area, b: Area): Area | null {
  const both = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  return both.left < both.right && both.top < both.bottom ? both : null;
}

// What is left of one area without the others, in pieces.
export const without = (area: Area, holes: readonly Area[]): Area[] =>
  holes.reduce<Area[]>(
    (pieces, hole) =>
      pieces.flatMap((piece) => {
        const cut = meet(piece, hole);
        if (!cut) return [piece];
        const { top, bottom } = cut;
        return [
          { ...piece, bottom: top },
          { left: piece.left, top, right: cut.left, bottom },
          { left: cut.right, top, right: piece.right, bottom },
          { ...piece, top: bottom },
        ].filter((p) => p.left < p.right && p.top < p.bottom);
      }),
    [area],
  );

// Whether there is anything to see in them.
export const showsAny = (areas: readonly Area[]): boolean => areas.some((a) => a.right - a.left >= 1 && a.bottom - a.top >= 1);

// The same places, to the pixel.
export const areSame = (a: readonly Area[], b: readonly Area[]): boolean =>
  a.length === b.length && a.every((one, i) => (["left", "top", "right", "bottom"] as const).every((side) => Math.abs(one[side] - b[i]![side]) <= 1));
