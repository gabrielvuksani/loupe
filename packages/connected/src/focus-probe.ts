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
// How long after focus has gone a page may take a ring away.
const LATE_RING_MS = 1000;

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
  const suspects: Suspect[] = [];
  const seen = new Set<string>();
  const unclear: Record<Unclear, number> = { changes: 0, "moves focus": 0, "cannot focus": 0 };
  let rest = "";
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
    if (seen.size === MAX_CONTROLS) {
      rest = `Keyboard focus after the first ${MAX_CONTROLS} controls.`;
      break;
    }
    seen.add(at.selector);
    [last, stops] = [at.selector, 1];
    const probe = { selector: at.selector, label: at.label, changed: true };
    // A text field shows a blinking cursor, which WCAG accepts.
    if (at.typing) {
      probes.push(probe);
      continue;
    }
    const { changed, withFocus, near } = await lookAt(page, beside, at.box);
    if (typeof changed === "string") {
      unclear[changed]++;
      continue;
    }
    probes.push(probe);
    if (!changed) suspects.push({ probe, withFocus, near, place: await beside(() => __loupe.keep()) });
  }
  if (!rest) {
    const missed = await beside(() => __loupe.notVisited());
    if (missed) rest = `Keyboard focus on ${controls(missed)} that the Tab key did not reach.`;
  }
  const doubtful = await lookAgain(page, beside, suspects);
  unclear.changes += doubtful.size;
  const reasons = (Object.keys(WHY) as Unclear[]).filter((why) => unclear[why]).map((why) => `Keyboard focus on ${controls(unclear[why])}, because ${WHY[why](unclear[why])}.`);
  return { probes: probes.filter((p) => !doubtful.has(p)), notChecked: [...reasons, ...(rest ? [rest] : [])] };
}

// A control that looks the same with and without focus.
interface Suspect {
  probe: FocusProbe;
  withFocus: Buffer;
  near: Area;
  // What the page knows it by.
  place: number;
}

// A script can take a ring away some time after focus has gone, and then both pictures of its control have it. So
// every suspect is looked at again at the end, where it was, before anything has focus once more: that would bring
// such a ring back. When its place still looks as it did with focus, the ring is missing. Returns those of which
// nobody can say it, because the place looks different by now, or the control is somewhere else.
async function lookAgain(page: Page, beside: Beside, suspects: readonly Suspect[]): Promise<Set<FocusProbe>> {
  const doubtful = new Set<FocusProbe>();
  if (!suspects.length) return doubtful;
  await beside(() => __loupe.blur());
  // The only wait, and there is one for all of them. The last controls had focus a moment ago, and no picture can
  // say whether a ring is still going to go.
  await new Promise((done) => setTimeout(done, LATE_RING_MS));
  const isAsWithFocus = async ({ probe: { selector }, withFocus, near, place }: Suspect): Promise<boolean> => {
    const now = await picture(page);
    return (await beside((control) => __loupe.isBack(control), { n: place, selector })) && !differ(withFocus, now, near);
  };
  for (const suspect of suspects) {
    await beside((n) => __loupe.scrollBack(n), suspect.place);
    let isMissing = await isAsWithFocus(suspect);
    // So far focus went nowhere from here. Some pages only take a ring away when it goes on to something else.
    if (isMissing) {
      await beside(() => __loupe.moveOn());
      isMissing = await isAsWithFocus(suspect);
    }
    if (isMissing) suspect.probe.changed = false;
    else doubtful.add(suspect.probe);
  }
  return doubtful;
}

const picture = (page: Page): Promise<Buffer> => page.screenshot({ animations: "disabled" });
const differ = (a: Buffer, b: Buffer, area?: Area): boolean => !a.equals(b) && visualDelta(a, b, area).changedPixels >= MIN_PIXELS;

interface Look {
  changed: boolean | Unclear;
  withFocus: Buffer;
  near: Area;
}

// Compares pictures: with focus, without, without again, and with focus again. The two without it have to be
// the same, and so have the two with it. Otherwise the page changed something by itself, and nobody can say
// what focus did. First around the control, and then in the whole window, for a ring on the card a link is in.
// Focus has to be where the picture says, each time.
async function lookAt(page: Page, beside: Beside, box: { x: number; y: number; width: number; height: number }): Promise<Look> {
  const focusIsOn = () => beside(() => __loupe.focusIsOn());
  const near: Area = { left: box.x - MARGIN, top: box.y - MARGIN, right: box.x + box.width + MARGIN, bottom: box.y + box.height + MARGIN };
  const withFocus = await picture(page);
  const look = (changed: Look["changed"]): Look => ({ changed, withFocus, near });
  if ((await focusIsOn()) !== "it") return look("moves focus");
  await beside(() => __loupe.blur());
  const without = await picture(page);
  // Some dialogs take focus back as soon as it leaves.
  if ((await focusIsOn()) !== "nothing") return look("moves focus");
  const area = differ(withFocus, without, near) ? near : undefined;
  if (!area && !differ(withFocus, without)) return look(false);
  // Far from the control it has to come and go twice. Something that blinks can match once.
  for (const focused of area ? [false, true] : [false, true, false, true]) {
    await (focused ? beside(() => __loupe.focusAgain()) : beside(() => __loupe.blur()));
    const now = await picture(page);
    const on = await focusIsOn();
    if (focused && on === "nothing") return look("cannot focus");
    if (on !== (focused ? "it" : "nothing")) return look("moves focus");
    if (differ(focused ? withFocus : without, now, area)) return look("changes");
  }
  return look(true);
}
