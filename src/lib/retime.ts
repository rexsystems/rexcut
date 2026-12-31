/**
 * Which moment of the footage a clip shows at each moment of the timeline. Constant speed, speed ramps and
 * freeze frames all go through here, so the preview, the export and the timeline agree.
 */
import type { Clip } from "../types";

/** Parts a ramp is made of. The export plays each part at its own constant speed. */
export const RAMP_STEPS = 16;

export interface Part {
  /** Seconds from the start of the clip. */
  at: number;
  duration: number;
  inPoint: number;
  speed: number;
}

/** The clip as stretches of constant speed, in order. */
export function partsOf(c: Clip): Part[] {
  if (!c.ramp?.length || c.freeze) return [{ at: 0, duration: c.duration, inPoint: c.inPoint, speed: c.speed }];
  const n = c.ramp.length;
  const mean = c.ramp.reduce((a, b) => a + b, 0) / n;
  const d = c.duration / n;
  let inPoint = c.inPoint;
  return c.ramp.map((r, i) => {
    const speed = (c.speed * r) / mean;
    const part = { at: i * d, duration: d, inPoint, speed };
    inPoint += d * speed;
    return part;
  });
}

function partAt(c: Clip, local: number): Part {
  const parts = partsOf(c);
  return parts[Math.max(0, Math.min(parts.length - 1, Math.floor((local / c.duration) * parts.length)))];
}

/** Source time shown `local` seconds into the clip. Outside the clip it carries on at the speed of the nearest end. */
export function sourceAt(c: Clip, local: number): number {
  if (c.freeze) return c.inPoint;
  if (!c.ramp?.length) return c.inPoint + local * c.speed;
  const p = partAt(c, local);
  return p.inPoint + (local - p.at) * p.speed;
}

export function speedAt(c: Clip, local: number): number {
  return c.ramp?.length ? partAt(c, local).speed : c.speed;
}

/** Changes the clip to show what it showed from `a` to `b` seconds. Its place on the timeline and `duration` are the caller's. */
export function sliceSource(c: Clip, a: number, b: number) {
  if (c.freeze) return;
  if (!c.ramp?.length) {
    c.inPoint = Math.max(0, c.inPoint + a * c.speed);
    return;
  }
  const old: Clip = { ...c };
  const at = (i: number) => sourceAt(old, a + ((b - a) * i) / RAMP_STEPS);
  c.inPoint = Math.max(0, at(0));
  c.speed = (at(RAMP_STEPS) - at(0)) / Math.max(1e-6, b - a);
  c.ramp = Array.from({ length: RAMP_STEPS }, (_, i) => Math.max(1e-3, (at(i + 1) - at(i)) / ((b - a) / RAMP_STEPS) / c.speed));
}

/** Moves the end of the clip, keeping the footage before it where it is. */
export function setEnd(c: Clip, duration: number) {
  if (c.ramp?.length) sliceSource(c, 0, duration);
  c.duration = duration;
}

export interface RampPreset {
  id: string;
  name: string;
  hint: string;
  /** Relative speed at `p` from 0 to 1 through the clip. */
  shape: (p: number) => number;
}

const smooth = (p: number) => p * p * (3 - 2 * p);
/** 1 in the middle of the clip, 0 at its ends. */
const middle = (p: number) => smooth(Math.max(0, 1 - Math.abs(p * 2 - 1) * 1.6));

export const RAMPS: RampPreset[] = [
  { id: "up", name: "Speed up", hint: "Starts slow and gets faster", shape: (p) => 0.4 + 2.6 * smooth(p) },
  { id: "down", name: "Slow down", hint: "Starts fast and gets slower", shape: (p) => 3 - 2.6 * smooth(p) },
  { id: "bullet", name: "Slow middle", hint: "Fast, slow for the key moment, fast again", shape: (p) => 2.4 - 2.05 * middle(p) },
  { id: "burst", name: "Fast middle", hint: "Rushes through the middle", shape: (p) => 0.6 + 3.4 * middle(p) },
];

export const rampValues = (r: RampPreset): number[] => {
  const v = Array.from({ length: RAMP_STEPS }, (_, i) => r.shape((i + 0.5) / RAMP_STEPS));
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return v.map((x) => +(x / mean).toFixed(4));
};

/** The preset the clip's ramp was made from, if it was not cut since. */
export const activeRamp = (c: Clip): RampPreset | undefined => RAMPS.find((r) => c.ramp?.length === RAMP_STEPS && rampValues(r).every((v, i) => Math.abs(v - c.ramp![i]) < 2e-3));
