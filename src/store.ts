import { create } from "zustand";
import type { FfmpegStatus } from "./api";
import type { Clip, Media, MediaPatch, Project, TextStyle, Track, TrackKind } from "./types";
import {
  DEFAULT_TEXT,
  TEXT_DEFAULT,
  baseClip,
  clipFromMedia,
  collides,
  findClip,
  newProject,
  newTrack,
  packTrack,
  projectDuration,
  resolveOverlaps,
  splitClip,
  trackKindFor,
} from "./lib/timeline";
import { clamp, uid } from "./lib/time";

export interface Toast {
  id: string;
  kind: "info" | "error";
  text: string;
}

const HISTORY_LIMIT = 200;

interface State {
  project: Project;
  media: Record<string, Media>;
  mediaOrder: string[];
  selection: string[];
  time: number;
  playing: boolean;
  /** Pixels per second in the timeline. */
  zoom: number;
  past: Project[];
  future: Project[];
  /** Snapshot taken when a drag or slider gesture starts, committed once on release. */
  txBase: Project | null;
  filePath: string | null;
  dirty: boolean;
  toasts: Toast[];
  ffmpeg: FfmpegStatus | null;
  importing: number;
  exportOpen: boolean;
  view: "home" | "editor";
  saveState: "saved" | "saving" | "error";
}

interface Actions {
  update: (recipe: (p: Project) => void, opts?: { history?: boolean }) => void;
  /** During a gesture: re-apply `recipe` to the snapshot taken by `begin`, so each move starts from the same state. */
  updateFromBase: (recipe: (p: Project) => void) => void;
  begin: () => void;
  end: () => void;
  undo: () => void;
  redo: () => void;
  loadProject: (p: Project, path: string | null) => void;
  addMedia: (list: Media[]) => void;
  patchMedia: (p: MediaPatch) => void;
  removeMedia: (id: string) => void;
  addMediaToTimeline: (mediaId: string, at?: { trackId?: string; start?: number; newTrack?: boolean }) => void;
  addText: (style?: Partial<TextStyle>) => void;
  splitAtPlayhead: () => void;
  deleteSelected: () => void;
  duplicateSelected: () => void;
  select: (ids: string[], additive?: boolean) => void;
  setTime: (t: number) => void;
  setPlaying: (v: boolean) => void;
  setZoom: (z: number) => void;
  toast: (kind: Toast["kind"], text: string) => void;
  dismissToast: (id: string) => void;
  set: (partial: Partial<State>) => void;
}

export type Store = State & Actions;

const clone = <T,>(v: T): T => structuredClone(v);

function pushHistory(s: State, before: Project): Pick<State, "past" | "future" | "dirty"> {
  const past = s.past.length >= HISTORY_LIMIT ? s.past.slice(1) : s.past.slice();
  past.push(before);
  return { past, future: [], dirty: true };
}

function trackFor(p: Project, kind: TrackKind, preferMain: boolean): Track {
  if (kind === "visual" && preferMain) {
    const main = p.tracks.find((t) => t.main);
    if (main) return main;
  }
  let t = p.tracks.find((t) => t.kind === kind && !t.main);
  if (!t) {
    t = newTrack(kind);
    insertTrack(p, t);
  }
  return t;
}

/** Text tracks go on top, overlays above the main track, audio below it. */
function insertTrack(p: Project, t: Track) {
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

function normalize(p: Project) {
  // Drop empty tracks, but always keep the main track and one audio track as drop targets.
  let audioKept = false;
  p.tracks = p.tracks.filter((t) => {
    if (t.main || t.clips.length > 0) return true;
    if (t.kind === "audio" && !audioKept && !p.tracks.some((x) => x.kind === "audio" && x.clips.length > 0)) {
      audioKept = true;
      return true;
    }
    return false;
  });
  for (const t of p.tracks) {
    if (t.main) packTrack(t);
    else t.clips.sort((a, b) => a.start - b.start);
  }
}

export const useStore = create<Store>((set, get) => ({
  project: newProject(),
  media: {},
  mediaOrder: [],
  selection: [],
  time: 0,
  playing: false,
  zoom: 60,
  past: [],
  future: [],
  txBase: null,
  filePath: null,
  dirty: false,
  toasts: [],
  ffmpeg: null,
  importing: 0,
  exportOpen: false,
  view: "home",
  saveState: "saved",

  update(recipe, opts) {
    const s = get();
    const next = clone(s.project);
    recipe(next);
    normalize(next);
    const history = opts?.history ?? s.txBase === null;
    set({ project: next, ...(history ? pushHistory(s, s.project) : { dirty: true }) });
  },

  updateFromBase(recipe) {
    const s = get();
    const next = clone(s.txBase ?? s.project);
    recipe(next);
    normalize(next);
    set({ project: next, dirty: true });
  },

  begin() {
    if (!get().txBase) set({ txBase: get().project });
  },

  end() {
    const s = get();
    if (!s.txBase) return;
    if (s.txBase !== s.project) set({ ...pushHistory(s, s.txBase), txBase: null });
    else set({ txBase: null });
  },

  undo() {
    const s = get();
    const prev = s.past[s.past.length - 1];
    if (!prev) return;
    set({ project: prev, past: s.past.slice(0, -1), future: [s.project, ...s.future], dirty: true, selection: s.selection.filter((id) => findClip(prev, id)) });
  },

  redo() {
    const s = get();
    const next = s.future[0];
    if (!next) return;
    set({ project: next, future: s.future.slice(1), past: [...s.past, s.project], dirty: true });
  },

  loadProject(p, path) {
    set({ project: p, past: [], future: [], selection: [], time: 0, playing: false, filePath: path, dirty: false, txBase: null });
  },

  addMedia(list) {
    const s = get();
    const media = { ...s.media };
    const order = s.mediaOrder.slice();
    for (const m of list) {
      if (!media[m.id]) order.push(m.id);
      media[m.id] = { ...media[m.id], ...m, missing: false };
    }
    set({ media, mediaOrder: order });
  },

  patchMedia(p) {
    const s = get();
    const cur = s.media[p.id];
    if (!cur) return;
    set({ media: { ...s.media, [p.id]: { ...cur, ...p } } });
  },

  removeMedia(id) {
    const s = get();
    const used = s.project.tracks.some((t) => t.clips.some((c) => c.mediaId === id));
    if (used) {
      get().toast("error", "This file is used on the timeline. Delete its clips first.");
      return;
    }
    const media = { ...s.media };
    delete media[id];
    set({ media, mediaOrder: s.mediaOrder.filter((x) => x !== id) });
  },

  addMediaToTimeline(mediaId, at) {
    const s = get();
    const m = s.media[mediaId];
    if (!m) return;
    let added: Clip | null = null;
    get().update((p) => {
      const clip = clipFromMedia(m, 0);
      const kind = trackKindFor(clip.kind);
      let track: Track | undefined = at?.trackId ? p.tracks.find((t) => t.id === at.trackId && t.kind === kind) : undefined;
      if (at?.newTrack) {
        track = newTrack(kind);
        insertTrack(p, track);
      }
      track ??= trackFor(p, kind, true);
      if (track.main) {
        // Dropped onto the main track: insert at the drop point, else append.
        const t = at?.start ?? Infinity;
        const idx = track.clips.findIndex((c) => t < c.start + c.duration / 2);
        clip.start = idx < 0 ? Infinity : track.clips[idx].start - 1e-6;
        track.clips.push(clip);
        packTrack(track);
      } else {
        clip.start = Math.max(0, at?.start ?? s.time);
        if (collides(track, clip.start, clip.duration)) {
          if (at?.trackId) {
            track.clips.push(clip);
            resolveOverlaps(track, clip.id);
          } else {
            track = newTrack(kind);
            insertTrack(p, track);
            track.clips.push(clip);
          }
        } else track.clips.push(clip);
      }
      added = clip;
    });
    if (added) set({ selection: [(added as Clip).id] });
  },

  addText(style) {
    const s = get();
    const clip: Clip = { ...baseClip("text", s.time, TEXT_DEFAULT), text: { ...DEFAULT_TEXT, ...style } };
    get().update((p) => {
      let track = p.tracks.find((t) => t.kind === "text" && !collides(t, clip.start, clip.duration));
      if (!track) {
        track = newTrack("text");
        insertTrack(p, track);
      }
      track.clips.push(clip);
    });
    set({ selection: [clip.id] });
  },

  splitAtPlayhead() {
    const s = get();
    const t = s.time;
    let targets = s.selection.filter((id) => {
      const f = findClip(s.project, id);
      return f && f.clip.start < t && t < f.clip.start + f.clip.duration;
    });
    if (targets.length === 0) {
      const main = s.project.tracks.find((tr) => tr.main);
      const c = main?.clips.find((c) => c.start < t && t < c.start + c.duration);
      if (c) targets = [c.id];
    }
    if (targets.length === 0) {
      get().toast("info", "Move the playhead over a clip to split it.");
      return;
    }
    const newSel: string[] = [];
    get().update((p) => {
      for (const id of targets) {
        const f = findClip(p, id);
        if (!f) continue;
        const parts = splitClip(f.clip, t);
        if (!parts) continue;
        f.track.clips.splice(f.index, 1, parts[0], parts[1]);
        newSel.push(parts[1].id);
      }
    });
    set({ selection: newSel });
  },

  deleteSelected() {
    const s = get();
    if (s.selection.length === 0) return;
    const ids = new Set(s.selection);
    get().update((p) => {
      for (const t of p.tracks) t.clips = t.clips.filter((c) => !ids.has(c.id));
    });
    set({ selection: [] });
  },

  duplicateSelected() {
    const s = get();
    const newIds: string[] = [];
    get().update((p) => {
      for (const id of s.selection) {
        const f = findClip(p, id);
        if (!f) continue;
        const copy: Clip = { ...clone(f.clip), id: uid("c"), start: f.clip.start + f.clip.duration };
        if (f.track.main) {
          f.track.clips.splice(f.index + 1, 0, copy);
          copy.start = f.clip.start + f.clip.duration - 1e-6;
          packTrack(f.track);
        } else {
          f.track.clips.push(copy);
          resolveOverlaps(f.track, copy.id);
        }
        newIds.push(copy.id);
      }
    });
    if (newIds.length) set({ selection: newIds });
  },

  select(ids, additive) {
    if (!additive) return set({ selection: ids });
    const cur = new Set(get().selection);
    for (const id of ids) {
      if (cur.has(id)) cur.delete(id);
      else cur.add(id);
    }
    set({ selection: [...cur] });
  },

  setTime(t) {
    set({ time: clamp(t, 0, Math.max(0, projectDuration(get().project))) });
  },

  setPlaying(v) {
    set({ playing: v });
  },

  setZoom(z) {
    set({ zoom: clamp(z, 2, 600) });
  },

  toast(kind, text) {
    const id = uid("n");
    set({ toasts: [...get().toasts, { id, kind, text }] });
    setTimeout(() => get().dismissToast(id), kind === "error" ? 8000 : 3500);
  },

  dismissToast(id) {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },

  set(partial) {
    set(partial);
  },
}));

export const selectedClip = (s: Store): Clip | null => {
  if (s.selection.length !== 1) return null;
  return findClip(s.project, s.selection[0])?.clip ?? null;
};
