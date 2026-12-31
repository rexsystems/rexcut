import type { Project } from "../types";

/** Hue in degrees, saturation and value from 0 to 1. */
export interface Hsv {
  h: number;
  s: number;
  v: number;
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0");

/** Any color the project stores (#rrggbb or rgb/rgba) as #rrggbb. */
export function toHex(c: string): string {
  if (/^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
  const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  return m ? `#${hex2(+m[1])}${hex2(+m[2])}${hex2(+m[3])}` : "#000000";
}

/** What someone typed or pasted: with or without #, three digits or six. Null when it is not a color. */
export function parseHex(text: string): string | null {
  const t = text.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{6}$/.test(t)) return `#${t}`;
  if (/^[0-9a-f]{3}$/.test(t)) return `#${[...t].map((d) => d + d).join("")}`;
  return null;
}

export function hexToHsv(hex: string): Hsv {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const v = Math.max(r, g, b);
  const d = v - Math.min(r, g, b);
  const h = d === 0 ? 0 : v === r ? ((g - b) / d + 6) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s: v === 0 ? 0 : d / v, v };
}

export function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return `#${hex2(f(5))}${hex2(f(3))}${hex2(f(1))}`;
}

/** Colors already on the canvas, so a new title can match the ones before it. */
export function projectColors(p: Project): string[] {
  const seen = new Set<string>();
  for (const t of p.tracks)
    for (const c of t.clips) {
      if (!c.text) continue;
      seen.add(toHex(c.text.color));
      if (c.text.stroke) seen.add(toHex(c.text.strokeColor));
      if (c.text.background) seen.add(toHex(c.text.background));
    }
  seen.add(toHex(p.background));
  return [...seen].slice(0, 8);
}
