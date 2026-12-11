import type { Clip, KeyEase, KeyProp, Keyframe } from "../types";

export const KEY_PROPS: KeyProp[] = ["x", "y", "scale", "rotation", "opacity"];

export const EASES: { id: KeyEase; name: string }[] = [
  { id: "smooth", name: "Smooth" },
  { id: "linear", name: "Linear" },
  { id: "hold", name: "Hold" },
];

/** Two keyframes closer than this are the same keyframe (about one frame at 60 fps). */
export const KEY_SNAP = 1 / 60;

const shape = (e: KeyEase | undefined, p: number) => (e === "hold" ? (p >= 1 ? 1 : 0) : e === "linear" ? p : p * p * (3 - 2 * p));

/**
 * Value of a keyframed property at `t` seconds from the clip start. Written as a sum over the
 * segments so that the FFmpeg exporter can build the very same expression (see export.rs).
 */
export function valueAt(keys: Keyframe[], t: number): number {
  let v = keys[0].v;
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    const span = b.t - a.t;
    const p = span <= 1e-9 ? (t >= b.t ? 1 : 0) : Math.min(1, Math.max(0, (t - a.t) / span));
    v += (b.v - a.v) * shape(a.ease ?? "smooth", p);
  }
  return v;
}

export function keysOf(c: Clip, prop: KeyProp): Keyframe[] | undefined {
  const k = c.keyframes?.[prop];
  return k && k.length ? k : undefined;
}

export function isAnimated(c: Clip): boolean {
  return KEY_PROPS.some((p) => keysOf(c, p));
}

/** The value a property has at timeline time `time`. */
export function propAt(c: Clip, prop: KeyProp, time: number): number {
  const k = keysOf(c, prop);
  return k ? valueAt(k, time - c.start) : c[prop];
}

/** The clip with its animated properties resolved at timeline time `time`. Returns the clip itself when nothing moves. */
export function animated(c: Clip, time: number): Clip {
  if (!c.keyframes) return c;
  let out: Clip | null = null;
  for (const p of KEY_PROPS) {
    const k = keysOf(c, p);
    if (!k) continue;
    out ??= { ...c };
    out[p] = valueAt(k, time - c.start);
  }
  return out ?? c;
}

/** Index of the keyframe at local time `t`, or -1. */
export function keyIndex(keys: Keyframe[] | undefined, t: number): number {
  return keys ? keys.findIndex((k) => Math.abs(k.t - t) < KEY_SNAP) : -1;
}

/** Sets a value at timeline time `time`: on the keyframe there (made if needed) when the property is animated, otherwise on the clip. */
export function setPropAt(c: Clip, prop: KeyProp, time: number, v: number) {
  const k = keysOf(c, prop);
  if (!k) {
    c[prop] = v;
    return;
  }
  const t = time - c.start;
  const i = keyIndex(k, t);
  if (i >= 0) k[i].v = v;
  else insertKey(k, { t, v, ease: easeAround(k, t) });
}

function easeAround(k: Keyframe[], t: number): KeyEase {
  const before = [...k].reverse().find((x) => x.t < t);
  return before?.ease ?? k[0]?.ease ?? "smooth";
}

function insertKey(k: Keyframe[], key: Keyframe) {
  const at = k.findIndex((x) => x.t > key.t);
  if (at < 0) k.push(key);
  else k.splice(at, 0, key);
}

/** Adds a keyframe with the current value at the playhead, or removes the one that is there. */
export function toggleKey(c: Clip, prop: KeyProp, time: number) {
  const t = time - c.start;
  const value = propAt(c, prop, time);
  const keys = (c.keyframes ??= {});
  const k = (keys[prop] ??= []);
  const i = keyIndex(k, t);
  if (i >= 0) {
    k.splice(i, 1);
    // The last keyframe gone: the property keeps the value it had there.
    if (!k.length) {
      c[prop] = value;
      delete keys[prop];
    }
  } else {
    if (!k.length) c[prop] = value;
    insertKey(k, { t, v: value, ease: easeAround(k, t) });
  }
  if (!Object.keys(keys).length) delete c.keyframes;
}

/** Stops animating a property; it keeps the value it has at the playhead. */
export function clearKeys(c: Clip, prop: KeyProp, time: number) {
  if (!keysOf(c, prop)) return;
  c[prop] = propAt(c, prop, time);
  delete c.keyframes![prop];
  if (!Object.keys(c.keyframes!).length) delete c.keyframes;
}

/** Sorted keyframe times of the clip (seconds from its start), all properties together. */
export function keyTimes(c: Clip): number[] {
  const out: number[] = [];
  for (const p of KEY_PROPS)
    for (const k of keysOf(c, p) ?? []) if (!out.some((t) => Math.abs(t - k.t) < KEY_SNAP)) out.push(k.t);
  return out.sort((a, b) => a - b);
}

/** Moves every keyframe by `dt` seconds, e.g. after the clip's start was trimmed, so the motion stays on the same footage. */
export function shiftKeys(c: Clip, dt: number) {
  if (!c.keyframes || Math.abs(dt) < 1e-9) return;
  for (const p of KEY_PROPS) for (const k of c.keyframes[p] ?? []) k.t += dt;
}

/** A copy of a clip's keyframes moved by `dt` seconds. */
export function shiftedKeys(kf: Clip["keyframes"], dt: number): Clip["keyframes"] {
  if (!kf) return kf;
  const out: NonNullable<Clip["keyframes"]> = {};
  for (const p of KEY_PROPS) if (kf[p]) out[p] = kf[p]!.map((k) => ({ ...k, t: k.t + dt }));
  return out;
}

/** Splits the motion of a clip cut at `at` seconds from its start, so both halves keep moving as before. */
export function splitKeys(c: Clip, at: number): [Clip["keyframes"], Clip["keyframes"]] {
  if (!c.keyframes) return [undefined, undefined];
  const left: NonNullable<Clip["keyframes"]> = {};
  const right: NonNullable<Clip["keyframes"]> = {};
  for (const p of KEY_PROPS) {
    const k = keysOf(c, p);
    if (!k) continue;
    const v = valueAt(k, at);
    const ease = easeAround(k, at);
    left[p] = [...k.filter((x) => x.t < at - KEY_SNAP).map((x) => ({ ...x })), { t: at, v, ease }];
    right[p] = [{ t: 0, v, ease }, ...k.filter((x) => x.t > at + KEY_SNAP).map((x) => ({ ...x, t: x.t - at }))];
  }
  return [left, right];
}

/** Largest scale the clip reaches, so the exporter can render it sharp. */
export function maxScale(c: Clip): number {
  const k = keysOf(c, "scale");
  return k ? Math.max(...k.map((x) => x.v)) : c.scale;
}
