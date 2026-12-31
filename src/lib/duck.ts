/** Loudness over time worked out from the waveforms: lowering music under a voice, and the level meter. */
import type { Clip, Media, Project, Track } from "../types";
import { audible } from "./edit";
import { sourceAt } from "./retime";
import { fadeAt, projectDuration } from "./timeline";

export type MediaMap = Record<string, Media | undefined>;

const STEP = 0.02;
/** About -28 dB: quieter than speech, louder than room noise. */
const OPEN = 0.04;
/** Music under a voice is lowered to this much of its volume, about -12 dB. */
export const DUCKED = 0.25;
const ATTACK = 0.25;
const HOLD = 0.35;
const RELEASE = 0.7;

/** Peak of a clip at `t` seconds on the timeline, 0 to 1 at normal volume, with its volume and fades. */
export function peakAt(c: Clip, m: Media | undefined, t: number): number {
  const w = m?.waveform;
  if (!w || c.freeze || t < c.start || t >= c.start + c.duration) return 0;
  // Stored peaks are square roots.
  const v = (w.peaks[Math.floor(sourceAt(c, t - c.start) * w.peaksPerSecond)] ?? 0) / 255;
  return v * v * c.volume * fadeAt(c, t);
}

const sounding = (p: Project, t: Track) => audible(p, t) && t.clips.some((c) => (c.kind === "video" || c.kind === "audio") && c.volume > 0);

let memo: { project: Project; media: MediaMap; gains: Float32Array | null } | null = null;

/** Volume of ducked tracks every STEP seconds, or null when nothing ducks. */
function gainsOf(p: Project, media: MediaMap): Float32Array | null {
  if (memo?.project === p && memo.media === media) return memo.gains;
  let gains: Float32Array | null = null;
  if (p.tracks.some((t) => t.duck && sounding(p, t))) {
    const over = p.tracks.filter((t) => !t.duck && sounding(p, t));
    const n = Math.ceil(projectDuration(p) / STEP) + 1;
    const loud = new Uint8Array(n);
    for (const t of over)
      for (const c of t.clips) {
        const m = c.mediaId ? media[c.mediaId] : undefined;
        if (!m?.waveform) continue;
        for (let i = Math.max(0, Math.floor(c.start / STEP)); i < n && i * STEP < c.start + c.duration; i++) if (peakAt(c, m, i * STEP) > OPEN) loud[i] = 1;
      }
    gains = new Float32Array(n).fill(1);
    // Forwards: stay low for a moment after the voice stops, then come back up slowly.
    let g = 1;
    let quiet = Infinity;
    for (let i = 0; i < n; i++) {
      quiet = loud[i] ? 0 : quiet + STEP;
      g = quiet < HOLD ? DUCKED : Math.min(1, g + ((1 - DUCKED) * STEP) / RELEASE);
      gains[i] = g;
    }
    // Backwards: go down just before the voice starts, so its first word is clear.
    for (let i = n - 2; i >= 0; i--) gains[i] = Math.min(gains[i], gains[i + 1] + ((1 - DUCKED) * STEP) / ATTACK);
  }
  memo = { project: p, media, gains };
  return gains;
}

/** How loud a ducked track plays at `t`, 0 to 1. */
export function duckGain(p: Project, media: MediaMap, track: Track, t: number): number {
  if (!track.duck) return 1;
  const g = gainsOf(p, media);
  return g ? g[Math.max(0, Math.min(g.length - 1, Math.round(t / STEP)))] : 1;
}

/** The volume changes of one clip on a ducked track, as [seconds from its start, gain], for the exporter. */
export function duckSteps(p: Project, media: MediaMap, track: Track, c: Clip): [number, number][] {
  if (!track.duck) return [];
  const out: [number, number][] = [];
  let last = -1;
  for (let t = 0; t < c.duration; t += STEP) {
    const g = duckGain(p, media, track, c.start + t);
    if (Math.abs(g - last) > 0.008) {
      out.push([+t.toFixed(3), +g.toFixed(3)]);
      last = g;
    }
  }
  return out.length === 1 && out[0][1] === 1 ? [] : out;
}

/** Estimated peak of the whole mix at `t`, where 1 is as loud as a file can hold. */
export function mixPeak(p: Project, media: MediaMap, t: number): number {
  let sum = 0;
  for (const track of p.tracks) {
    if (!audible(p, track)) continue;
    const g = duckGain(p, media, track, t);
    for (const c of track.clips) if (t >= c.start && t < c.start + c.duration) sum += peakAt(c, c.mediaId ? media[c.mediaId] : undefined, t) * g;
  }
  return sum;
}
