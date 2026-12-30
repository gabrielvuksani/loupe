import type { Page } from "playwright";
import type { FocusProbe } from "@loupe/engine";
import type { Beside } from "./browser";
import { visualDelta, type Area } from "./visual-delta";

const MAX_CONTROLS = 20;
// Frames can hold focus for a few presses, so allow more presses than controls.
const MAX_PRESSES = MAX_CONTROLS * 3;
// A date has a stop for the day, the month and the year, and a player one for each of its buttons. With more
// than this, a control keeps the key for itself.
const MAX_STOPS = 15;
const MARGIN = 40; // Room for a ring on a wrapper, or a hidden input's visible label.
const MIN_PIXELS = 10;

// Why nobody can say what focus did to a control.
type Unclear = "changes" | "moves focus" | "cannot focus";
const WHY: Record<Unclear, (n: number) => string> = {
  changes: () => "the page changes by itself",
  "moves focus": () => "the page moves focus by itself",
  "cannot focus": (n) => `loupe could not give ${n === 1 ? "it" : "them"} focus again`,
};
const controls = (n: number): string => `${n} control${n === 1 ? "" : "s"}`;

// Press Tab through the page like a keyboard user, from the top. At each stop, compare a picture with
// focus to one without. Any visible change counts, whichever style or element makes it and wherever it
// is. `notChecked` says what was not reached or could not be told.
export async function probeFocus(page: Page, beside: Beside): Promise<{ probes: FocusProbe[]; notChecked: string[] }> {
  const probes: FocusProbe[] = [];
  const seen = new Set<string>();
  const unclear: Record<Unclear, number> = { changes: 0, "moves focus": 0, "cannot focus": 0 };
  const notChecked = (more: string[]): string[] => [
    ...(Object.keys(WHY) as Unclear[]).filter((why) => unclear[why]).map((why) => `Keyboard focus on ${controls(unclear[why])}, because ${WHY[why](unclear[why])}.`),
    ...more,
  ];
  let last = "";
  let stops = 0;
  await beside(() => __loupe.focusTheTop());
  for (let presses = 0; presses < MAX_PRESSES; ) {
    await page.keyboard.press("Tab");
    const at = await beside(() => __loupe.focused());
    if (!at) break;
    // Still in the same control. That is not all the way round.
    if (!at.frame && at.selector === last && ++stops < MAX_STOPS) continue;
    presses++;
    if (at.frame) continue;
    if (seen.has(at.selector)) break;
    if (seen.size === MAX_CONTROLS) return { probes, notChecked: notChecked([`Keyboard focus after the first ${MAX_CONTROLS} controls.`]) };
    seen.add(at.selector);
    [last, stops] = [at.selector, 1];
    // A text field shows a blinking cursor, which WCAG accepts.
    const changed = at.typing || (await showsFocus(page, beside, at.box));
    if (typeof changed === "string") unclear[changed]++;
    else probes.push({ selector: at.selector, label: at.label, changed });
  }
  const missed = await beside(() => __loupe.notVisited());
  return { probes, notChecked: notChecked(missed ? [`Keyboard focus on ${controls(missed)} that the Tab key did not reach.`] : []) };
}

// Compares pictures: with focus, without, without again, and with focus again. The two without it have to be
// the same, and so have the two with it. Otherwise the page changed something by itself, and nobody can say
// what focus did. First around the control, and then in the whole window, for a ring on the card a link is in.
// Focus has to be where the picture says, each time.
async function showsFocus(page: Page, beside: Beside, box: { x: number; y: number; width: number; height: number }): Promise<boolean | Unclear> {
  const picture = (): Promise<Buffer> => page.screenshot({ animations: "disabled" });
  const focusIsOn = () => beside(() => __loupe.focusIsOn());
  const differ = (a: Buffer, b: Buffer, area?: Area): boolean => !a.equals(b) && visualDelta(a, b, area).changedPixels >= MIN_PIXELS;
  const withFocus = await picture();
  if ((await focusIsOn()) !== "it") return "moves focus";
  await beside(() => __loupe.blur());
  const without = await picture();
  // Some dialogs take focus back as soon as it leaves.
  if ((await focusIsOn()) !== "nothing") return "moves focus";
  const near: Area = { left: box.x - MARGIN, top: box.y - MARGIN, right: box.x + box.width + MARGIN, bottom: box.y + box.height + MARGIN };
  const area = differ(withFocus, without, near) ? near : undefined;
  const changed = area !== undefined || differ(withFocus, without);
  // Far from the control it has to come and go twice. Something that blinks can match once. Without any
  // change, one more look without focus: a ring can stay for a moment.
  for (const focused of !changed ? [false] : area ? [false, true] : [false, true, false, true]) {
    await (focused ? beside(() => __loupe.focusAgain()) : beside(() => __loupe.blur()));
    const now = await picture();
    const on = await focusIsOn();
    if (focused && on === "nothing") return "cannot focus";
    if (on !== (focused ? "it" : "nothing")) return "moves focus";
    if (differ(focused ? withFocus : without, now, area)) return "changes";
  }
  return changed;
}
