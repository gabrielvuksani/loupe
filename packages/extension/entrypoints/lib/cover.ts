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
//
// Some fields are clear, and the page shows what is typed in elements of its own: a code in boxes, or a
// program in colors. Then what shows it is hidden too, when it is in the place of the field. When loupe cannot
// tell what shows it, there is no picture with that field in it, or with a text that could be it.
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
    const lettersOf = (text: string): string => text.replace(/\s+/g, "").toUpperCase();
    const typedIn = (el: Element): string => {
      if (!el.matches(typedField)) return lettersOf(el.textContent ?? "");
      const { files, value } = el as HTMLInputElement;
      return lettersOf(files ? Array.from(files, (f) => f.name).join("") : (value ?? ""));
    };
    const FAINT = 0.1;
    const alphaOf = (color: string): number => Number(/^rgba\(.*, ([\d.e-]+)\)$/.exec(color)?.[1] ?? /\/ ([\d.e-]+)\)$/.exec(color)?.[1] ?? 1);
    // Clear letters can still have a shadow or an outline, or be cut out of a background.
    const isClear = (el: Element): boolean => {
      const { webkitTextFillColor, textShadow, webkitTextStrokeWidth, backgroundClip } = getComputedStyle(el);
      return alphaOf(webkitTextFillColor) < FAINT && textShadow === "none" && webkitTextStrokeWidth === "0px" && !backgroundClip.includes("text");
    };
    // Faded out itself, or by the box it is in.
    const isFaded = (el: Element | null): boolean => el !== null && Number(getComputedStyle(el).opacity) < FAINT;
    const showsNothing = (el: Element): boolean => isFaded(el) || isFaded(el.parentElement) || [el, ...el.querySelectorAll("*")].every(isClear);
    // The texts in a box that are a piece of what was typed. A page can show it in several.
    const piecesIn = (box: Element, field: Element, text: string): Text[] => {
      const pieces: Text[] = [];
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (lettersOf(node.data) !== "" && text.includes(lettersOf(node.data)) && !field.contains(node)) pieces.push(node);
      }
      return pieces;
    };
    // True when some of them, in order, are all of it. What is in between, like the number of a line, does
    // not matter.
    const makeUp = (pieces: Text[], text: string): boolean => {
      const ends = new Set([0]);
      for (const { data } of pieces) for (const end of [...ends].slice(-100)) if (text.startsWith(lettersOf(data), end)) ends.add(end + lettersOf(data).length);
      return ends.has(text.length);
    };
    const ROOM = 6; // for a border around it
    // What shows the letters of a clear field: the largest box in the field's own place, or the texts
    // that could be showing them somewhere else.
    const shownBy = (field: Element): { box?: Element; elsewhere: Array<Element | Text> } => {
      const text = typedIn(field);
      const { width, height } = field.getBoundingClientRect();
      const fits = (el: Element): boolean => {
        const box = el.getBoundingClientRect();
        return box.width <= width + ROOM && box.height <= height + ROOM;
      };
      let box: Element | undefined;
      for (let el: Element | null | undefined = field; (el = el.parentElement ?? (el.getRootNode() as ShadowRoot).host); ) {
        if (box && !fits(el)) break;
        const pieces = box ? [] : piecesIn(el, field, text);
        if (box || makeUp(pieces, text)) box = el;
        if (box && !fits(box)) return { elsewhere: [field, ...pieces] };
      }
      return box ? { box, elsewhere: [] } : { elsewhere: [field] };
    };
    const isDrawn = (el: Element): boolean => el.checkVisibility() || getComputedStyle(el).display === "contents";
    // What to hide, and the places that loupe cannot vouch for.
    const look = (): { typed: Element[]; unsure: Array<Element | Text> } => {
      all.length = 0;
      walk(document);
      const typed = all.filter((el) => holdsTyped(el) && isDrawn(el));
      const clear = typed.filter((el) => typedIn(el) !== "" && showsNothing(el)).map(shownBy);
      return { typed: [...typed, ...clear.flatMap(({ box }) => box ?? [])], unsure: clear.flatMap(({ elsewhere }) => elsewhere) };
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
      for (const el of look().typed) hold(el, { clipPath: [CUT, CUT] });
      // The picture shows the page's own colors.
      if (document.documentElement.style.filter.includes(visionFilter)) hold(document.documentElement, { filter: ["none", "none"] });
      // Two frames, so everything has been drawn without them. A frame that is out of view never draws.
      await new Promise<void>((done) => {
        setTimeout(done, 200);
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      });
    }

    const { typed, unsure } = look();
    const isInArea = (what: Element | Text): boolean => {
      const range = document.createRange();
      if (what instanceof Text) range.selectNodeContents(what);
      const { left, top, right, bottom, width, height } = (what instanceof Text ? range : what).getBoundingClientRect();
      return width > 0 && height > 0 && left < area.right && right > area.left && top < area.bottom && bottom > area.top;
    };
    const isTop = window === window.top;
    // A frame inside the page does not know what the picture is of.
    if (!typed.every(isHidden) || unsure.some((el) => !isTop || isInArea(el))) return false;
    return { isTop, inArea: isTop ? typed.some(isInArea) : typed.length > 0, frameInArea: all.some((el) => el.matches("iframe, frame, object, embed") && isInArea(el)) };
  } catch {
    return false;
  }
}
