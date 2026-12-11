import type { Clip, Media, Project } from "../types";
import { clipHandles, cutBefore, overlaps, projectDuration } from "../lib/timeline";
import { textToPng } from "./draw";
import { KEY_PROPS, keysOf, maxScale } from "../lib/keyframes";

/** How much bigger than the canvas a moving text is drawn; the same limits as `oversample` in export.rs. */
const oversample = (s: number) => Math.min(2, Math.max(1, s));

/** The padded frame size export.rs uses for a moving layer (`padded`). */
function padded(w: number, h: number, s: number): [number, number] {
  const grow = (v: number) => v + 2 * Math.max(0, Math.ceil((v * (s - 1)) / 2));
  return [grow(w), grow(h)];
}

/** Keyframes in the shape export.rs reads, or null when nothing is animated. */
function keyframesFor(c: Clip) {
  if (!c.keyframes) return null;
  const out: Record<string, { t: number; v: number; ease: string }[]> = {};
  for (const p of KEY_PROPS) {
    const k = keysOf(c, p);
    if (k) out[p] = k.map((x) => ({ t: x.t, v: x.v, ease: x.ease ?? "smooth" }));
  }
  return Object.keys(out).length ? out : null;
}

const moves = (c: Clip) => !!(keysOf(c, "x") || keysOf(c, "y") || keysOf(c, "scale") || keysOf(c, "rotation"));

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
    if (track.kind === "audio" || track.hidden) continue;
    for (const [ci, c] of track.clips.entries()) {
      const found = c.mediaId ? media[c.mediaId] : undefined;
      // A file that went missing is left out rather than failing the whole export.
      const m = found && !found.missing ? found : undefined;
      // Transitions on the main track: the clip shows a little before and after itself (see clipHandles).
      const { lead, tail } = clipHandles(track, ci);
      const into = cutBefore(track, ci);
      const out = cutBefore(track, ci + 1);
      const common = {
        start: c.start - lead,
        duration: c.duration + lead + tail,
        lead,
        tail,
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
        transitionIn: into && overlaps(into.kind) ? into : null,
        transitionOut: out && overlaps(out.kind) ? out : null,
        keyframes: keyframesFor(c),
      };
      if (c.kind === "text") {
        // Text is drawn by the same code as the preview. Still text carries its place, size, angle,
        // mirror and opacity in the picture; moving text is drawn plain and FFmpeg moves it.
        const animatedOpacity = !!keysOf(c, "opacity");
        if (moves(c)) {
          const k = oversample(maxScale(c));
          const [pw, ph] = padded(s.width, s.height, k);
          const plain = { ...c, x: 0, y: 0, rotation: 0, scale: 1, opacity: animatedOpacity ? 1 : c.opacity };
          layers.push({ ...common, kind: "frame", png: await textToPng(plain, s.width, s.height, { width: pw, height: ph, scale: k }), frameScale: k, opacity: 1, flipH: false, speed: 1, inPoint: 0 });
        } else {
          layers.push({ ...common, kind: "frame", png: await textToPng(animatedOpacity ? { ...c, opacity: 1 } : c, s.width, s.height), opacity: 1, flipH: false, speed: 1, inPoint: 0 });
        }
      } else if (m && c.kind === "image") {
        layers.push({ ...common, kind: c.kind, path: m.path, srcWidth: m.width, srcHeight: m.height });
      } else if (m && c.kind === "video") {
        // Where the handles run past the ends of the file, the first or last frame is held, as in the preview.
        let from = c.inPoint - lead * c.speed;
        let to = c.inPoint + (c.duration + tail) * c.speed;
        const holdStart = Math.max(0, -from) / c.speed;
        const holdEnd = m.duration > 0 ? Math.max(0, to - m.duration) / c.speed : 0;
        from = Math.max(0, from);
        to = m.duration > 0 ? Math.min(m.duration, to) : to;
        layers.push({ ...common, kind: "video", inPoint: from, holdStart, holdEnd, path: m.path, srcWidth: m.width, srcHeight: m.height });
      }
    }
    // Fades through a colour sit right above the main track.
    if (track.main) {
      for (let ci = 1; ci < track.clips.length; ci++) {
        const cut = cutBefore(track, ci);
        if (!cut || overlaps(cut.kind)) continue;
        layers.push({ kind: "color", color: cut.kind === "dipBlack" ? "#000000" : "#ffffff", start: cut.at - cut.duration / 2, duration: cut.duration, dip: true });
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
