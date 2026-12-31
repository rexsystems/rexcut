import { splitKeys } from "./keyframes";
import { sliceSource, sourceAt, speedAt } from "./retime";
import type { Clip, ClipKind, Media, Project, TextStyle, Track, TrackKind, TransitionKind } from "../types";
import { uid } from "./time";

export const MIN_CLIP = 0.1;
export const IMAGE_DEFAULT = 5;
export const TEXT_DEFAULT = 3;

export function trackKindFor(kind: ClipKind): TrackKind {
  if (kind === "audio") return "audio";
  if (kind === "text") return "text";
  return "visual";
}

export function newTrack(kind: TrackKind, main = false): Track {
  return { id: uid("t"), kind, main, muted: false, hidden: false, clips: [] };
}

export function newProject(): Project {
  return {
    name: "Untitled project",
    width: 1920,
    height: 1080,
    fps: 30,
    background: "#000000",
    tracks: [newTrack("visual", true), newTrack("audio")],
  };
}

export const DEFAULT_TEXT: TextStyle = {
  content: "Your text",
  size: 96,
  color: "#ffffff",
  font: "system-ui",
  bold: true,
  italic: false,
  align: "center",
  stroke: 0,
  strokeColor: "#000000",
  background: null,
};

export function baseClip(kind: ClipKind, start: number, duration: number): Clip {
  return {
    id: uid("c"),
    kind,
    start,
    duration,
    inPoint: 0,
    speed: 1,
    volume: 1,
    opacity: 1,
    x: 0,
    y: 0,
    scale: 1,
    rotation: 0,
    flipH: false,
    brightness: 0,
    contrast: 1,
    saturation: 1,
    fadeIn: 0,
    fadeOut: 0,
  };
}

export function clipFromMedia(m: Media, start: number): Clip {
  const kind: ClipKind = m.kind === "image" ? "image" : m.kind === "audio" ? "audio" : "video";
  const dur = m.kind === "image" ? IMAGE_DEFAULT : Math.max(MIN_CLIP, m.duration);
  return { ...baseClip(kind, start, dur), mediaId: m.id };
}

export const clipEnd = (c: Clip) => c.start + c.duration;

export function projectDuration(p: Project): number {
  let end = 0;
  for (const t of p.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

export function findClip(p: Project, id: string): { track: Track; clip: Clip; index: number } | null {
  for (const track of p.tracks) {
    const index = track.clips.findIndex((c) => c.id === id);
    if (index >= 0) return { track, clip: track.clips[index], index };
  }
  return null;
}

/** Magnetic main track: clips keep their order and sit back to back starting at 0. */
export function packTrack(t: Track) {
  t.clips.sort((a, b) => a.start - b.start);
  let at = 0;
  for (const c of t.clips) {
    c.start = at;
    at += c.duration;
  }
}

export function sortTrack(t: Track) {
  t.clips.sort((a, b) => a.start - b.start);
}

/** Moves later clips on a free track right until nothing overlaps `fixed`. */
export function resolveOverlaps(t: Track, fixedId: string) {
  if (t.main) return packTrack(t);
  sortTrack(t);
  const fixed = t.clips.find((c) => c.id === fixedId);
  if (!fixed) return;
  let cursor = clipEnd(fixed);
  for (const c of t.clips) {
    if (c.id === fixedId || clipEnd(c) <= fixed.start) continue;
    if (c.start < cursor) c.start = cursor;
    cursor = clipEnd(c);
  }
  sortTrack(t);
}

/** Does [start, start+dur) collide with any clip on the track except `ignore`? */
export function collides(t: Track, start: number, dur: number, ignore?: string): boolean {
  return t.clips.some((c) => c.id !== ignore && start < clipEnd(c) - 1e-6 && start + dur > c.start + 1e-6);
}

/** Stills, titles and shapes have no footage to run out of, so they can be any length. */
export const isEndless = (c: Clip) => c.kind === "image" || c.kind === "text" || c.kind === "shape" || c.kind === "blur" || !!c.freeze;

/** Longest the clip may get given its source media length. */
export function maxDuration(c: Clip, m?: Media): number {
  if (isEndless(c) || !m) return 24 * 3600;
  if (c.ramp?.length) return Math.max(MIN_CLIP, c.duration + (m.duration - sourceAt(c, c.duration)) / speedAt(c, c.duration));
  return Math.max(MIN_CLIP, (m.duration - c.inPoint) / c.speed);
}

export function splitClip(c: Clip, at: number): [Clip, Clip] | null {
  const offset = at - c.start;
  if (offset < MIN_CLIP / 2 || c.duration - offset < MIN_CLIP / 2) return null;
  const left: Clip = { ...c, fadeOut: 0 };
  const right: Clip = {
    ...c,
    id: uid("c"),
    start: at,
    fadeIn: 0,
    ...(c.text ? { text: { ...c.text } } : {}),
    // The new cut between the halves starts plain.
    transition: undefined,
  };
  sliceSource(left, 0, offset);
  sliceSource(right, offset, c.duration);
  left.duration = offset;
  right.duration = c.duration - offset;
  // Movement carries on across the cut.
  if (c.keyframes) [left.keyframes, right.keyframes] = splitKeys(c, offset);
  // Caption words follow the cut: each half keeps the words spoken during it, and the words change to match.
  if (c.text && wordsMatch(c.text)) {
    const before = c.text.words.filter((w) => (w.start + w.end) / 2 < offset);
    const after = c.text.words.filter((w) => (w.start + w.end) / 2 >= offset).map((w) => ({ ...w, start: Math.max(0, w.start - offset), end: w.end - offset }));
    if (before.length && after.length) {
      left.text = { ...c.text, words: before, content: before.map((w) => w.text).join(" ") };
      right.text = { ...c.text, words: after, content: after.map((w) => w.text).join(" ") };
    }
  }
  return [left, right];
}

/** Caption word timings are only trusted while the words on screen are still the words that were spoken. */
export function wordsMatch(t: TextStyle): t is TextStyle & { words: NonNullable<TextStyle["words"]> } {
  if (!t.words?.length) return false;
  const shown = t.content.trim().split(/\s+/);
  return shown.length === t.words.length && t.words.every((w, i) => w.text === shown[i]);
}

/** Fade multiplier (0..1) at time `t` on the timeline. */
export function fadeAt(c: Clip, t: number): number {
  const local = t - c.start;
  let k = 1;
  if (c.fadeIn > 0) k = Math.min(k, local / c.fadeIn);
  if (c.fadeOut > 0) k = Math.min(k, (c.duration - local) / c.fadeOut);
  return Math.max(0, Math.min(1, k));
}

export function isVisual(c: Clip) {
  return c.kind !== "audio";
}

/** Fit the source inside the canvas (letterbox), the same rule export uses. */
export function containSize(sw: number, sh: number, w: number, h: number): [number, number] {
  if (!sw || !sh) return [w, h];
  const k = Math.min(w / sw, h / sh);
  return [sw * k, sh * k];
}

export const ASPECT_PRESETS: { label: string; w: number; h: number; hint: string }[] = [
  { label: "16:9", w: 1920, h: 1080, hint: "YouTube, landscape" },
  { label: "9:16", w: 1080, h: 1920, hint: "Shorts, Reels, TikTok" },
  { label: "1:1", w: 1080, h: 1080, hint: "Square posts" },
  { label: "4:5", w: 1080, h: 1350, hint: "Portrait feed posts" },
  { label: "4:3", w: 1440, h: 1080, hint: "Classic TV" },
  { label: "21:9", w: 2560, h: 1080, hint: "Cinematic" },
];

export const TRANSITIONS: { kind: TransitionKind; name: string }[] = [
  { kind: "dissolve", name: "Cross dissolve" },
  { kind: "dipBlack", name: "Fade to black" },
  { kind: "dipWhite", name: "Fade to white" },
  { kind: "wipeLeft", name: "Wipe left" },
  { kind: "wipeRight", name: "Wipe right" },
  { kind: "wipeUp", name: "Wipe up" },
  { kind: "wipeDown", name: "Wipe down" },
  { kind: "pushLeft", name: "Push left" },
  { kind: "pushRight", name: "Push right" },
];

export const TRANSITION_DEFAULT = 0.6;
export const TRANSITION_MAX = 3;

/** Dips go through a colour and need no extra footage; every other kind overlaps both clips around the cut. */
export const overlaps = (k: TransitionKind) => k !== "dipBlack" && k !== "dipWhite";

/** Wipes and pushes ease in and out; dissolves and dips are linear. */
export const eased = (k: TransitionKind) => k.startsWith("wipe") || k.startsWith("push");

export interface Cut {
  kind: TransitionKind;
  /** Time of the cut on the timeline. */
  at: number;
  /** Effective length: never longer than either clip, so neighbouring transitions cannot overlap. */
  duration: number;
}

/** The transition into main-track clip `i`, if it has one that can play. */
export function cutBefore(track: Track, i: number): Cut | null {
  const b = track.clips[i];
  const a = track.clips[i - 1];
  if (!track.main || !a || !b?.transition) return null;
  const d = Math.min(b.transition.duration, a.duration, b.duration, TRANSITION_MAX);
  if (d < 0.04) return null;
  return { kind: b.transition.kind, at: b.start, duration: d };
}

/** Transition progress 0..1 at timeline time t, eased the same way in the preview and the export. */
export function cutProgress(c: Cut, t: number): number {
  const p = Math.max(0, Math.min(1, (t - (c.at - c.duration / 2)) / c.duration));
  return eased(c.kind) ? p * p * (3 - 2 * p) : p;
}

/** How far a main-track clip shows before its start and after its end because of overlapping transitions. */
export function clipHandles(track: Track, i: number): { lead: number; tail: number } {
  const into = cutBefore(track, i);
  const out = cutBefore(track, i + 1);
  return { lead: into && overlaps(into.kind) ? into.duration / 2 : 0, tail: out && overlaps(out.kind) ? out.duration / 2 : 0 };
}
