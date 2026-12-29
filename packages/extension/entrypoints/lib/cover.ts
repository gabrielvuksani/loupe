// Only for the function below that runs in the page, where this is what Chrome calls it.
declare const chrome: { dom: { openOrClosedShadowRoot(el: HTMLElement): ShadowRoot | null } };

interface Covers {
  // Shows everything again that was hidden in this frame.
  __loupeUncover?: () => void;
}

export interface CoverOptions {
  // A selector for the fields that hold something typed.
  typedField: string;
  visionFilter: string;
  // Hide it, before the picture. Without this it only looks, after the picture.
  hide: boolean;
  // After this time nothing is hidden any more, and what is hidden shows again a moment later.
  until: number;
  grace: number;
  // What the picture is of.
  area: { left: number; top: number; right: number; bottom: number };
}
export interface Cover {
  // Something hidden is in the area. A frame inside the page cannot tell, and then it says if there is any.
  inArea: boolean;
  // A frame is in the area.
  frameInArea: boolean;
  isTop: boolean;
}

// Runs in every frame, so it cannot use anything outside itself. Hides everything a person typed and
// says whether all of it is out of sight. An element with something typed is hidden as a whole, however
// it paints its letters, by an animation that is over at once and stays. That puts no style or attribute
// into the page. False when loupe is not sure, and then there is no picture.
export async function coverTyped({ typedField, visionFilter, hide, until, grace, area }: CoverOptions): Promise<Cover | false> {
  try {
    const CUT = "inset(50%)";
    const EDITOR = ":read-write:not(input, textarea)";
    const page = globalThis as Covers;

    const all: Element[] = [];
    const walk = (within: Document | ShadowRoot): void => {
      for (const el of within.querySelectorAll("*")) {
        all.push(el);
        const root = el instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(el) : null;
        if (root) walk(root);
      }
    };
    // Half a date has no value yet, and a password that Chrome filled in keeps its value from scripts.
    // An editor can hold anything, so it always counts.
    const holdsTyped = (el: Element): boolean =>
      el.matches(typedField) ? (el as HTMLInputElement).value !== "" || (el as HTMLInputElement).validity.badInput || el.matches(":autofill") : el.matches(EDITOR) && !el.parentElement?.matches(EDITOR);
    // Many code fields are clear, and an element right beside them shows the same text in colors.
    const letters = (text: string): string => text.replace(/\s+/g, "");
    const paintedBeside = (field: Element): Element[] => {
      const text = letters((field as HTMLInputElement).value ?? "");
      return [field.previousElementSibling, field.nextElementSibling].filter((el) => el !== null && text !== "" && letters(el.textContent) === text) as Element[];
    };
    const typed = (): Element[] => {
      all.length = 0;
      walk(document);
      const held = all.filter(holdsTyped);
      return [...held, ...held.flatMap(paintedBeside)].filter((el) => el.checkVisibility() || getComputedStyle(el).display === "contents");
    };
    // The page's own style can be stronger, an element can have no box to cut, and an open menu is
    // drawn apart from the editor it is in.
    const isHidden = (el: Element): boolean => {
      const { clipPath, display } = getComputedStyle(el);
      return clipPath === CUT && display !== "contents" && !el.querySelector(":popover-open, :modal");
    };

    if (hide) {
      page.__loupeUncover?.();
      if (Date.now() >= until) return false;
      const hidden: Animation[] = [];
      const hold = (el: Element, frames: PropertyIndexedKeyframes): void => {
        const cover = el.animate(frames, { duration: 1, fill: "forwards" });
        cover.finish();
        hidden.push(cover);
      };
      // In case nobody asks for it, because the picture is long over or loupe's background has ended.
      const timer = setTimeout(() => page.__loupeUncover?.(), until + grace - Date.now());
      page.__loupeUncover = () => {
        clearTimeout(timer);
        for (const cover of hidden) cover.cancel();
        delete page.__loupeUncover;
      };
      for (const el of typed()) hold(el, { clipPath: [CUT, CUT] });
      // The picture shows the page's own colors.
      if (document.documentElement.style.filter.includes(visionFilter)) hold(document.documentElement, { filter: ["none", "none"] });
      // Two frames, so everything has been drawn without them. A frame that is out of view never draws.
      await new Promise<void>((done) => {
        setTimeout(done, 200);
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      });
    }

    const now = typed();
    if (!now.every(isHidden)) return false;
    const isInArea = (el: Element): boolean => {
      const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
      return width > 0 && height > 0 && left < area.right && right > area.left && top < area.bottom && bottom > area.top;
    };
    const isTop = window === window.top;
    return { isTop, inArea: isTop ? now.some(isInArea) : now.length > 0, frameInArea: all.some((el) => el.matches("iframe, frame, object, embed") && isInArea(el)) };
  } catch {
    return false;
  }
}
