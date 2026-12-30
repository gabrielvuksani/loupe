// Pure crop geometry for the element screenshot. DOM-free so it is unit-testable
// without a canvas: the content script keeps drawImage/toDataURL, this owns the math.

import type { Area } from "./area";

export interface CropInput {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CropImage {
  width: number;
  height: number;
}

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

// Scale the element rect to device pixels, pad it, clamp the origin at 0, and
// clamp the size to what remains inside the captured image from that origin.
// Whole pixels, because at a part of one the picture would be blurred.
export function cropRect(rect: CropInput, dpr: number, img: CropImage, pad: number): CropRect {
  const sx = Math.max(0, Math.floor((rect.left - pad) * dpr));
  const sy = Math.max(0, Math.floor((rect.top - pad) * dpr));
  const sw = Math.min(img.width, Math.ceil((rect.left + rect.width + pad) * dpr)) - sx;
  const sh = Math.min(img.height, Math.ceil((rect.top + rect.height + pad) * dpr)) - sy;
  return { sx, sy, sw, sh };
}

// Whether a picture is of the whole window at this scale. When it is not, as with a phone that the developer
// tools pretend to be, nobody can say where in it anything is.
export const isOfWindow = (img: CropImage, view: CropImage, dpr: number): boolean => Math.abs(img.width - view.width * dpr) <= 2 * dpr && Math.abs(img.height - view.height * dpr) <= 2 * dpr;

// Where a box in the window is in such a picture, in whole pixels, and never smaller than the box.
export function boxInCrop({ left, top, right, bottom }: Area, dpr: number, { sx, sy }: CropRect): CropInput {
  const [x, y] = [Math.floor(left * dpr), Math.floor(top * dpr)];
  return { left: x - sx, top: y - sy, width: Math.ceil(right * dpr) - x, height: Math.ceil(bottom * dpr) - y };
}
