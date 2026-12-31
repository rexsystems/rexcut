import { create } from "zustand";
import type { FfmpegStatus, LutFile, UpdateInfo } from "./api";
import type { Question } from "./components/ConfirmDialog";
import type { BlurRegion, Clip, Media, MediaPatch, Project, ShapeStyle, TextStyle, Track, TrackKind, Transition } from "./types";
import {
  IMAGE_DEFAULT,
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
  trackKindFor,
} from "./lib/timeline";
import { clamp, uid } from "./lib/time";
import { shiftKeys } from "./lib/keyframes";
import * as edit from "./lib/edit";
import type { UserLut } from "./lib/look";
import { setEnd, sliceSource } from "./lib/retime";

export interface ClipboardItem {
  clip: Clip;
  main: boolean;
}

export interface MenuState {
  x: number;
  y: number;
  /** What was right-clicked: the selected clips (default), empty lane space, a track header, a marker or the ruler. */
  kind?: "clips" | "lane" | "track" | "marker" | "ruler" | "addTrack";
  trackId?: string;
  markerId?: string;
  /** Timeline time under the pointer. */
  t?: number;
}

/** Timeline editing tools, as in desktop editors. */
export type Tool = "select" | "razor" | "ripple" | "roll" | "slip" | "slide";

export const TOOLS: { id: Tool; name: string; key: string; hint: string }[] = [
  { id: "select", name: "Select", key: "V", hint: "Pick, move and trim clips. Drag empty space to select several." },
  { id: "razor", name: "Razor", key: "C", hint: "Click a clip to cut it there. Shift+click cuts every track." },
  { id: "ripple", name: "Ripple", key: "B", hint: "Trim an edge and move everything after it, so no gap is left." },
  { id: "roll", name: "Roll", key: "N", hint: "Drag the cut between two clips: one gets longer, the other shorter." },
  { id: "slip", name: "Slip", key: "Y", hint: "Drag a clip to show another part of its footage in the same place." },
  { id: "slide", name: "Slide", key: "U", hint: "Drag a clip between its neighbours; they shorten and lengthen to fit." },
];

/** What a drag on the timeline is doing, shown as a small label by the pointer. */
export interface DragTip {
  x: number;
  y: number;
  text: string;
}

/** A copy of the grabbed clip that rides under the pointer while the real clip waits in its slot. */
export interface DragGhost {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: string;
  label: string;
  image?: string | null;
  color?: string;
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
  /** Timeline tool in use. */
  tool: Tool;
  /** Playback speed and direction: 1 is normal, 2 double, -1 backwards (J/K/L). */
  rate: number;
  /** Snap edges to clips, the playhead and markers while dragging. */
  snap: boolean;
  /** Moved clips cut away what they land on instead of pushing it later. */
  overwrite: boolean;
  /** Clicking a clip also selects the clips linked to it. */
  linkedSelection: boolean;
  /** Play the in–out range over and over. */
  loop: boolean;
  /** Where files dragged in from the computer would land, for the drop guide. */
  osDrop: { trackId: string | null; t: number; count: number } | null;
  dragTip: DragTip | null;
  dragGhost: DragGhost | null;
  /** The clips being dragged right now, drawn lifted. */
  lifted: string[];
  /** A track or marker whose name is being typed in place. */
  renaming: { kind: "track" | "marker"; id: string } | null;
  /** The app window fills the screen, so its title bar offers Restore instead of Maximize. */
  maximized: boolean;
  /** A yes-or-no question waiting for its answer. */
  question: (Question & { resolve: (yes: boolean) => void }) | null;
  /** LUTs that are loaded, by id. */
  luts: Record<string, UserLut>;
  /** LUTs in the user's library. */
  lutFiles: LutFile[];
  /** Clip whose crop is being set on the picture. */
  cropping: string | null;
  /** Clip whose green screen color is being picked from the picture. */
  picking: string | null;
  /** A voice-over in progress; `since` is 0 until the microphone runs. */
  recording: { from: number; since: number; level: number } | null;
  /** Long work the user waits for, shown with its progress. */
  job: { label: string; progress: number; cancel?: () => void } | null;
  newVersion: UpdateInfo | null;
  /** Project whose earlier versions are listed. */
  versionsOf: { path: string; name: string } | null;
}

interface Actions {
  update: (recipe: (p: Project) => void, opts?: { history?: boolean }) => void;
  /** During a gesture: re-apply `recipe` to the snapshot taken by `begin`, so each move starts from the same state. */
  updateFromBase: (recipe: (p: Project) => void, opts?: { keepTracks?: boolean }) => void;
  begin: () => void;
  end: () => void;
  /** Throws away the gesture in progress and puts the project back as it was when it started. */
  cancel: () => void;
  undo: () => void;
  redo: () => void;
  loadProject: (p: Project, path: string | null) => void;
  addMedia: (list: Media[]) => void;
  patchMedia: (p: MediaPatch) => void;
  removeMedia: (id: string) => void;
  addMediaToTimeline: (mediaId: string, at?: { trackId?: string; start?: number; newTrack?: boolean }) => void;
  addText: (style?: Partial<TextStyle>) => void;
  addShape: (style: ShapeStyle) => void;
  /** Adds an area that hides what is under it. */
  addBlur: (mode: BlurRegion["mode"]) => void;
  /** Holds the frame under the playhead for a moment. */
  freezeFrame: () => void;
  /** Makes the speed change inside the clips, or steady again with null. The average speed stays. */
  setRamp: (ids: string[], ramp: number[] | null) => void;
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
  setTool: (t: Tool) => void;
  /** J/K/L: -1 plays backwards faster each press, 1 forwards faster, 0 stops. */
  shuttle: (dir: -1 | 0 | 1) => void;
  rippleDeleteSelected: () => void;
  closeGapAt: (trackId: string, t: number) => boolean;
  closeAllGaps: (trackId: string) => void;
  /** Cuts every unlocked track at the playhead. */
  splitAll: () => void;
  /** Cuts a clip at a time (razor tool). With `all`, every track under that time is cut. */
  razorAt: (clipId: string, t: number, all: boolean) => void;
  linkSelected: () => void;
  unlinkSelected: () => void;
  setSpeed: (ids: string[], speed: number) => void;
  setClipColor: (ids: string[], color: string | undefined) => void;
  /** Moves the selected free-track clips by dt seconds (Alt+arrows). */
  nudgeSelected: (dt: number) => void;
  selectAfter: (t: number, trackId?: string) => void;
  addMarker: (t?: number) => void;
  patchMarker: (id: string, patch: { t?: number; label?: string; color?: string }) => void;
  removeMarker: (id: string) => void;
  clearMarkers: () => void;
  jumpMarker: (dir: 1 | -1) => void;
  /** Sets the in (start) or out (end) point at the playhead. */
  markRange: (side: "start" | "end", t?: number) => void;
  /** In and out around the selected clips. */
  markSelection: () => void;
  clearRange: () => void;
  addTrack: (kind: TrackKind, at?: number) => void;
  deleteTrack: (id: string) => void;
  moveTrack: (id: string, to: number) => void;
  patchTrack: (id: string, patch: Partial<Pick<Track, "name" | "locked" | "solo" | "muted" | "hidden" | "height" | "duck">>, history?: boolean) => void;
  /** Places library items one after another from a time on a track (drops from the library or the computer). */
  placeMedia: (ids: string[], at: { trackId?: string | null; start: number }) => void;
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

const insertTrack = (p: Project, t: Track) => edit.insertTrack(p, t);

function normalize(p: Project, keepTracks = false) {
  // Drop empty tracks, but always keep the main track and one audio track as drop targets.
  // In the middle of a drag they stay, so rows do not jump around under the pointer.
  let audioKept = false;
  p.tracks = p.tracks.filter((t) => {
    if (keepTracks) return true;
    if (t.main || t.keep || t.clips.length > 0) return true;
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

/** Cached thumbnails and waveforms can arrive before the file they belong to; they wait here for it. */
const early = new Map<string, MediaPatch>();

export const useStore = create<Store>((set, get) => {
  /** Puts a clip above the picture at its time, on an overlay track that has room for it. */
  const addOverlay = (clip: Clip) => {
    get().update((p) => {
      let track = p.tracks.find((t) => t.kind === "visual" && !t.main && !t.locked);
      // Only the top overlay will do: on a lower one it could end up behind another clip.
      if (!track || collides(track, clip.start, clip.duration)) {
        track = newTrack("visual");
        insertTrack(p, track);
      }
      track.clips.push(clip);
    });
    set({ selection: [clip.id] });
  };
  return {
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
  tool: "select",
  rate: 1,
  snap: true,
  overwrite: false,
  linkedSelection: true,
  loop: false,
  osDrop: null,
  dragTip: null,
  dragGhost: null,
  lifted: [],
  renaming: null,
  maximized: false,
  question: null,
  luts: {},
  lutFiles: [],
  cropping: null,
  picking: null,
  recording: null,
  job: null,
  newVersion: null,
  versionsOf: null,

  update(recipe, opts) {
    const s = get();
    const next = clone(s.project);
    recipe(next);
    normalize(next);
    const history = opts?.history ?? s.txBase === null;
    set({ project: next, ...(history ? pushHistory(s, s.project) : { dirty: true }) });
  },

  updateFromBase(recipe, opts) {
    const s = get();
    const next = clone(s.txBase ?? s.project);
    recipe(next);
    normalize(next, opts?.keepTracks);
    set({ project: next, dirty: true });
  },

  begin() {
    if (!get().txBase) set({ txBase: get().project });
  },

  end() {
    const s = get();
    if (!s.txBase) return;
    if (s.txBase !== s.project) {
      // A drag may have kept an emptied track so the rows held still; tidy it away now.
      const tidy = clone(s.project);
      normalize(tidy);
      set({ project: tidy, ...pushHistory(s, s.txBase), txBase: null });
    } else set({ txBase: null });
  },

  cancel() {
    const s = get();
    if (!s.txBase) return;
    set({ project: s.txBase, txBase: null });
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
      media[m.id] = { ...media[m.id], ...m, ...early.get(m.id), missing: false };
      early.delete(m.id);
    }
    set({ media, mediaOrder: order });
  },

  patchMedia(p) {
    const s = get();
    const cur = s.media[p.id];
    if (!cur) {
      early.set(p.id, { ...early.get(p.id), ...p });
      return;
    }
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

  addShape(style) {
    addOverlay({ ...baseClip("shape", get().time, IMAGE_DEFAULT), shape: { ...style } });
  },

  addBlur(mode) {
    addOverlay({ ...baseClip("blur", get().time, IMAGE_DEFAULT), region: { mode, w: 0.25, h: 0.25, amount: 0.5 } });
  },

  freezeFrame() {
    const s = get();
    const over = (c: Clip) => c.kind === "video" && !c.freeze && s.time >= c.start && s.time <= c.start + c.duration;
    const picked = s.selection.map((id) => findClip(s.project, id)?.clip).find((c) => c && over(c));
    const clip = picked ?? s.project.tracks.find((t) => t.main)?.clips.find(over);
    if (!clip) return get().toast("info", "Move the playhead over a video clip to freeze a frame.");
    let id: string | null = null;
    get().update((p) => {
      id = edit.freezeFrame(p, clip.id, s.time, p.fps, s.media);
    });
    if (id) set({ selection: [id] });
  },

  setRamp(ids, ramp) {
    const chosen = new Set(ids);
    get().update((p) => {
      for (const t of p.tracks)
        for (const c of t.clips) {
          if (!chosen.has(c.id) || c.freeze || (c.kind !== "video" && c.kind !== "audio")) continue;
          if (ramp) c.ramp = [...ramp];
          else delete c.ramp;
        }
    });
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
    let newSel: string[] = [];
    get().update((p) => {
      newSel = edit.splitClipsAt(p, s.linkedSelection ? edit.withLinked(p, targets) : targets, t);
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
          setEnd(c, offset);
          c.fadeOut = Math.min(c.fadeOut, offset);
        } else {
          sliceSource(c, offset, c.duration);
          c.start = t;
          c.duration -= offset;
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
    if (!f || f.clip.kind !== "video" || f.clip.freeze || !m?.hasAudio) {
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
        ...(v.ramp ? { ramp: [...v.ramp] } : {}),
        ...(v.denoise ? { denoise: v.denoise } : {}),
        volume: v.volume || 1,
        fadeIn: v.fadeIn,
        fadeOut: v.fadeOut,
      };
      v.volume = 0;
      const link = uid("l");
      v.linkId = link;
      a.linkId = link;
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
      setEnd(g.clip, d);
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
    const s = get();
    // Clips on locked tracks can't be picked; linked clips come along unless linked selection is off.
    const free = ids.filter((id) => {
      const f = findClip(s.project, id);
      return f && !f.track.locked;
    });
    const picked = s.linkedSelection ? edit.withLinked(s.project, free) : free;
    if (!additive) return set({ selection: picked });
    const cur = new Set(s.selection);
    const turnOff = free.length > 0 && free.every((id) => cur.has(id));
    for (const id of picked) {
      if (turnOff) cur.delete(id);
      else cur.add(id);
    }
    set({ selection: [...cur] });
  },

  setTool(tool) {
    set({ tool });
  },

  shuttle(dir) {
    const s = get();
    if (dir === 0) return set({ playing: false, rate: 1 });
    const cur = s.playing ? s.rate : 0;
    // Same direction speeds up (1, 2, 4, 8); the other direction starts again at normal speed.
    const rate = Math.sign(cur) === dir ? clamp(cur * 2, -8, 8) : dir;
    set({ rate, playing: true });
  },

  rippleDeleteSelected() {
    const s = get();
    if (!s.selection.length) return;
    get().update((p) => edit.rippleDelete(p, s.selection));
    set({ selection: [] });
  },

  closeGapAt(trackId, t) {
    const track = get().project.tracks.find((x) => x.id === trackId);
    if (!track || track.locked || !edit.gapAt(track, t)) return false;
    get().update((p) => {
      const tr = p.tracks.find((x) => x.id === trackId);
      if (tr) edit.closeGap(tr, t);
    });
    return true;
  },

  closeAllGaps(trackId) {
    get().update((p) => {
      const tr = p.tracks.find((x) => x.id === trackId);
      if (tr && !tr.main && !tr.locked) edit.closeAllGaps(tr);
    });
  },

  splitAll() {
    const s = get();
    const ids = edit.clipsAt(s.project, s.time);
    if (!ids.length) {
      get().toast("info", "Nothing under the playhead to cut.");
      return;
    }
    let right: string[] = [];
    get().update((p) => {
      right = edit.splitClipsAt(p, ids, s.time);
    });
    set({ selection: right });
  },

  razorAt(clipId, t, all) {
    const s = get();
    const ids = all ? edit.clipsAt(s.project, t) : s.linkedSelection ? edit.withLinked(s.project, [clipId]) : [clipId];
    let right: string[] = [];
    get().update((p) => {
      right = edit.splitClipsAt(p, ids, t);
    });
    if (right.length) set({ selection: right });
  },

  linkSelected() {
    const s = get();
    if (s.selection.length < 2) return get().toast("info", "Select two or more clips to link them.");
    get().update((p) => void edit.linkClips(p, s.selection));
    get().toast("info", `Linked ${s.selection.length} clips. They now move and cut together.`);
  },

  unlinkSelected() {
    const s = get();
    get().update((p) => void edit.unlinkClips(p, s.selection));
  },

  setSpeed(ids, speed) {
    const media = get().media;
    get().update((p) => {
      for (const id of ids) edit.setClipSpeed(p, id, speed, media);
    });
  },

  setClipColor(ids, color) {
    const set_ = new Set(ids);
    get().update((p) => {
      for (const t of p.tracks)
        for (const c of t.clips)
          if (set_.has(c.id)) {
            if (color) c.color = color;
            else delete c.color;
          }
    });
  },

  nudgeSelected(dt) {
    const s = get();
    if (!s.selection.length) return;
    get().update((p) => void edit.moveClips(p, s.selection, dt, { overwrite: s.overwrite }));
  },

  selectAfter(t, trackId) {
    set({ selection: edit.clipsAfter(get().project, t, trackId) });
  },

  addMarker(t) {
    const at = t ?? get().time;
    get().update((p) => void edit.addMarker(p, at, "", edit.MARKER_COLORS[(p.markers?.length ?? 0) % edit.MARKER_COLORS.length]));
  },

  patchMarker(id, patch) {
    get().update((p) => {
      const m = p.markers?.find((x) => x.id === id);
      if (!m) return;
      Object.assign(m, patch);
      if (patch.t !== undefined) m.t = Math.max(0, patch.t);
      p.markers!.sort((a, b) => a.t - b.t);
    });
  },

  removeMarker(id) {
    get().update((p) => {
      p.markers = (p.markers ?? []).filter((m) => m.id !== id);
    });
  },

  clearMarkers() {
    get().update((p) => {
      p.markers = [];
    });
  },

  jumpMarker(dir) {
    const s = get();
    const m = edit.markerNear(s.project, s.time, dir);
    if (m) {
      s.setPlaying(false);
      set({ time: m.t });
    } else get().toast("info", dir > 0 ? "No marker after the playhead. Press M to add one." : "No marker before the playhead.");
  },

  markRange(side, t) {
    const s = get();
    const at = t ?? s.time;
    const cur = s.project.range ?? { start: 0, end: Math.max(projectDuration(s.project), at) };
    const next = side === "start" ? { start: at, end: Math.max(cur.end, at + MIN_CLIP) } : { start: Math.min(cur.start, at - MIN_CLIP), end: at };
    get().update((p) => {
      p.range = edit.cleanRange(next);
    });
  },

  markSelection() {
    const s = get();
    const span = edit.spanOf(s.project, s.selection);
    if (!span) return get().toast("info", "Select clips first, then press X to mark them.");
    get().update((p) => {
      p.range = span;
    });
  },

  clearRange() {
    if (!get().project.range) return;
    get().update((p) => {
      p.range = null;
    });
  },

  addTrack(kind, at) {
    get().update((p) => void edit.addTrack(p, kind, at));
  },

  deleteTrack(id) {
    const s = get();
    const t = s.project.tracks.find((x) => x.id === id);
    if (!t) return;
    if (t.main) return get().toast("info", "The main track can't be removed.");
    const gone = new Set(t.clips.map((c) => c.id));
    get().update((p) => void edit.deleteTrack(p, id));
    set({ selection: get().selection.filter((x) => !gone.has(x)) });
  },

  moveTrack(id, to) {
    get().update((p) => void edit.moveTrack(p, id, to));
  },

  patchTrack(id, patch, history = true) {
    get().update(
      (p) => {
        const t = p.tracks.find((x) => x.id === id);
        if (!t) return;
        Object.assign(t, patch);
        // A named or locked track is one the user cares about: keep it even when it empties.
        if (patch.name || patch.locked) t.keep = true;
      },
      { history },
    );
    if (patch.locked) {
      const t = get().project.tracks.find((x) => x.id === id);
      const gone = new Set(t?.clips.map((c) => c.id));
      set({ selection: get().selection.filter((x) => !gone.has(x)) });
    }
  },

  placeMedia(ids, at) {
    const s = get();
    const list = ids.map((id) => s.media[id]).filter((m): m is Media => !!m && !m.missing);
    if (!list.length) return;
    const added: string[] = [];
    get().update((p) => {
      let cursor = Math.max(0, at.start);
      let mainAt = cursor;
      for (const m of list) {
        const clip = clipFromMedia(m, cursor);
        const kind = trackKindFor(clip.kind);
        let track = at.trackId ? p.tracks.find((t) => t.id === at.trackId && t.kind === kind && !t.locked) : undefined;
        track ??= kind === "visual" && !at.trackId ? p.tracks.find((t) => t.main) : undefined;
        track ??= p.tracks.find((t) => t.kind === kind && !t.main && !t.locked && !collides(t, cursor, clip.duration));
        if (!track) {
          track = newTrack(kind);
          insertTrack(p, track);
        }
        if (track.main) {
          edit.insertOnMain(track, clip, mainAt);
          mainAt = clip.start + clip.duration + 1e-3;
        } else {
          clip.start = cursor;
          track.clips.push(clip);
          if (s.overwrite) edit.overwriteRange(track, clip.start, clip.start + clip.duration, new Set([clip.id]));
          else if (collides(track, clip.start, clip.duration, clip.id)) resolveOverlaps(track, clip.id);
          cursor = clip.start + clip.duration;
        }
        added.push(clip.id);
      }
    });
    set({ selection: added });
  },

  setTime(t) {
    set({ time: clamp(t, 0, Math.max(0, projectDuration(get().project))) });
  },

  setPlaying(v) {
    set({ playing: v, rate: 1 });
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
  };
});

export const selectedClip = (s: Store): Clip | null => {
  if (s.selection.length !== 1) return null;
  return findClip(s.project, s.selection[0])?.clip ?? null;
};
