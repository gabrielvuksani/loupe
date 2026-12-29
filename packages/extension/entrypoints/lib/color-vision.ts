import { CVD_MATRICES, svgColorMatrix, type CvdType } from "@loupe/engine";

const SVG = "http://www.w3.org/2000/svg";
const ID = "loupe-color-vision";
let before: string | null = null;

// Show the page as someone with color blindness sees it, or as normal again. The filter has to be
// in the page itself. loupe's own drawing is outside <body> and keeps its colors.
export function simulate(kind: string): void {
  const type = Object.hasOwn(CVD_MATRICES, kind) ? (kind as CvdType) : null;
  document.getElementById(ID)?.closest("svg")?.remove();
  if (!type) {
    if (before !== null) document.body.style.filter = before;
    before = null;
    return;
  }
  before ??= document.body.style.filter;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.style.cssText = "position:absolute;width:0;height:0;";
  const filter = document.createElementNS(SVG, "filter");
  filter.id = ID;
  filter.setAttribute("color-interpolation-filters", "sRGB");
  const matrix = document.createElementNS(SVG, "feColorMatrix");
  matrix.setAttribute("values", svgColorMatrix(type));
  filter.append(matrix);
  svg.append(filter);
  document.documentElement.append(svg);
  document.body.style.filter = `url(#${ID})`;
}
