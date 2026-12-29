import type { Page } from "playwright";
import type { FocusProbe } from "@loupe/engine";
import type { Beside } from "./browser";
import { visualDelta, type Area } from "./visual-delta";

const MAX_CONTROLS = 20;
// Frames can hold focus for a few presses, so allow more presses than controls.
const MAX_PRESSES = MAX_CONTROLS * 3;
const MARGIN = 40; // Room for a ring on a wrapper, or a hidden input's visible label.
const MIN_PIXELS = 10;

const controls = (n: number): string => `${n} control${n === 1 ? "" : "s"}`;

// Press Tab through the page like a keyboard user, from the top. At each stop, compare a picture with
// focus to one without. Any visible change counts, whichever style or element makes it and wherever it
// is. `notChecked` says what was not reached or could not be told.
export async function probeFocus(page: Page, beside: Beside): Promise<{ probes: FocusProbe[]; notChecked: string[] }> {
  const probes: FocusProbe[] = [];
  const seen = new Set<string>();
  let unclear = 0;
  const notChecked = (more: string[]): string[] => [...(unclear ? [`Keyboard focus on ${controls(unclear)}, because the page changes by itself.`] : []), ...more];
  await beside(() => __loupe.focusTheTop());
  for (let presses = 0; presses < MAX_PRESSES; presses++) {
    await page.keyboard.press("Tab");
    const at = await beside(() => __loupe.focused());
    if (!at) break;
    if (at.label.startsWith("iframe")) continue;
    if (seen.has(at.selector)) break;
    if (seen.size === MAX_CONTROLS) return { probes, notChecked: notChecked([`Keyboard focus after the first ${MAX_CONTROLS} controls.`]) };
    seen.add(at.selector);
    // A text field shows a blinking cursor, which WCAG accepts.
    const changed = at.typing || (await showsFocus(page, beside, at.box));
    if (changed === null) unclear++;
    else probes.push({ selector: at.selector, label: at.label, changed });
  }
  const missed = await beside(() => __loupe.notVisited());
  return { probes, notChecked: notChecked(missed ? [`Keyboard focus on ${controls(missed)} that the Tab key did not reach.`] : []) };
}

// Takes focus away to compare. First around the control, and then in the whole window, for a ring on
// the card a link is in. Null when that part of the page changes by itself, because then nobody can say.
async function showsFocus(page: Page, beside: Beside, box: { x: number; y: number; width: number; height: number }): Promise<boolean | null> {
  const picture = (): Promise<Buffer> => page.screenshot({ animations: "disabled" });
  const withFocus = await picture();
  await beside(() => __loupe.blur());
  const without = await picture();
  const near: Area = { left: box.x - MARGIN, top: box.y - MARGIN, right: box.x + box.width + MARGIN, bottom: box.y + box.height + MARGIN };
  const differ = (a: Buffer, b: Buffer, area?: Area): boolean => !a.equals(b) && visualDelta(a, b, area).changedPixels >= MIN_PIXELS;
  for (const area of [near, undefined]) {
    if (differ(withFocus, without, area)) return differ(without, await picture(), area) ? null : true;
  }
  return false;
}
