import type { Page } from "playwright";
import type { FocusProbe } from "@loupe/engine";
import type { Beside } from "./browser";
import { visualDelta } from "./visual-delta";

const MAX_CONTROLS = 20;
const MARGIN = 40; // Room for a ring on a wrapper, or a hidden input's visible label.
const MIN_PIXELS = 10;

// Press Tab through the page like a keyboard user. At each stop, compare a picture with focus to
// one without. Any visible change counts, whichever style or element makes it.
export async function probeFocus(page: Page, beside: Beside): Promise<{ probes: FocusProbe[]; limited: boolean }> {
  const probes: FocusProbe[] = [];
  const seen = new Set<string>();
  const { width, height } = page.viewportSize()!;
  // Frames can hold focus for a few presses, so allow more presses than controls.
  for (let presses = 0; presses < MAX_CONTROLS * 3; presses++) {
    await page.keyboard.press("Tab");
    const at = await beside(() => __loupe.focused());
    if (!at) break;
    if (at.label.startsWith("iframe")) continue;
    if (seen.has(at.selector)) break;
    if (probes.length === MAX_CONTROLS) return { probes, limited: true };
    seen.add(at.selector);

    // A text field shows a blinking cursor, which WCAG accepts.
    let changed = at.typing;
    if (!changed) {
      const left = Math.max(0, at.box.x - MARGIN);
      const top = Math.max(0, at.box.y - MARGIN);
      const right = Math.min(width, at.box.x + at.box.width + MARGIN);
      const bottom = Math.min(height, at.box.y + at.box.height + MARGIN);
      const clip = right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : { x: 0, y: 0, width, height };
      const picture = (): Promise<Buffer> => page.screenshot({ clip, animations: "disabled" });
      const withFocus = await picture();
      await beside(() => __loupe.blur());
      changed = visualDelta(await picture(), withFocus).changedPixels >= MIN_PIXELS;
    }
    probes.push({ selector: at.selector, label: at.label, changed });
  }
  return { probes, limited: false };
}
