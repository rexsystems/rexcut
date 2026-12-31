import type { Clip, KeyProp, Keyframe, Media, Project } from "../types";
import { clipHandles, cutBefore, overlaps, projectDuration } from "../lib/timeline";
import { duckSteps } from "../lib/duck";
import { audible } from "../lib/edit";
import { lookOf, toCube, type UserLut } from "../lib/look";
import { partsOf } from "../lib/retime";
import { clipToPng, croppedSize, ellipsePng, regionBlock, regionBox, regionSigma } from "./draw";
import { KEY_PROPS, keysOf, maxScale, propAt } from "../lib/keyframes";
import { POP, popAlpha, popScale, stateChanges, type TextState } from "../lib/textAnim";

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

/** The pop-in folded into scale and opacity keyframes, sampled once per frame, so FFmpeg draws it exactly as the preview does. */
function withPop(c: Clip, fps: number): Clip {
  const out: Clip = { ...c, keyframes: { ...(c.keyframes ?? {}) } };
  const props: [KeyProp, (t: number) => number][] = [
    ["scale", popScale],
    ["opacity", popAlpha],
  ];
  for (const [prop, factor] of props) {
    const keys: Keyframe[] = [];
    for (let f = 0; f / fps < POP; f++) keys.push({ t: f / fps, v: propAt(c, prop, c.start + f / fps) * factor(f / fps), ease: "linear" });
    const own = keysOf(c, prop) ?? [];
    const before = own.filter((x) => x.t <= POP);
    keys.push({ t: POP, v: propAt(c, prop, c.start + POP), ease: before.length ? (before[before.length - 1].ease ?? "smooth") : "linear" });
    out.keyframes![prop] = [...keys, ...own.filter((x) => x.t > POP + 1e-6)];
  }
  return out;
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
    if (!audible(p, track)) continue;
    for (const c of track.clips) {
      const m = c.mediaId ? media[c.mediaId] : undefined;
      if (m && !m.missing && m.hasAudio && (c.kind === "video" || c.kind === "audio") && c.volume > 0) {
        if (c.freeze) continue;
        audio.push({
          path: (c.denoise && m.clean?.[c.denoise]?.path) || m.path,
          start: c.start,
          duration: c.duration,
          inPoint: c.inPoint,
          speed: c.speed,
          parts: c.ramp?.length ? partsOf(c).map((x) => ({ from: x.inPoint - c.inPoint, duration: x.duration, speed: x.speed })) : [],
          volume: c.volume,
          gains: duckSteps(p, media, track, c),
          fadeIn: c.fadeIn,
          fadeOut: c.fadeOut,
        });
      }
    }
  }
  return audio;
}

/** The footage a ramped clip runs through, from `lead` before it to `tail` after it, as stretches of constant speed. */
function warpOf(c: Clip, lead: number, tail: number, length: number) {
  const parts = partsOf(c);
  const first = parts[0];
  const last = parts[parts.length - 1];
  first.inPoint -= lead * first.speed;
  first.duration += lead;
  last.duration += tail;
  // Where the file has no more footage, its first or last frame is held.
  const holdStart = Math.max(0, -first.inPoint) / first.speed;
  first.inPoint += holdStart * first.speed;
  first.duration -= holdStart;
  const over = length > 0 ? Math.max(0, last.inPoint + last.duration * last.speed - length) / last.speed : 0;
  last.duration -= over;
  return { inPoint: first.inPoint, holdStart, holdEnd: over, warp: parts.map((x) => ({ source: x.duration * x.speed, speed: x.speed })) };
}

/** Flattens the timeline into what the Rust exporter needs: layers bottom-to-top plus audio clips. */
export async function buildExportRequest(p: Project, media: Record<string, Media>, luts: Record<string, UserLut>, s: ExportSettings) {
  const layers: unknown[] = [];
  const audio = audioClips(p, media);
  const looks: Record<string, { color: string; alpha: string | null }> = {};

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
        blend: c.blend && c.blend !== "normal" ? c.blend : null,
        fadeIn: c.fadeIn,
        fadeOut: c.fadeOut,
        transitionIn: into && overlaps(into.kind) ? into : null,
        transitionOut: out && overlaps(out.kind) ? out : null,
        keyframes: keyframesFor(c),
      };
      const picture = () => {
        const look = lookOf(c, luts);
        if (look) looks[look.id] ??= { color: toCube(look, "color"), alpha: look.keyed ? toCube(look, "alpha") : null };
        const [srcWidth, srcHeight] = croppedSize(c.crop, m!.width, m!.height);
        return { ...common, path: m!.path, srcWidth: Math.round(srcWidth), srcHeight: Math.round(srcHeight), crop: c.crop ?? null, look: look?.id ?? null };
      };
      if (c.kind === "blur" && c.region) {
        const b = regionBox(c, c.region, s.width, s.height);
        const block = regionBlock(c.region.amount, s.width, s.height);
        layers.push({
          ...common,
          kind: "blur",
          srcWidth: b.w,
          srcHeight: b.h,
          pixelate: c.region.mode === "pixelate" ? [Math.max(1, Math.round(b.w / block)), Math.max(1, Math.round(b.h / block))] : null,
          sigma: regionSigma(c.region.amount, s.width, s.height),
          png: c.region.round ? ellipsePng(b.w, b.h) : null,
          blend: null,
        });
      } else if (c.kind === "text" || c.kind === "shape") {
        // Text is drawn by the same code as the preview. Still text carries its place, size, angle,
        // mirror and opacity in the picture; moving text (keyframes or a pop-in) is drawn plain and
        // FFmpeg moves it. Word animations become a run of pictures, one for each change.
        const tc = c.text?.anim?.pop ? withPop(c, s.fps) : c;
        const plainOpacity = keysOf(tc, "opacity") ? 1 : tc.opacity;
        const k = moves(tc) ? oversample(maxScale(tc)) : 0;
        const [pw, ph] = padded(s.width, s.height, k || 1);
        const draw = (st: TextState | null) =>
          k ? clipToPng({ ...tc, x: 0, y: 0, rotation: 0, scale: 1, opacity: plainOpacity }, s.width, s.height, { width: pw, height: ph, scale: k }, st) : clipToPng({ ...tc, opacity: plainOpacity }, s.width, s.height, null, st);
        const changes = c.kind === "text" ? stateChanges(c, s.fps) : [{ at: 0, state: null }];
        const pngs: string[] = [];
        for (const ch of changes) pngs.push(await draw(ch.state));
        layers.push({
          ...common,
          keyframes: keyframesFor(tc),
          kind: "frame",
          png: pngs[0],
          states: changes.length > 1 ? changes.map((ch, i) => ({ at: lead + ch.at, png: pngs[i] })) : [],
          frameScale: k || 1,
          opacity: 1,
          flipH: false,
          speed: 1,
          inPoint: 0,
        });
      } else if (m && c.kind === "image") {
        layers.push({ ...picture(), kind: "image" });
      } else if (m && c.kind === "video" && c.freeze) {
        layers.push({ ...picture(), kind: "video", freeze: true, speed: 1 });
      } else if (m && c.kind === "video" && c.ramp?.length) {
        layers.push({ ...picture(), kind: "video", ...warpOf(c, lead, tail, m.duration) });
      } else if (m && c.kind === "video") {
        // Where the handles run past the ends of the file, the first or last frame is held, as in the preview.
        let from = c.inPoint - lead * c.speed;
        let to = c.inPoint + (c.duration + tail) * c.speed;
        const holdStart = Math.max(0, -from) / c.speed;
        const holdEnd = m.duration > 0 ? Math.max(0, to - m.duration) / c.speed : 0;
        from = Math.max(0, from);
        to = m.duration > 0 ? Math.min(m.duration, to) : to;
        layers.push({ ...picture(), kind: "video", inPoint: from, holdStart, holdEnd });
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
    looks,
    audio,
  };
}
