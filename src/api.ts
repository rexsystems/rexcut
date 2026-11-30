import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { Media, MediaPatch, PlaybackCaps } from "./types";

export interface FfmpegStatus {
  found: boolean;
  version: string;
  path: string;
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

export const api = {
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
};

export function onMediaUpdate(cb: (p: MediaPatch) => void): Promise<UnlistenFn> {
  return listen<MediaPatch>("media-update", (e) => cb(e.payload));
}

export function onExportProgress(cb: (p: ExportProgress) => void): Promise<UnlistenFn> {
  return listen<ExportProgress>("export-progress", (e) => cb(e.payload));
}

export const MEDIA_EXTENSIONS = [
  "mp4", "mov", "m4v", "mkv", "webm", "avi", "wmv", "flv", "mpg", "mpeg", "ts", "mts", "m2ts", "3gp", "ogv", "mxf", "vob", "f4v", "dv", "y4m", "gif",
  "mp3", "wav", "aac", "m4a", "flac", "ogg", "oga", "opus", "wma", "aiff", "aif", "alac", "ac3", "amr",
  "png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "heic", "heif", "avif", "jxl", "tga", "exr", "dpx", "psd", "svg",
];
