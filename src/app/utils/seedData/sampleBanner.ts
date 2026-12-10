import { TRgb, encodeRgbPng } from "./sampleDocument";

/*
 * Plain branded banner backgrounds for the demo CMS (no text: the banner
 * title and button are drawn by the website on top of the image).
 * A diagonal gradient between two colours with soft "road line" stripes.
 */

const mix = (from: TRgb, to: TRgb, t: number): TRgb => [
  Math.round(from[0] + (to[0] - from[0]) * t),
  Math.round(from[1] + (to[1] - from[1]) * t),
  Math.round(from[2] + (to[2] - from[2]) * t),
];

export const createSampleBannerPng = (
  from: TRgb,
  to: TRgb,
  width = 1600,
  height = 600,
) =>
  encodeRgbPng(width, height, (x, y) => {
    const t = (x / width) * 0.7 + (y / height) * 0.3;
    const base = mix(from, to, t);
    // faint diagonal stripes on the right third
    const stripe = x > width * 0.62 && (x + y * 2) % 140 < 18;
    return stripe ? mix(base, [255, 255, 255], 0.12) : base;
  });
