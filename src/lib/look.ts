/**
 * Color correction, user LUTs and green screen as one 3D lookup table. The preview samples the table on the GPU and
 * the exporter hands the same table to FFmpeg, so both show the same picture.
 */
import type { ChromaKey, Clip } from "../types";

/** Points along each side of the table. */
export const LUT_SIZE = 33;

export interface UserLut {
  size: number;
  /** r, g, b for every point, red changing fastest, as in a .cube file. */
  data: Float32Array;
}

export interface Look {
  /** Same for clips that look the same, so tables are shared. */
  id: string;
  /** r, g, b, a for every point, red changing fastest. Alpha is what the green screen keeps. */
  table: Float32Array;
  keyed: boolean;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const near = (a: number | undefined, b: number) => Math.abs((a ?? b) - b) < 1e-3;

export function hasLook(c: Clip): boolean {
  return !(near(c.brightness, 0) && near(c.contrast, 1) && near(c.saturation, 1) && near(c.temperature, 0) && near(c.tint, 0) && near(c.shadows, 0) && near(c.highlights, 0)) || !!c.key || !!(c.lut && c.lut.amount > 0);
}

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const chroma = (r: number, g: number, b: number): [number, number] => {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  return [(b - y) * 0.564, (r - y) * 0.713];
};

/** How much of a color stays with the green screen on, 0 to 1. */
export function keyAlpha(k: ChromaKey, r: number, g: number, b: number): number {
  const [cb, cr] = chroma(r, g, b);
  const [kb, kr] = chroma(...hexRgb(k.color));
  const d = Math.hypot(cb - kb, cr - kr);
  const from = k.range * 0.5;
  return clamp01((d - from) / Math.max(0.03, k.soft * 0.4));
}

/** Takes the screen's tint off edges and reflections by holding its channel down to the other two. */
function despill(k: ChromaKey, c: [number, number, number]) {
  const key = hexRgb(k.color);
  const ch = key.indexOf(Math.max(...key));
  const limit = (c[(ch + 1) % 3] + c[(ch + 2) % 3]) / 2;
  if (c[ch] > limit) c[ch] -= (c[ch] - limit) * k.spill;
}

export function sampleLut(l: UserLut, r: number, g: number, b: number): [number, number, number] {
  const n = l.size;
  const p = [r, g, b].map((v) => clamp01(v) * (n - 1));
  const lo = p.map((v) => Math.min(n - 2, Math.floor(v)));
  const f = p.map((v, i) => v - lo[i]);
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const o = [i & 1, (i >> 1) & 1, (i >> 2) & 1];
    const w = o.reduce((a, bit, j) => a * (bit ? f[j] : 1 - f[j]), 1);
    if (!w) continue;
    const at = (lo[0] + o[0] + n * (lo[1] + o[1] + n * (lo[2] + o[2]))) * 3;
    for (let j = 0; j < 3; j++) out[j] += l.data[at + j] * w;
  }
  return out;
}

/** The graded color of one pixel. */
export function grade(c: Clip, lut: UserLut | undefined, r: number, g: number, b: number): [number, number, number] {
  const v: [number, number, number] = [r, g, b];
  if (c.key) despill(c.key, v);
  const t = c.temperature ?? 0;
  const tint = c.tint ?? 0;
  if (t || tint) {
    const before = luma(...v);
    v[0] *= 1 + 0.25 * t + 0.08 * tint;
    v[1] *= 1 - 0.16 * tint;
    v[2] *= 1 - 0.25 * t + 0.08 * tint;
    // White balance changes the color, not how bright the picture is.
    const after = luma(...v);
    if (after > 1e-6) for (let i = 0; i < 3; i++) v[i] *= before / after;
  }
  const sh = c.shadows ?? 0;
  const hi = c.highlights ?? 0;
  if (sh || hi) {
    const y = clamp01(luma(...v));
    const lift = 6.75 * 0.22 * (sh * y * (1 - y) ** 2 + hi * y ** 2 * (1 - y));
    const k = y > 1e-6 ? (y + lift) / y : 1;
    for (let i = 0; i < 3; i++) v[i] *= k;
  }
  for (let i = 0; i < 3; i++) v[i] = (v[i] - 0.5) * c.contrast + 0.5 + c.brightness;
  const y = luma(...v);
  for (let i = 0; i < 3; i++) v[i] = clamp01(y + (v[i] - y) * c.saturation);
  if (lut && c.lut) {
    const m = sampleLut(lut, ...v);
    for (let i = 0; i < 3; i++) v[i] = clamp01(v[i] + (m[i] - v[i]) * c.lut.amount);
  }
  return v;
}

const cache = new Map<string, Look>();

/** The table for a clip, or null when its picture is left as it is. */
export function lookOf(c: Clip, luts: Record<string, UserLut | undefined>): Look | null {
  if (!hasLook(c)) return null;
  const lut = c.lut ? luts[c.lut.id] : undefined;
  const id = JSON.stringify([c.brightness, c.contrast, c.saturation, c.temperature ?? 0, c.tint ?? 0, c.shadows ?? 0, c.highlights ?? 0, c.key ?? 0, lut ? [c.lut!.id, c.lut!.amount] : 0]);
  let look = cache.get(id);
  if (look) return look;
  const n = LUT_SIZE;
  const table = new Float32Array(n * n * n * 4);
  let i = 0;
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const at = [r / (n - 1), g / (n - 1), b / (n - 1)] as const;
        table.set(grade(c, lut, ...at), i);
        table[i + 3] = c.key ? keyAlpha(c.key, ...at) : 1;
        i += 4;
      }
  look = { id, table, keyed: !!c.key };
  // Dragging a slider makes a new table on every step; only the latest ones are worth keeping.
  if (cache.size > 48) cache.delete(cache.keys().next().value!);
  cache.set(id, look);
  return look;
}

/** The table as a .cube file for FFmpeg: the colors, or the green screen's alpha as a grey picture. */
export function toCube(look: Look, part: "color" | "alpha"): string {
  const out = [`LUT_3D_SIZE ${LUT_SIZE}`];
  for (let i = 0; i < look.table.length; i += 4) {
    const a = look.table[i + 3].toFixed(5);
    out.push(part === "alpha" ? `${a} ${a} ${a}` : `${look.table[i].toFixed(5)} ${look.table[i + 1].toFixed(5)} ${look.table[i + 2].toFixed(5)}`);
  }
  return out.join("\n") + "\n";
}

/** Reads a .cube file. Throws with a reason people can act on. */
export function parseCube(text: string): UserLut {
  let size = 0;
  let min = [0, 0, 0];
  let max = [1, 1, 1];
  const data: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [head, ...rest] = line.split(/\s+/);
    if (head === "LUT_3D_SIZE") size = parseInt(rest[0], 10);
    else if (head === "LUT_1D_SIZE") throw new Error("this is a 1D LUT, RexCut needs a 3D one");
    else if (head === "DOMAIN_MIN") min = rest.map(Number);
    else if (head === "DOMAIN_MAX") max = rest.map(Number);
    else if (/^[-+.\d]/.test(head)) data.push(Number(head), Number(rest[0]), Number(rest[1]));
  }
  if (!(size >= 2 && size <= 129)) throw new Error("this is not a 3D LUT in .cube format");
  if (data.length !== size ** 3 * 3 || data.some((v) => !Number.isFinite(v))) throw new Error("the LUT file is damaged or incomplete");
  if (min.some((v) => Math.abs(v) > 1e-3) || max.some((v) => Math.abs(v - 1) > 1e-3)) throw new Error("only LUTs with an input range of 0 to 1 are supported");
  return { size, data: Float32Array.from(data) };
}
