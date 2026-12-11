import { create } from "zustand";
import type { FfmpegStatus } from "./api";
import type { Clip, Media, MediaPatch, Project, TextStyle, Track, TrackKind, Transition } from "./types";
import {
  DEFAULT_TEXT,
  MIN_CLIP,
  TEXT_DEFAULT,
  baseClip,
  clipFromMedia,
  collides,
  findClip,
  maxDuration,
  newProject,
  newTrack,
  packTrack,
  projectDuration,
  resolveOverlaps,
  splitClip,
  trackKindFor,
} from "./lib/timeline";
import { clamp, uid } from "./lib/time";
import { shiftKeys } from "./lib/keyframes";

export interface ClipboardItem {
  clip: Clip;
  main: boolean;
}

export interface MenuState {
  x: number;
  y: number;
}

export interface Toast {
  id: string;
  kind: "info" | "error";
  text: string;
}

const HISTORY_LIMIT = 200;

/** A text look the user saved: everything about the text except the words. */
export interface TextPreset {
  id: string;
  name: string;
  style: Omit<TextStyle, "content">;
  /** Words to start with when the style is added as a new clip. */
  sample: string;
}

const PRESETS_KEY = "rexcut.textPresets.v1";

function loadTextPresets(): TextPreset[] {
  try {
    const list = JSON.parse(localStorage.getItem(PRESETS_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((p) => p && p.id && p.style) : [];
  } catch {
    return [];
  }
}

function storeTextPresets(list: TextPreset[]) {
  try {
    localStorage.setItem(PRESETS_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable: presets last for this session only */
  }
}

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
  clipboard: ClipboardItem[];
  /** Right-click menu for the selected clips, in viewport pixels. */
  menu: MenuState | null;
  /** Step of the guided editor tour, or null when it is not showing. */
  tour: number | null;
  /** Keyboard shortcuts sheet. */
  helpOpen: boolean;
  /** Timeline time a dragged edge just snapped to, drawn as a guide line. */
  snapAt: number | null;
  /** Text styles the user saved, newest first. Kept across projects. */
  textPresets: TextPreset[];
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
  /** Cuts away the part of the clip before ("start") or after ("end") the playhead. */
  trimToPlayhead: (side: "start" | "end") => void;
  copySelected: () => void;
  paste: () => void;
  detachAudio: (id: string) => void;
  /** Sets a clip's length on the timeline, keeping later clips on a free track clear of it. */
  setClipDuration: (id: string, duration: number) => void;
  /** Saves the look of a text clip as a reusable style. */
  saveTextPreset: (clipId: string, name: string) => void;
  deleteTextPreset: (id: string) => void;
  renameTextPreset: (id: string, name: string) => void;
  /** Gives the selected text clips a saved look, keeping their words. */
  applyTextPreset: (id: string, clipIds: string[]) => void;
  /** Sets or removes the transition into a main-track clip. */
  setTransition: (clipId: string, t: Transition | null) => void;
  /** Puts a transition on the main-track cut nearest the playhead; returns false when there is no cut. */
  transitionAtPlayhead: (t: Transition) => boolean;
  /** Puts the same transition on every cut of the main track. */
  transitionAllCuts: (t: Transition | null) => void;
  /** Puts auto captions on their own text track, replacing captions made earlier. */
  setCaptions: (lines: { start: number; end: number; text: string; words: { text: string; start: number; end: number }[] }[], style: Partial<TextStyle>, y: number) => void;
  /** Changes the look or height of every auto caption, keeping their words. */
  restyleCaptions: (patch: { style?: Partial<TextStyle>; y?: number }) => void;
  removeCaptions: () => void;
  /** Adds several library items one after another: visuals to the end of the main track, sounds to an audio track. */
  appendMedia: (ids: string[]) => void;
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
    // Transitions live on the main track, between two clips.
    t.clips.forEach((c, i) => {
      if (c.transition && (!t.main || i === 0)) delete c.transition;
    });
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
  clipboard: [],
  menu: null,
  tour: null,
  helpOpen: false,
  snapAt: null,
  textPresets: loadTextPresets(),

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

  trimToPlayhead(side) {
    const s = get();
    const t = s.time;
    const under = (c: Clip) => c.start + MIN_CLIP / 2 < t && t < c.start + c.duration - MIN_CLIP / 2;
    let targets = s.selection.filter((id) => {
      const f = findClip(s.project, id);
      return f && under(f.clip);
    });
    if (targets.length === 0) {
      const c = s.project.tracks.find((tr) => tr.main)?.clips.find(under);
      if (c) targets = [c.id];
    }
    if (targets.length === 0) {
      get().toast("info", "Move the playhead over a clip first.");
      return;
    }
    get().update((p) => {
      for (const id of targets) {
        const f = findClip(p, id);
        if (!f) continue;
        const c = f.clip;
        const offset = t - c.start;
        if (side === "end") {
          c.duration = offset;
          c.fadeOut = Math.min(c.fadeOut, offset);
        } else {
          c.start = t;
          c.duration -= offset;
          c.inPoint += offset * c.speed;
          c.fadeIn = Math.min(c.fadeIn, c.duration);
          shiftKeys(c, -offset);
        }
      }
    });
    // On the main track the cut closes up, so the playhead follows the new start of the clip.
    if (side === "start") {
      const f = findClip(get().project, targets[0]);
      if (f?.track.main) get().setTime(f.clip.start);
    }
    set({ selection: targets });
  },

  copySelected() {
    const s = get();
    const items: ClipboardItem[] = [];
    for (const id of s.selection) {
      const f = findClip(s.project, id);
      if (f) items.push({ clip: clone(f.clip), main: !!f.track.main });
    }
    if (items.length === 0) return;
    set({ clipboard: items });
    get().toast("info", items.length === 1 ? "Clip copied" : `${items.length} clips copied`);
  },

  paste() {
    const s = get();
    if (s.clipboard.length === 0) return;
    const base = Math.min(...s.clipboard.map((i) => i.clip.start));
    const ids: string[] = [];
    get().update((p) => {
      for (const item of [...s.clipboard].sort((a, b) => a.clip.start - b.clip.start)) {
        const c: Clip = { ...clone(item.clip), id: uid("c"), start: s.time + item.clip.start - base };
        if (item.main) {
          const track = p.tracks.find((t) => t.main)!;
          const idx = track.clips.findIndex((x) => c.start < x.start + x.duration / 2);
          c.start = idx < 0 ? Number.MAX_SAFE_INTEGER : track.clips[idx].start - 1e-6;
          track.clips.push(c);
          packTrack(track);
        } else {
          const kind = trackKindFor(c.kind);
          let track = p.tracks.find((t) => t.kind === kind && !t.main && !collides(t, c.start, c.duration));
          if (!track) {
            track = newTrack(kind);
            insertTrack(p, track);
          }
          track.clips.push(c);
        }
        ids.push(c.id);
      }
    });
    set({ selection: ids });
  },

  detachAudio(id) {
    const s = get();
    const f = findClip(s.project, id);
    const m = f?.clip.mediaId ? s.media[f.clip.mediaId] : undefined;
    if (!f || f.clip.kind !== "video" || !m?.hasAudio) {
      get().toast("info", "Only video clips with sound can have their audio detached.");
      return;
    }
    let audioId = "";
    get().update((p) => {
      const v = findClip(p, id)!.clip;
      const a: Clip = {
        ...baseClip("audio", v.start, v.duration),
        mediaId: v.mediaId,
        inPoint: v.inPoint,
        speed: v.speed,
        volume: v.volume || 1,
        fadeIn: v.fadeIn,
        fadeOut: v.fadeOut,
      };
      v.volume = 0;
      let track = p.tracks.find((t) => t.kind === "audio" && !collides(t, a.start, a.duration));
      if (!track) {
        track = newTrack("audio");
        insertTrack(p, track);
      }
      track.clips.push(a);
      audioId = a.id;
    });
    set({ selection: [audioId] });
  },

  setClipDuration(id, duration) {
    const s = get();
    const f = findClip(s.project, id);
    if (!f) return;
    const m = f.clip.mediaId ? s.media[f.clip.mediaId] : undefined;
    const d = clamp(duration, MIN_CLIP, maxDuration(f.clip, m));
    get().update((p) => {
      const g = findClip(p, id);
      if (!g) return;
      g.clip.duration = d;
      g.clip.fadeIn = Math.min(g.clip.fadeIn, d);
      g.clip.fadeOut = Math.min(g.clip.fadeOut, d);
      if (!g.track.main && collides(g.track, g.clip.start, d, id)) resolveOverlaps(g.track, id);
    });
  },

  saveTextPreset(clipId, name) {
    const s = get();
    const c = findClip(s.project, clipId)?.clip;
    if (!c?.text) return;
    const { content, ...style } = c.text;
    const preset: TextPreset = { id: uid("p"), name: name.trim() || content.split("\n")[0].slice(0, 24) || "My style", style, sample: content || "Your text" };
    const list = [preset, ...s.textPresets].slice(0, 60);
    storeTextPresets(list);
    set({ textPresets: list });
    get().toast("info", `Saved style “${preset.name}”. Find it under Text in the library.`);
  },

  deleteTextPreset(id) {
    const list = get().textPresets.filter((p) => p.id !== id);
    storeTextPresets(list);
    set({ textPresets: list });
  },

  renameTextPreset(id, name) {
    const list = get().textPresets.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p));
    storeTextPresets(list);
    set({ textPresets: list });
  },

  applyTextPreset(id, clipIds) {
    const preset = get().textPresets.find((p) => p.id === id);
    if (!preset) return;
    const ids = new Set(clipIds);
    get().update((p) => {
      for (const t of p.tracks) for (const c of t.clips) if (ids.has(c.id) && c.text) c.text = { ...c.text, ...preset.style };
    });
  },

  setTransition(clipId, tr) {
    get().update((p) => {
      const f = findClip(p, clipId);
      if (!f || !f.track.main || f.index === 0) return;
      if (tr) f.clip.transition = { ...tr };
      else delete f.clip.transition;
    });
  },

  transitionAtPlayhead(tr) {
    const s = get();
    const main = s.project.tracks.find((t) => t.main);
    if (!main || main.clips.length < 2) return false;
    let best = -1;
    for (let i = 1; i < main.clips.length; i++) if (best < 0 || Math.abs(main.clips[i].start - s.time) < Math.abs(main.clips[best].start - s.time)) best = i;
    const id = main.clips[best].id;
    get().setTransition(id, tr);
    set({ selection: [id] });
    return true;
  },

  transitionAllCuts(tr) {
    get().update((p) => {
      const main = p.tracks.find((t) => t.main);
      main?.clips.forEach((c, i) => {
        if (i === 0) return;
        if (tr) c.transition = { ...tr };
        else delete c.transition;
      });
    });
  },

  setCaptions(lines, style, y) {
    get().update((p) => {
      p.tracks = p.tracks.filter((t) => !t.captions);
      const track = { ...newTrack("text"), captions: true };
      for (const l of lines) {
        const clip: Clip = {
          ...baseClip("text", l.start, Math.max(MIN_CLIP, l.end - l.start)),
          y,
          text: { ...DEFAULT_TEXT, ...style, content: l.text, words: l.words.map((w) => ({ text: w.text, start: w.start - l.start, end: w.end - l.start })) },
        };
        track.clips.push(clip);
      }
      p.tracks.unshift(track);
    });
    set({ selection: [] });
  },

  restyleCaptions({ style, y }) {
    get().update((p) => {
      for (const t of p.tracks) {
        if (!t.captions) continue;
        for (const c of t.clips) {
          if (style && c.text) c.text = { ...c.text, ...style, content: c.text.content, words: c.text.words };
          if (y !== undefined) c.y = y;
        }
      }
    });
  },

  removeCaptions() {
    get().update((p) => {
      p.tracks = p.tracks.filter((t) => !t.captions);
    });
    set({ selection: [] });
  },

  appendMedia(ids) {
    const s = get();
    const list = ids.map((id) => s.media[id]).filter((m): m is Media => !!m && !m.missing);
    if (list.length === 0) return;
    const added: string[] = [];
    get().update((p) => {
      for (const m of list) {
        const clip = clipFromMedia(m, 0);
        if (clip.kind === "audio") {
          const track = trackFor(p, "audio", false);
          clip.start = track.clips.reduce((e, c) => Math.max(e, c.start + c.duration), 0);
          track.clips.push(clip);
        } else {
          const main = trackFor(p, "visual", true);
          clip.start = Number.MAX_SAFE_INTEGER;
          main.clips.push(clip);
          packTrack(main);
        }
        added.push(clip.id);
      }
    });
    set({ selection: added.slice(-1) });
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
