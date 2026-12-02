import type { Clip } from "../types";

export interface FilterPreset {
  id: string;
  name: string;
  brightness: number;
  contrast: number;
  saturation: number;
}

/** Built only from brightness, contrast and saturation, so the export renders exactly what the preview shows. */
export const FILTERS: FilterPreset[] = [
  { id: "none", name: "Original", brightness: 0, contrast: 1, saturation: 1 },
  { id: "vivid", name: "Vivid", brightness: 0.02, contrast: 1.1, saturation: 1.45 },
  { id: "punch", name: "Punch", brightness: -0.02, contrast: 1.3, saturation: 1.2 },
  { id: "bright", name: "Bright", brightness: 0.12, contrast: 1.05, saturation: 1.1 },
  { id: "soft", name: "Soft", brightness: 0.05, contrast: 0.85, saturation: 0.9 },
  { id: "faded", name: "Faded", brightness: 0.08, contrast: 0.75, saturation: 0.65 },
  { id: "moody", name: "Moody", brightness: -0.08, contrast: 1.15, saturation: 0.75 },
  { id: "mono", name: "Mono", brightness: 0, contrast: 1, saturation: 0 },
  { id: "noir", name: "Noir", brightness: -0.04, contrast: 1.4, saturation: 0 },
];

/** Same mapping as the preview renderer, for CSS thumbnails. */
export function cssFilter(f: { brightness: number; contrast: number; saturation: number }) {
  return `brightness(${1 + f.brightness}) contrast(${f.contrast}) saturate(${f.saturation})`;
}

export function activeFilter(c: Clip): FilterPreset | undefined {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-3;
  return FILTERS.find((f) => near(f.brightness, c.brightness) && near(f.contrast, c.contrast) && near(f.saturation, c.saturation));
}
