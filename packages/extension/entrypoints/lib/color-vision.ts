import { CVD_MATRICES, svgColorMatrix, VISION_FILTER_ID, type CvdType } from "@loupe/engine";

const SVG = "http://www.w3.org/2000/svg";
let before: string | null = null;

// Show the page as someone with color blindness sees it, or as normal again. The filter goes on the
// root element, because anywhere else it leaves out the page's background and moves fixed elements.
export function simulate(kind: string): void {
  const root = document.documentElement;
  const type = Object.hasOwn(CVD_MATRICES, kind) ? (kind as CvdType) : null;
  document.getElementById(VISION_FILTER_ID)?.closest("svg")?.remove();
  if (!type) {
    if (before !== null) root.style.filter = before;
    before = null;
    return;
  }
  before ??= root.style.filter;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;";
  const filter = document.createElementNS(SVG, "filter");
  filter.id = VISION_FILTER_ID;
  filter.setAttribute("color-interpolation-filters", "sRGB");
  const matrix = document.createElementNS(SVG, "feColorMatrix");
  matrix.setAttribute("values", svgColorMatrix(type));
  filter.append(matrix);
  svg.append(filter);
  root.append(svg);
  root.style.filter = `url(#${VISION_FILTER_ID})`;
}
