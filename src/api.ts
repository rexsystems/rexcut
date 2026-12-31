import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { DenoiseLevel, Media, MediaPatch, PlaybackCaps } from "./types";

export interface FfmpegStatus {
  found: boolean;
  version: string;
  path: string;
  /** The copy of FFmpeg that ships inside the installer is in use. */
  bundled?: boolean;
  error?: string | null;
}

export interface ProjectSummary {
  path: string;
  name: string;
  width: number;
  height: number;
  duration: number;
  clips: number;
  modified: number;
  thumbUrl?: string | null;
}

export interface ExportProgress {
  progress: number;
  speed: number;
  etaSeconds?: number | null;
}

export interface Backup {
  /** When this version was saved, in milliseconds. */
  saved: number;
  duration: number;
  clips: number;
}

export interface LutFile {
  id: string;
  name: string;
}

export interface UpdateInfo {
  version: string;
  notes: string;
}

export type CaptionModelId = "tiny" | "base" | "small";

export interface CaptionModel {
  id: CaptionModelId;
  sizeMb: number;
  downloaded: boolean;
}

export interface CaptionLine {
  start: number;
  end: number;
  text: string;
  /** Times are in seconds on the timeline. */
  words: { text: string; start: number; end: number }[];
}

export interface TranscribeRequest {
  audio: unknown[];
  duration: number;
  model: CaptionModelId;
  language: string;
  translate: boolean;
  maxWords: number;
  maxSeconds: number;
}

export interface CaptionProgress {
  phase: "download" | "transcribe";
  progress: number;
}

export const isDesktop = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let capsCache: PlaybackCaps | null = null;

/** Asks the webview which codecs it can decode, so the backend only builds proxies when needed. */
export function playbackCaps(): PlaybackCaps {
  if (capsCache) return capsCache;
  const v = document.createElement("video");
  const a = document.createElement("audio");
  const can = (el: HTMLMediaElement, type: string) => el.canPlayType(type) !== "";
  capsCache = {
    mp4H264: can(v, 'video/mp4; codecs="avc1.640028"'),
    mp4Hevc: can(v, 'video/mp4; codecs="hvc1.1.6.L120.90"'),
    mp4Av1: can(v, 'video/mp4; codecs="av01.0.08M.08"'),
    webmVp8: can(v, 'video/webm; codecs="vp8"'),
    webmVp9: can(v, 'video/webm; codecs="vp9"'),
    webmAv1: can(v, 'video/webm; codecs="av01.0.08M.08"'),
    aac: can(a, 'audio/mp4; codecs="mp4a.40.2"'),
    mp3: can(a, "audio/mpeg"),
    opus: can(a, 'audio/ogg; codecs="opus"') || can(a, 'audio/webm; codecs="opus"'),
    vorbis: can(a, 'audio/ogg; codecs="vorbis"'),
    flac: can(a, "audio/flac"),
    wav: can(a, "audio/wav"),
  };
  return capsCache;
}

const desktopApi = {
  ffmpegStatus: () => invoke<FfmpegStatus>("ffmpeg_status"),
  importMedia: (paths: string[]) =>
    invoke<{ media: Media[]; errors: string[] }>("import_media", { paths, caps: playbackCaps() }),
  detectHardware: () => invoke<{ encoders: string[] }>("detect_hardware"),
  exportVideo: (request: unknown) => invoke<void>("export_video", { request }),
  cancelExport: () => invoke<void>("cancel_export"),
  saveProject: (path: string, contents: string, thumb: string | null) => invoke<void>("save_project", { path, contents, thumb }),
  loadProject: (path: string) => invoke<string>("load_project", { path }),
  listProjects: () => invoke<ProjectSummary[]>("list_projects"),
  newProjectPath: (name: string) => invoke<string>("new_project_path", { name }),
  projectsFolder: () => invoke<string>("projects_folder"),
  deleteProject: (path: string) => invoke<void>("delete_project", { path }),
  duplicateProject: (path: string) => invoke<string>("duplicate_project", { path }),
  revealPath: (path: string) => invoke<void>("reveal_path", { path }),
  captionModels: () => invoke<CaptionModel[]>("caption_models"),
  downloadCaptionModel: (model: CaptionModelId) => invoke<void>("download_caption_model", { model }),
  transcribeCaptions: (request: TranscribeRequest) => invoke<CaptionLine[]>("transcribe_captions", { request }),
  cancelCaptions: () => invoke<void>("cancel_captions"),
  listBackups: (path: string) => invoke<Backup[]>("list_backups", { path }),
  restoreBackup: (path: string, saved: number) => invoke<void>("restore_backup", { path, saved }),
  reverseClip: (path: string, start: number, duration: number) => invoke<string>("reverse_clip", { path, start, duration }),
  cancelReverse: () => invoke<void>("cancel_reverse"),
  denoiseAudio: (path: string, level: DenoiseLevel) => invoke<{ path: string; url: string }>("denoise_audio", { path, level, caps: playbackCaps() }),
  measureLoudness: (path: string, start: number, duration: number) => invoke<{ lufs: number; peak: number }>("measure_loudness", { path, start, duration }),
  readTextFile: (path: string) => invoke<string>("read_text_file", { path }),
  writeSubtitles: (path: string, contents: string) => invoke<void>("write_subtitles", { path, contents }),
  listLuts: () => invoke<LutFile[]>("list_luts"),
  addLut: (path: string) => invoke<LutFile>("add_lut", { path }),
  readLut: (id: string) => invoke<string>("read_lut", { id }),
  startRecording: () => invoke<void>("start_recording"),
  stopRecording: () => invoke<string>("stop_recording"),
  checkUpdate: () => invoke<UpdateInfo | null>("check_update"),
  installUpdate: () => invoke<void>("install_update"),
  openDownloadPage: () => invoke<void>("open_download_page"),
};

/**
 * Stand-in used when the UI runs in a plain browser (`pnpm dev`): projects live in
 * localStorage so the editor can be tried with text clips. Media and export need the desktop app.
 */
function browserApi(): typeof desktopApi {
  const PREFIX = "rexcut.web.project:";
  const THUMB = "rexcut.web.thumb:";
  const read = (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  };
  const write = (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      /* quota or privacy mode: the project just is not kept */
    }
  };
  const keys = () => {
    const out: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(PREFIX)) out.push(k.slice(PREFIX.length));
      }
    } catch {
      /* ignore */
    }
    return out;
  };
  const needsDesktop = () => Promise.reject(new Error("this needs the RexCut desktop app"));
  const newPath = (name: string) => {
    const base = name.trim() || "Untitled project";
    let path = `${base}.rexcut`;
    for (let n = 2; read(PREFIX + path) !== null; n++) path = `${base} ${n}.rexcut`;
    return path;
  };
  return {
    ffmpegStatus: async () => ({ found: false, version: "", path: "", error: "browser" }),
    importMedia: needsDesktop,
    detectHardware: async () => ({ encoders: [] }),
    exportVideo: needsDesktop,
    cancelExport: async () => {},
    saveProject: async (path, contents, thumb) => {
      const data = JSON.parse(contents);
      write(PREFIX + path, JSON.stringify({ modified: Date.now(), data }));
      if (thumb) write(THUMB + path, thumb);
    },
    loadProject: async (path) => {
      const raw = read(PREFIX + path);
      if (!raw) throw new Error("project not found");
      return JSON.stringify(JSON.parse(raw).data);
    },
    listProjects: async () =>
      keys()
        .map((path) => {
          const { modified, data } = JSON.parse(read(PREFIX + path)!);
          const p = data.project;
          let duration = 0;
          let clips = 0;
          for (const t of p.tracks) for (const c of t.clips) (clips++, (duration = Math.max(duration, c.start + c.duration)));
          return { path, name: p.name, width: p.width, height: p.height, duration, clips, modified, thumbUrl: read(THUMB + path) };
        })
        .sort((a, b) => b.modified - a.modified),
    newProjectPath: async (name) => newPath(name),
    projectsFolder: async () => "this browser",
    deleteProject: async (path) => {
      try {
        localStorage.removeItem(PREFIX + path);
        localStorage.removeItem(THUMB + path);
      } catch {
        /* ignore */
      }
    },
    duplicateProject: async (path) => {
      const { data } = JSON.parse(read(PREFIX + path) ?? "null") ?? {};
      if (!data) throw new Error("project not found");
      data.project.name = `${data.project.name} copy`;
      const out = newPath(data.project.name);
      write(PREFIX + out, JSON.stringify({ modified: Date.now(), data }));
      return out;
    },
    revealPath: needsDesktop,
    captionModels: async () => [],
    downloadCaptionModel: needsDesktop,
    transcribeCaptions: needsDesktop,
    cancelCaptions: async () => {},
    listBackups: async () => [],
    restoreBackup: needsDesktop,
    reverseClip: needsDesktop,
    cancelReverse: async () => {},
    denoiseAudio: needsDesktop,
    measureLoudness: needsDesktop,
    readTextFile: needsDesktop,
    writeSubtitles: needsDesktop,
    listLuts: async () => [],
    addLut: needsDesktop,
    readLut: needsDesktop,
    startRecording: needsDesktop,
    stopRecording: needsDesktop,
    checkUpdate: async () => null,
    installUpdate: needsDesktop,
    openDownloadPage: needsDesktop,
  };
}

export const api = isDesktop() ? desktopApi : browserApi();

export function onMediaUpdate(cb: (p: MediaPatch) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return Promise.resolve(() => {});
  return listen<MediaPatch>("media-update", (e) => cb(e.payload));
}

export function onExportProgress(cb: (p: ExportProgress) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return Promise.resolve(() => {});
  return listen<ExportProgress>("export-progress", (e) => cb(e.payload));
}

export function onCaptionProgress(cb: (p: CaptionProgress) => void): Promise<UnlistenFn> {
  if (!isDesktop()) return Promise.resolve(() => {});
  return listen<CaptionProgress>("caption-progress", (e) => cb(e.payload));
}

const onNumber = (event: string) => (cb: (v: number) => void): Promise<UnlistenFn> => (isDesktop() ? listen<number>(event, (e) => cb(e.payload)) : Promise.resolve(() => {}));

export const onReverseProgress = onNumber("reverse-progress");
export const onRecordLevel = onNumber("record-level");
export const onUpdateProgress = onNumber("update-progress");

export const MEDIA_EXTENSIONS = [
  "mp4", "mov", "m4v", "mkv", "webm", "avi", "wmv", "flv", "mpg", "mpeg", "ts", "mts", "m2ts", "3gp", "ogv", "mxf", "vob", "f4v", "dv", "y4m", "gif",
  "mp3", "wav", "aac", "m4a", "flac", "ogg", "oga", "opus", "wma", "aiff", "aif", "alac", "ac3", "amr",
  "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "jxl", "tga", "exr", "dpx", "psd", "svg",
];
