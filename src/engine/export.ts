import type { Media, Project } from "../types";
import { projectDuration } from "../lib/timeline";
import { textToPng } from "./draw";

export type Codec = "h264" | "hevc" | "av1" | "vp9" | "prores";
export type Quality = "high" | "medium" | "low";

export interface ExportSettings {
  output: string;
  width: number;
  height: number;
  fps: number;
  codec: Codec;
  quality: Quality;
  hardware: boolean;
  audioBitrate: number;
}

export const CODECS: { id: Codec; label: string; ext: string; note: string }[] = [
  { id: "h264", label: "H.264", ext: "mp4", note: "Plays everywhere" },
  { id: "hevc", label: "H.265 / HEVC", ext: "mp4", note: "Half the size of H.264, newer devices" },
  { id: "av1", label: "AV1", ext: "mp4", note: "Smallest files, slower to encode" },
  { id: "vp9", label: "VP9", ext: "webm", note: "WebM for the web" },
  { id: "prores", label: "ProRes 422", ext: "mov", note: "Editing master, very large files" },
];

/** Every audible clip on the timeline, in the shape the Rust audio mixer takes. Export and captions share it. */
export function audioClips(p: Project, media: Record<string, Media>) {
  const audio: unknown[] = [];
  for (const track of p.tracks) {
    if (track.muted) continue;
    for (const c of track.clips) {
      const m = c.mediaId ? media[c.mediaId] : undefined;
      if (m && !m.missing && m.hasAudio && (c.kind === "video" || c.kind === "audio") && c.volume > 0) {
        audio.push({ path: m.path, start: c.start, duration: c.duration, inPoint: c.inPoint, speed: c.speed, volume: c.volume, fadeIn: c.fadeIn, fadeOut: c.fadeOut });
      }
    }
  }
  return audio;
}

/** Flattens the timeline into what the Rust exporter needs: layers bottom-to-top plus audio clips. */
export async function buildExportRequest(p: Project, media: Record<string, Media>, s: ExportSettings) {
  const layers: unknown[] = [];
  const audio = audioClips(p, media);

  for (let i = p.tracks.length - 1; i >= 0; i--) {
    const track = p.tracks[i];
    for (const c of track.clips) {
      const found = c.mediaId ? media[c.mediaId] : undefined;
      // A file that went missing is left out rather than failing the whole export.
      const m = found && !found.missing ? found : undefined;
      const common = {
        start: c.start,
        duration: c.duration,
        inPoint: c.inPoint,
        speed: c.speed,
        opacity: c.opacity,
        x: c.x,
        y: c.y,
        scale: c.scale,
        rotation: c.rotation,
        flipH: c.flipH,
        brightness: c.brightness,
        contrast: c.contrast,
        saturation: c.saturation,
        fadeIn: c.fadeIn,
        fadeOut: c.fadeOut,
      };
      if (track.kind !== "audio" && !track.hidden) {
        if (c.kind === "text") {
          layers.push({ ...common, kind: "frame", png: await textToPng(c, s.width, s.height), opacity: 1, speed: 1, inPoint: 0 });
        } else if (m && (c.kind === "video" || c.kind === "image")) {
          layers.push({ ...common, kind: c.kind, path: m.path, srcWidth: m.width, srcHeight: m.height });
        }
      }
    }
  }

  return {
    output: s.output,
    width: s.width,
    height: s.height,
    fps: s.fps,
    duration: projectDuration(p),
    background: p.background,
    codec: s.codec,
    quality: s.quality,
    hardware: s.hardware,
    audioBitrate: s.audioBitrate,
    layers,
    audio,
  };
}
