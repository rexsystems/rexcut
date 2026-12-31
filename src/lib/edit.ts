/**
 * Timeline edits that work on a plain project, with no store or DOM, so each one can be tested on its own.
 * Every function changes the project it is given; the store hands them a copy and keeps the old one for undo.
 */
import type { Clip, Marker, Media, Project, Range, Track, TrackKind } from "../types";
import { MIN_CLIP, clipEnd, collides, findClip, maxDuration, newTrack, packTrack, resolveOverlaps, sortTrack, splitClip, trackKindFor } from "./timeline";
import { KEY_PROPS, propAt, shiftKeys } from "./keyframes";
import { setEnd, sliceSource, speedAt } from "./retime";
import { clamp, uid } from "./time";

export type MediaMap = Record<string, Media | undefined>;

const EPS = 1e-6;
/** Two clip edges closer than this count as touching (an edit point). */
export const TOUCH = 1e-3;

const mediaOf = (c: Clip, media: MediaMap) => (c.mediaId ? media[c.mediaId] : undefined);
const hasSource = (c: Clip) => (c.kind === "video" || c.kind === "audio") && !c.freeze;

export const MARKER_COLORS = ["#ffb020", "#3fb6ff", "#4cd07d", "#ff5d73", "#b98cff", "#f2f2f2"];
export const CLIP_COLORS = ["#4f8cff", "#2fbf9f", "#e0a030", "#e05d5d", "#b06ee0", "#e06ab0", "#7a8699"];

/* ------------------------------------------------------------------ basics */

/** Moves the start of a clip by `dt` seconds, cutting into (dt > 0) or bringing back (dt < 0) its source. */
export function trimStartBy(c: Clip, dt: number) {
  if (hasSource(c)) sliceSource(c, dt, c.duration);
  c.start += dt;
  c.duration -= dt;
  shiftKeys(c, -dt);
  if (c.text?.words) c.text = { ...c.text, words: c.text.words.map((w) => ({ ...w, start: w.start - dt, end: w.end - dt })) };
  clampFades(c);
}

export function clampFades(c: Clip) {
  c.fadeIn = clamp(c.fadeIn, 0, c.duration);
  c.fadeOut = clamp(c.fadeOut, 0, c.duration);
}

/** Furthest a clip's start can move earlier before it runs out of source. */
export function headroom(c: Clip): number {
  return hasSource(c) ? c.inPoint / speedAt(c, 0) : Infinity;
}

/** Track that holds the clip, or undefined. */
export const trackOf = (p: Project, id: string) => findClip(p, id)?.track;

/** Clip on the same track that ends where this one starts. */
export function prevTouching(t: Track, c: Clip): Clip | undefined {
  return t.clips.find((x) => x.id !== c.id && Math.abs(clipEnd(x) - c.start) < TOUCH);
}

/** Clip on the same track that starts where this one ends. */
export function nextTouching(t: Track, c: Clip): Clip | undefined {
  return t.clips.find((x) => x.id !== c.id && Math.abs(x.start - clipEnd(c)) < TOUCH);
}

/** Shifts every clip on the track that starts at or after `from` by `dt`. */
function shiftAfter(t: Track, from: number, dt: number, except?: Set<string>) {
  for (const c of t.clips) if (!except?.has(c.id) && c.start >= from - TOUCH) c.start = Math.max(0, c.start + dt);
  sortTrack(t);
}

/* ------------------------------------------------------------------ links */

/** The ids plus every clip linked to one of them. Locked tracks are left out. */
export function withLinked(p: Project, ids: string[]): string[] {
  const out = new Set(ids);
  const links = new Set<string>();
  for (const id of ids) {
    const l = findClip(p, id)?.clip.linkId;
    if (l) links.add(l);
  }
  if (links.size) for (const t of p.tracks) if (!t.locked) for (const c of t.clips) if (c.linkId && links.has(c.linkId)) out.add(c.id);
  return [...out];
}

/** Links the clips so they move together. Needs at least two. */
export function linkClips(p: Project, ids: string[]): boolean {
  const clips = ids.map((id) => findClip(p, id)?.clip).filter((c): c is Clip => !!c);
  if (clips.length < 2) return false;
  const l = uid("l");
  for (const c of clips) c.linkId = l;
  return true;
}

/** Unlinks the clips; a link left with a single clip is removed too. */
export function unlinkClips(p: Project, ids: string[]): boolean {
  const links = new Set<string>();
  for (const id of ids) {
    const c = findClip(p, id)?.clip;
    if (c?.linkId) links.add(c.linkId);
  }
  if (!links.size) return false;
  for (const t of p.tracks) for (const c of t.clips) if (c.linkId && links.has(c.linkId)) delete c.linkId;
  return true;
}

/* ------------------------------------------------------------------ splitting */

/** Splits each clip that the time crosses. Right halves of linked clips are linked to each other. Returns the right halves. */
export function splitClipsAt(p: Project, ids: string[], t: number): string[] {
  const right: string[] = [];
  const relink = new Map<string, string>();
  for (const id of ids) {
    const f = findClip(p, id);
    if (!f || f.track.locked) continue;
    const parts = splitClip(f.clip, t);
    if (!parts) continue;
    if (parts[1].linkId) {
      if (!relink.has(parts[1].linkId)) relink.set(parts[1].linkId, uid("l"));
      parts[1].linkId = relink.get(parts[1].linkId);
    }
    f.track.clips.splice(f.index, 1, parts[0], parts[1]);
    right.push(parts[1].id);
  }
  return right;
}

/** Every clip under the time on every unlocked track. */
export function clipsAt(p: Project, t: number): string[] {
  const ids: string[] = [];
  for (const tr of p.tracks) if (!tr.locked) for (const c of tr.clips) if (c.start + MIN_CLIP / 2 < t && t < clipEnd(c) - MIN_CLIP / 2) ids.push(c.id);
  return ids;
}

/* ------------------------------------------------------------------ deleting */

/**
 * Deletes the clips and closes the space they leave, so later clips on the same track move up.
 * The main track always closes up on its own.
 */
export function rippleDelete(p: Project, ids: string[]) {
  const set = new Set(ids);
  for (const t of p.tracks) {
    if (t.locked) continue;
    const gone = t.clips.filter((c) => set.has(c.id)).sort((a, b) => b.start - a.start);
    if (!gone.length) continue;
    t.clips = t.clips.filter((c) => !set.has(c.id));
    if (t.main) continue;
    // Latest first, so each shift only touches clips that were after that deleted clip.
    for (const g of gone) shiftAfter(t, clipEnd(g), -g.duration);
  }
}

/** The empty stretch of a free track around time t, or null when t is over a clip or past the last one. */
export function gapAt(t: Track, time: number): { start: number; end: number } | null {
  if (t.main) return null;
  if (t.clips.some((c) => c.start - EPS <= time && time < clipEnd(c) - EPS)) return null;
  const start = t.clips.filter((c) => clipEnd(c) <= time + EPS).reduce((e, c) => Math.max(e, clipEnd(c)), 0);
  const next = t.clips.filter((c) => c.start >= time - EPS).sort((a, b) => a.start - b.start)[0];
  if (!next || next.start - start < TOUCH) return null;
  return { start, end: next.start };
}

/** Closes the gap under `time` on the track. Returns false when there is none. */
export function closeGap(t: Track, time: number): boolean {
  const g = gapAt(t, time);
  if (!g) return false;
  shiftAfter(t, g.end, -(g.end - g.start));
  return true;
}

/** Pulls every clip on the track back to back from the start. */
export function closeAllGaps(t: Track) {
  sortTrack(t);
  let at = 0;
  for (const c of t.clips) {
    c.start = at;
    at += c.duration;
  }
}

/* ------------------------------------------------------------------ trimming */

export type Side = "start" | "end";

/**
 * Trims one edge of a clip by `dt` seconds (positive moves the edge right).
 * Plain trims leave a gap and never run over a neighbour; ripple trims move the clips after it.
 * Returns how far the edge really moved.
 */
export function trimClip(p: Project, id: string, side: Side, dt: number, media: MediaMap, ripple = false): number {
  const f = findClip(p, id);
  if (!f || f.track.locked) return 0;
  const { clip: c, track: t } = f;
  const free = !t.main;
  if (side === "end") {
    const oldEnd = clipEnd(c);
    const d = clamp(c.duration + dt, MIN_CLIP, maxDuration(c, mediaOf(c, media)));
    let applied = d - c.duration;
    if (free && !ripple && applied > 0) {
      // A plain trim stops at the next clip.
      const next = t.clips.filter((x) => x.id !== c.id && x.start >= oldEnd - TOUCH).sort((a, b) => a.start - b.start)[0];
      if (next) applied = Math.min(applied, next.start - oldEnd);
    }
    setEnd(c, c.duration + applied);
    clampFades(c);
    if (free && ripple && Math.abs(applied) > EPS) shiftAfter(t, oldEnd, applied, new Set([c.id]));
    return applied;
  }
  let lo = -headroom(c);
  const hi = c.duration - MIN_CLIP;
  if (free && !ripple) {
    lo = Math.max(lo, -c.start);
    const prevEnd = t.clips.filter((x) => x.id !== c.id && clipEnd(x) <= c.start + TOUCH).reduce((e, x) => Math.max(e, clipEnd(x)), 0);
    lo = Math.max(lo, prevEnd - c.start);
  }
  if (lo === -Infinity) lo = -3600;
  const d = clamp(dt, Math.min(lo, 0), hi);
  if (Math.abs(d) < EPS) return 0;
  if (free && !ripple) {
    trimStartBy(c, d);
    return d;
  }
  // Ripple (and the magnetic main track): the clip keeps its place and everything after it moves.
  const oldEnd = clipEnd(c);
  const start = c.start;
  trimStartBy(c, d);
  c.start = start;
  if (free) shiftAfter(t, oldEnd, -d, new Set([c.id]));
  return d;
}

/**
 * Rolls the edit point after clip `leftId`: its end and the start of the clip touching it move together,
 * so nothing else on the track moves. Returns how far the cut moved.
 */
export function rollEdit(p: Project, leftId: string, dt: number, media: MediaMap): number {
  const f = findClip(p, leftId);
  if (!f || f.track.locked) return 0;
  const a = f.clip;
  const b = nextTouching(f.track, a);
  if (!b) return 0;
  const lo = Math.max(MIN_CLIP - a.duration, -headroom(b));
  const hi = Math.min(maxDuration(a, mediaOf(a, media)) - a.duration, b.duration - MIN_CLIP);
  const d = clamp(dt, Math.min(lo, 0), Math.max(hi, 0));
  if (Math.abs(d) < EPS) return 0;
  setEnd(a, a.duration + d);
  clampFades(a);
  trimStartBy(b, d);
  return d;
}

/** Shows a different part of the source inside the same clip: its place and length stay, the footage under it moves. */
export function slipClip(p: Project, id: string, dt: number, media: MediaMap): number {
  const f = findClip(p, id);
  if (!f || f.track.locked || !hasSource(f.clip)) return 0;
  const c = f.clip;
  const m = mediaOf(c, media);
  const maxIn = m ? Math.max(0, m.duration - c.duration * c.speed) : c.inPoint;
  // Dragging right pulls earlier footage into view, like sliding film through a window.
  const next = clamp(c.inPoint - dt * c.speed, 0, maxIn);
  const applied = (c.inPoint - next) / c.speed;
  c.inPoint = next;
  return applied;
}

/**
 * Slides a clip between its neighbours: the clip keeps its footage and length, the clip before it gets longer
 * or shorter and the clip after it the opposite, so the rest of the track stays where it is.
 */
export function slideClip(p: Project, id: string, dt: number, media: MediaMap): number {
  const f = findClip(p, id);
  if (!f || f.track.locked) return 0;
  const { clip: c, track: t } = f;
  const prev = prevTouching(t, c);
  const next = nextTouching(t, c);
  let lo: number;
  let hi: number;
  if (prev) lo = MIN_CLIP - prev.duration;
  else if (t.main) lo = 0;
  else lo = t.clips.filter((x) => x.id !== c.id && clipEnd(x) <= c.start + TOUCH).reduce((e, x) => Math.max(e, clipEnd(x)), 0) - c.start;
  if (prev) hi = maxDuration(prev, mediaOf(prev, media)) - prev.duration;
  else hi = Infinity;
  if (next) {
    hi = Math.min(hi, next.duration - MIN_CLIP);
    lo = Math.max(lo, -headroom(next));
  } else if (!t.main) {
    const after = t.clips.filter((x) => x.id !== c.id && x.start >= clipEnd(c) - TOUCH).sort((a, b) => a.start - b.start)[0];
    if (after) hi = Math.min(hi, after.start - clipEnd(c));
  }
  if (t.main && !prev) hi = 0;
  const d = clamp(dt, Math.min(lo, 0), Math.max(hi, 0));
  if (Math.abs(d) < EPS) return 0;
  if (prev) {
    setEnd(prev, prev.duration + d);
    clampFades(prev);
  }
  c.start += d;
  if (next) trimStartBy(next, d);
  sortTrack(t);
  return d;
}

/* ------------------------------------------------------------------ moving */

/** Tracks a clip of this kind may go on, top to bottom. */
export function tracksFor(p: Project, kind: TrackKind, withMain: boolean): Track[] {
  return p.tracks.filter((t) => t.kind === kind && (withMain || !t.main));
}

/**
 * Clears [start, end) on a free track for clips placed there: clips fully inside are removed, clips over
 * an edge are cut back, and a clip that covers the whole range is split around it.
 */
export function overwriteRange(t: Track, start: number, end: number, keep: Set<string>) {
  const out: Clip[] = [];
  for (const c of t.clips) {
    if (keep.has(c.id) || clipEnd(c) <= start + TOUCH || c.start >= end - TOUCH) {
      out.push(c);
      continue;
    }
    const before = start - c.start;
    const after = clipEnd(c) - end;
    if (before >= MIN_CLIP && after >= MIN_CLIP) {
      const parts = splitClip(c, end);
      if (parts) {
        setEnd(parts[0], before);
        clampFades(parts[0]);
        delete parts[1].linkId;
        out.push(parts[0], parts[1]);
        continue;
      }
    }
    if (before >= MIN_CLIP) {
      setEnd(c, before);
      clampFades(c);
      out.push(c);
    } else if (after >= MIN_CLIP) {
      trimStartBy(c, end - c.start);
      out.push(c);
    }
  }
  t.clips = out;
  sortTrack(t);
}

export interface MoveOptions {
  /** How many tracks up (negative) or down (positive) to move. */
  trackDelta?: number;
  /** Cut away what the moved clips land on instead of pushing it later. */
  overwrite?: boolean;
  /** Leave a copy of each clip where it was. */
  copy?: boolean;
}

/**
 * Moves clips on free tracks by `dt` seconds and `trackDelta` rows of the same kind, keeping their spacing.
 * Clips on the main track or on locked tracks stay put. Returns the time actually moved and the new ids when copying.
 */
export function moveClips(p: Project, ids: string[], dt: number, opts: MoveOptions = {}): { dt: number; ids: string[] } {
  const moving: { clip: Clip; from: Track }[] = [];
  for (const id of ids) {
    const f = findClip(p, id);
    if (f && !f.track.main && !f.track.locked) moving.push({ clip: f.clip, from: f.track });
  }
  if (!moving.length) return { dt: 0, ids: [] };
  const minStart = Math.min(...moving.map((m) => m.clip.start));
  const d = Math.max(dt, -minStart);
  const delta = opts.trackDelta ?? 0;
  // A row move only happens when every clip has a free, unlocked row of its kind to land on.
  const dest = new Map<Clip, Track>();
  for (const m of moving) {
    const rows = tracksFor(p, m.from.kind, false);
    const target = rows[rows.indexOf(m.from) + delta];
    dest.set(m.clip, target && !target.locked ? target : m.from);
  }
  if (delta && moving.some((m) => dest.get(m.clip) === m.from)) for (const m of moving) dest.set(m.clip, m.from);

  // With copy, the copies stay where the clips were (linked to each other like the originals) and the originals move.
  const relink = new Map<string, string>();
  const newIds: string[] = [];
  for (const m of moving) {
    if (opts.copy) {
      const copy: Clip = { ...structuredClone(m.clip), id: uid("c") };
      if (copy.linkId) {
        if (!relink.has(copy.linkId)) relink.set(copy.linkId, uid("l"));
        copy.linkId = relink.get(copy.linkId);
      }
      m.from.clips.push(copy);
    }
    m.from.clips.splice(m.from.clips.indexOf(m.clip), 1);
    m.clip.start = m.clip.start + d;
    dest.get(m.clip)!.clips.push(m.clip);
    newIds.push(m.clip.id);
  }
  const movedSet = new Set(moving.map((m) => m.clip.id));
  const touched = new Set(dest.values());
  for (const t of touched) {
    sortTrack(t);
    const mine = t.clips.filter((c) => movedSet.has(c.id));
    if (opts.overwrite) {
      for (const c of mine) overwriteRange(t, c.start, clipEnd(c), movedSet);
    } else {
      for (const c of mine) if (collides(t, c.start, c.duration, c.id)) resolveOverlaps(t, c.id);
    }
  }
  return { dt: d, ids: newIds };
}

/** Puts a clip onto the main track before the clip whose centre is after `at`, or at the end. */
export function insertOnMain(main: Track, c: Clip, at: number) {
  const others = main.clips.filter((o) => o.id !== c.id).sort((a, b) => a.start - b.start);
  const idx = others.filter((o) => o.start + o.duration / 2 < at).length;
  c.start = idx < others.length ? others[idx].start - 1e-4 : Number.MAX_SAFE_INTEGER;
  if (!main.clips.includes(c)) main.clips.push(c);
  packTrack(main);
}

/* ------------------------------------------------------------------ speed */

/** Changes how fast a clip plays. It keeps the same footage, so it gets shorter or longer; keyframes stretch with it. */
export function setClipSpeed(p: Project, id: string, speed: number, media: MediaMap) {
  const f = findClip(p, id);
  if (!f || f.track.locked || f.clip.freeze) return;
  const c = f.clip;
  const v = clamp(speed, 0.05, 100);
  const k = c.speed / v;
  const src = c.duration * c.speed;
  c.speed = v;
  c.duration = Math.max(MIN_CLIP, Math.min(src / v, maxDuration(c, mediaOf(c, media))));
  if (c.keyframes) for (const prop of KEY_PROPS) for (const key of c.keyframes[prop] ?? []) key.t *= k;
  clampFades(c);
  if (!f.track.main && collides(f.track, c.start, c.duration, c.id)) resolveOverlaps(f.track, c.id);
}

/** Seconds a frozen frame is held at first. */
export const FREEZE_DEFAULT = 2;

/**
 * Holds the frame at `t`: the clip is cut there and a still of that frame goes in between, pushing what follows.
 * Returns the id of the still, or null when `t` is not over a video.
 */
export function freezeFrame(p: Project, id: string, t: number, fps: number, media: MediaMap): string | null {
  const f = findClip(p, id);
  if (!f || f.track.locked || f.clip.kind !== "video" || f.clip.freeze || t < f.clip.start || t > clipEnd(f.clip)) return null;
  const { clip: c, track } = f;
  const still: Clip = structuredClone(c);
  still.id = uid("c");
  sliceSource(still, t - c.start, Math.max(c.duration, t - c.start + 0.01));
  const m = mediaOf(c, media);
  if (m) still.inPoint = Math.min(still.inPoint, Math.max(0, m.duration - 1.5 / (m.fps || fps)));
  Object.assign(still, { freeze: true, duration: FREEZE_DEFAULT, speed: 1, volume: 0, fadeIn: 0, fadeOut: 0 });
  for (const k of ["ramp", "linkId", "transition", "reversed", "denoise"] as const) delete still[k];
  if (still.keyframes) {
    // The still keeps the place the picture had at that moment.
    Object.assign(still, Object.fromEntries(KEY_PROPS.map((prop) => [prop, propAt(c, prop, t)])));
    delete still.keyframes;
  }
  const parts = splitClip(c, t);
  const at = parts ? t : t - c.start < c.duration / 2 ? c.start : clipEnd(c);
  if (parts) track.clips.splice(f.index, 1, parts[0], parts[1]);
  if (!track.main) shiftAfter(track, at, FREEZE_DEFAULT);
  // Just before what follows, so sorting puts it in between.
  still.start = track.main ? at - 1e-5 : at;
  track.clips.push(still);
  if (track.main) packTrack(track);
  else sortTrack(track);
  return still.id;
}

/* ------------------------------------------------------------------ markers and range */

export function addMarker(p: Project, t: number, label = "", color = MARKER_COLORS[0]): Marker {
  const list = p.markers ?? (p.markers = []);
  const near = list.find((m) => Math.abs(m.t - t) < 1e-3);
  if (near) return near;
  const m: Marker = { id: uid("m"), t: Math.max(0, t), label, color };
  list.push(m);
  list.sort((a, b) => a.t - b.t);
  return m;
}

/** Nearest marker after (dir 1) or before (dir -1) time t. */
export function markerNear(p: Project, t: number, dir: 1 | -1): Marker | undefined {
  const list = p.markers ?? [];
  return dir > 0 ? list.find((m) => m.t > t + 1e-3) : [...list].reverse().find((m) => m.t < t - 1e-3);
}

/** A range with its ends in order, or null when it is too short to use. */
export function cleanRange(r: Range | null | undefined): Range | null {
  if (!r) return null;
  const start = Math.max(0, Math.min(r.start, r.end));
  const end = Math.max(r.start, r.end);
  return end - start >= MIN_CLIP ? { start, end } : null;
}

/** Just the part of the project between `a` and `b`, moved to start at 0. Used to export the in–out range. */
export function cropProject(src: Project, a: number, b: number): Project {
  const p: Project = structuredClone(src);
  for (const t of p.tracks) {
    const out: Clip[] = [];
    for (let c of t.clips) {
      if (clipEnd(c) <= a + EPS || c.start >= b - EPS) continue;
      if (c.start < a) {
        const parts = splitClip(c, a);
        if (!parts) {
          // The cut is right at an edge: drop a clip that would be a sliver, keep the rest.
          if (clipEnd(c) - a < MIN_CLIP) continue;
        } else c = parts[1];
      }
      if (clipEnd(c) > b) {
        const parts = splitClip(c, b);
        if (parts) c = parts[0];
        else if (b - c.start < MIN_CLIP) continue;
      }
      c.start -= a;
      out.push(c);
    }
    t.clips = out;
    if (t.main) {
      if (t.clips[0]) delete t.clips[0].transition;
      packTrack(t);
    }
  }
  p.markers = (p.markers ?? []).filter((m) => m.t >= a && m.t <= b).map((m) => ({ ...m, t: m.t - a }));
  p.range = null;
  return p;
}

/* ------------------------------------------------------------------ tracks */

/** Is this track heard? Muted tracks are not, and when any track is soloed only soloed tracks are. */
export function audible(p: Project, t: Track): boolean {
  if (t.muted) return false;
  const solo = p.tracks.some((x) => x.solo);
  return !solo || !!t.solo;
}

/** Text tracks go on top, overlays above the main track, audio below it. */
export function insertTrack(p: Project, t: Track, at?: number) {
  if (at !== undefined) {
    p.tracks.splice(clamp(at, 0, p.tracks.length), 0, t);
    return;
  }
  if (t.kind === "audio") {
    p.tracks.push(t);
    return;
  }
  if (t.kind === "text") {
    p.tracks.unshift(t);
    return;
  }
  const mainIdx = p.tracks.findIndex((x) => x.main);
  const firstVisual = p.tracks.findIndex((x) => x.kind === "visual");
  p.tracks.splice(firstVisual >= 0 ? firstVisual : Math.max(0, mainIdx), 0, t);
}

/** Adds an empty track the user asked for; it stays even while empty. */
export function addTrack(p: Project, kind: TrackKind, at?: number): Track {
  const t = { ...newTrack(kind), keep: true };
  insertTrack(p, t, at);
  return t;
}

/** Removes a track and its clips. The main track can't be removed. */
export function deleteTrack(p: Project, id: string): boolean {
  const i = p.tracks.findIndex((t) => t.id === id);
  if (i < 0 || p.tracks[i].main) return false;
  p.tracks.splice(i, 1);
  return true;
}

/** Moves a track to a new row. Audio rows stay below picture rows so the picture order keeps making sense. */
export function moveTrack(p: Project, id: string, to: number): boolean {
  const from = p.tracks.findIndex((t) => t.id === id);
  if (from < 0) return false;
  const [t] = p.tracks.splice(from, 1);
  let at = clamp(to > from ? to - 1 : to, 0, p.tracks.length);
  // Picture rows (visual and text) come first, then sound rows.
  const pictures = p.tracks.filter((x) => x.kind !== "audio").length;
  at = t.kind === "audio" ? Math.max(at, pictures) : Math.min(at, pictures);
  p.tracks.splice(at, 0, t);
  return at !== from;
}

/* ------------------------------------------------------------------ selection */

/** Clips whose span crosses [t0, t1] on any of the given tracks. */
export function clipsInBox(p: Project, t0: number, t1: number, trackIds: Set<string>): string[] {
  const a = Math.min(t0, t1);
  const b = Math.max(t0, t1);
  const ids: string[] = [];
  for (const t of p.tracks) if (trackIds.has(t.id) && !t.locked) for (const c of t.clips) if (c.start < b && clipEnd(c) > a) ids.push(c.id);
  return ids;
}

/** Clips that start at or after the time, on one track or on all of them. */
export function clipsAfter(p: Project, t: number, trackId?: string): string[] {
  const ids: string[] = [];
  for (const tr of p.tracks) if ((!trackId || tr.id === trackId) && !tr.locked) for (const c of tr.clips) if (clipEnd(c) > t + EPS) ids.push(c.id);
  return ids;
}

/** Start and end of a set of clips, or null. */
export function spanOf(p: Project, ids: string[]): Range | null {
  let start = Infinity;
  let end = -Infinity;
  for (const id of ids) {
    const c = findClip(p, id)?.clip;
    if (!c) continue;
    start = Math.min(start, c.start);
    end = Math.max(end, clipEnd(c));
  }
  return end > start ? { start, end } : null;
}

/** Times a dragged edge can snap to: clip edges, the playhead, markers and the in–out points. */
export function snapPoints(p: Project, exclude: Set<string>, playhead: number): number[] {
  const pts = [0, playhead];
  for (const t of p.tracks) for (const c of t.clips) if (!exclude.has(c.id)) pts.push(c.start, clipEnd(c));
  for (const m of p.markers ?? []) pts.push(m.t);
  if (p.range) pts.push(p.range.start, p.range.end);
  return pts;
}

export function nearest(v: number, pts: number[], tol: number): number | null {
  let best: number | null = null;
  let bd = tol;
  for (const q of pts) {
    const d = Math.abs(q - v);
    if (d < bd) {
      bd = d;
      best = q;
    }
  }
  return best;
}

/** Kind of track that takes a clip; re-exported for components. */
export { trackKindFor };
