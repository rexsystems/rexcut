import type { BlurRegion, Clip, Crop, TextStyle } from "../types";
import { containSize } from "../lib/timeline";
import type { Look } from "../lib/look";
import type { TextState } from "../lib/textAnim";
import type { Gpu, Source } from "./gpu";
import { drawShape } from "./shapes";

/** Shared by the preview and the exporter so text looks identical in both. */
export const FONT_STACKS: Record<string, string> = {
  "system-ui": 'system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, sans-serif',
  serif: 'Georgia, "Times New Roman", "DejaVu Serif", serif',
  mono: 'ui-monospace, "SF Mono", Consolas, "DejaVu Sans Mono", monospace',
  rounded: '"Arial Rounded MT Bold", "Nunito", "Comfortaa", "Segoe UI", sans-serif',
  condensed: '"Arial Narrow", "Roboto Condensed", "DejaVu Sans Condensed", sans-serif',
  impact: 'Impact, "Anton", "Oswald", "Arial Black", sans-serif',
};

export const FONT_LABELS: Record<string, string> = {
  "system-ui": "Sans",
  serif: "Serif",
  mono: "Mono",
  rounded: "Rounded",
  condensed: "Condensed",
  impact: "Impact",
};

function fontString(t: TextStyle, px: number) {
  return `${t.italic ? "italic " : ""}${t.bold ? 700 : 500} ${px}px ${FONT_STACKS[t.font] ?? FONT_STACKS["system-ui"]}`;
}

export interface Box {
  cx: number;
  cy: number;
  w: number;
  h: number;
  rotation: number;
}

let measureCtx: CanvasRenderingContext2D | null = null;
function mctx() {
  measureCtx ??= document.createElement("canvas").getContext("2d")!;
  return measureCtx;
}

/** Text sizes are defined against a 1080 px short side, so a title looks the same in 16:9 and 9:16. */
const unit = (W: number, H: number) => Math.min(W, H) / 1080;

/** Unscaled text block size on a W×H canvas. */
function textMetrics(t: TextStyle, W: number, H: number) {
  const px = t.size * unit(W, H);
  const ctx = mctx();
  ctx.font = fontString(t, px);
  const lines = t.content.split("\n");
  const lineH = px * 1.2;
  const widths = lines.map((l) => ctx.measureText(l || " ").width);
  const pad = t.background ? px * 0.35 : 0;
  return { px, lines, lineH, widths, w: Math.max(1, ...widths) + pad * 2 + t.stroke * unit(W, H) * 2, h: lines.length * lineH + pad * 2, pad };
}

export const NO_CROP: Crop = { l: 0, t: 0, r: 0, b: 0 };

/** Size in px of what is left of a source after its crop. */
export function croppedSize(crop: Crop | undefined, w: number, h: number): [number, number] {
  const c = crop ?? NO_CROP;
  return [Math.max(2, w * (1 - c.l - c.r)), Math.max(2, h * (1 - c.t - c.b))];
}

/**
 * Where a blur area sits, in whole even px. It never leaves the canvas, because the exporter can only cut
 * its picture from inside the frame.
 */
export function regionBox(c: Clip, r: BlurRegion, W: number, H: number): { x: number; y: number; w: number; h: number } {
  const even = (v: number, max: number) => Math.min(max - (max % 2), Math.max(8, Math.round(v / 2) * 2));
  const w = even(r.w * c.scale * W, W);
  const h = even(r.h * c.scale * H, H);
  const at = (centre: number, size: number, max: number) => Math.max(0, Math.min(max - size, centre - size / 2));
  return { x: at(W / 2 + c.x * W, w, W), y: at(H / 2 + c.y * H, h, H), w, h };
}

/** Blur sigma in px, and pixelate block size in px, for a strength from 0 to 1. Shared with the exporter. */
export const regionSigma = (amount: number, W: number, H: number) => (3 + amount * 45) * unit(W, H);
export const regionBlock = (amount: number, W: number, H: number) => (8 + amount * 72) * unit(W, H);

/** On-canvas box of a visual clip in canvas pixels; used for hit-testing and the selection frame. */
export function clipBox(c: Clip, W: number, H: number, srcW: number, srcH: number): Box {
  let w: number, h: number;
  if (c.kind === "text" && c.text) {
    const m = textMetrics(c.text, W, H);
    w = m.w;
    h = m.h;
  } else if (c.kind === "shape" && c.shape) {
    w = c.shape.w * unit(W, H);
    h = c.shape.h * unit(W, H);
  } else if (c.kind === "blur" && c.region) {
    const b = regionBox(c, c.region, W, H);
    return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, w: b.w, h: b.h, rotation: 0 };
  } else {
    [w, h] = containSize(...croppedSize(c.crop, srcW, srcH), W, H);
  }
  return { cx: W / 2 + c.x * W, cy: H / 2 + c.y * H, w: w * c.scale, h: h * c.scale, rotation: c.rotation };
}

export function drawText(ctx: CanvasRenderingContext2D, c: Clip, W: number, H: number, state?: TextState | null) {
  const t = c.text;
  if (!t || !t.content) return;
  const m = textMetrics(t, W, H);
  ctx.save();
  ctx.translate(W / 2 + c.x * W, H / 2 + c.y * H);
  ctx.rotate((c.rotation * Math.PI) / 180);
  ctx.scale(c.scale * (c.flipH ? -1 : 1), c.scale);
  ctx.font = fontString(t, m.px);
  ctx.textBaseline = "middle";
  ctx.textAlign = t.align;

  if (t.background) {
    ctx.fillStyle = t.background;
    const r = m.px * 0.2;
    ctx.beginPath();
    ctx.roundRect(-m.w / 2, -m.h / 2, m.w, m.h, r);
    ctx.fill();
  }

  const innerW = m.w - m.pad * 2 - t.stroke * unit(W, H) * 2;
  const ax = t.align === "left" ? -innerW / 2 : t.align === "right" ? innerW / 2 : 0;
  const top = -m.h / 2 + m.pad + m.lineH / 2;
  const piece = (text: string, x: number, y: number, color: string) => {
    if (t.stroke > 0) {
      ctx.lineJoin = "round";
      ctx.lineWidth = t.stroke * unit(W, H) * 2;
      ctx.strokeStyle = t.strokeColor;
      ctx.strokeText(text, x, y);
    }
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };

  if (!t.anim?.words || !state) {
    m.lines.forEach((line, i) => piece(line, ax, top + i * m.lineH, t.color));
    ctx.restore();
    return;
  }

  // Animated words: the layout stays that of the whole text, so nothing shifts as words come in.
  ctx.textAlign = "left";
  const lit = t.anim.color ?? "#ffd23f";
  let word = 0;
  let chars = state.chars ?? Infinity;
  m.lines.forEach((line, i) => {
    const y = top + i * m.lineH;
    const lw = m.widths[i];
    let x = t.align === "left" ? -innerW / 2 : t.align === "right" ? innerW / 2 - lw : -lw / 2;
    for (const part of line.split(/(\s+)/)) {
      if (!part) continue;
      const space = /^\s+$/.test(part);
      const width = ctx.measureText(part).width;
      if (chars <= 0) break;
      const text = part.length > chars ? part.slice(0, chars) : part;
      chars -= part.length;
      if (!space) {
        const hidden = state.shown !== undefined && word >= state.shown;
        if (!hidden) piece(text, x, y, state.active === word ? lit : t.color);
        word++;
      }
      x += width;
    }
  });
  ctx.restore();
}

export function drawMedia(ctx: CanvasRenderingContext2D, c: Clip, source: Source, srcW: number, srcH: number, W: number, H: number, fx?: { look: Look | null; gpu: Gpu | null }) {
  const crop = c.crop ?? NO_CROP;
  const [cw, ch] = croppedSize(c.crop, srcW, srcH);
  const [w, h] = containSize(cw, ch, W, H);
  ctx.save();
  ctx.translate(W / 2 + c.x * W, H / 2 + c.y * H);
  ctx.rotate((c.rotation * Math.PI) / 180);
  ctx.scale(c.scale * (c.flipH ? -1 : 1), c.scale);
  if (fx?.look && fx.gpu && !fx.gpu.lost) {
    // No more pixels than the source has or the canvas can show.
    const k = Math.min(1, Math.max(0.05, (w * Math.max(1, c.scale)) / cw));
    const out = fx.gpu.apply(source, fx.look, [crop.l, crop.t, 1 - crop.l - crop.r, 1 - crop.t - crop.b], Math.max(2, Math.round(cw * k)), Math.max(2, Math.round(ch * k)));
    ctx.drawImage(out, -w / 2, -h / 2, w, h);
  } else ctx.drawImage(source, crop.l * srcW, crop.t * srcH, cw, ch, -w / 2, -h / 2, w, h);
  ctx.restore();
}

let scratch: HTMLCanvasElement | null = null;

/** Blurs or pixelates what is already on the canvas under the clip's area. */
export function drawRegion(ctx: CanvasRenderingContext2D, c: Clip, W: number, H: number, gpu: Gpu | null) {
  const r = c.region;
  if (!r) return;
  const b = regionBox(c, r, W, H);
  scratch ??= document.createElement("canvas");
  const sctx = scratch.getContext("2d")!;
  const small = r.mode === "pixelate" || !gpu || gpu.lost;
  const block = r.mode === "pixelate" ? regionBlock(r.amount, W, H) : regionSigma(r.amount, W, H) * 1.5;
  scratch.width = small ? Math.max(1, Math.round(b.w / block)) : b.w;
  scratch.height = small ? Math.max(1, Math.round(b.h / block)) : b.h;
  sctx.imageSmoothingQuality = "high";
  sctx.drawImage(ctx.canvas, b.x, b.y, b.w, b.h, 0, 0, scratch.width, scratch.height);
  const out = small ? scratch : gpu.blur(scratch, regionSigma(r.amount, W, H));
  ctx.save();
  if (r.round) {
    ctx.beginPath();
    ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
    ctx.clip();
  }
  ctx.imageSmoothingEnabled = r.mode !== "pixelate";
  ctx.drawImage(out, 0, 0, out.width, out.height, b.x, b.y, b.w, b.h);
  ctx.restore();
}

/** White ellipse on nothing, the shape of a round blur area for the exporter. */
export function ellipsePng(w: number, h: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  ctx.fill();
  return canvas.toDataURL("image/png");
}

/** Renders one text or shape clip to a transparent full-frame PNG for export. Fades are applied by FFmpeg. */
export async function clipToPng(c: Clip, W: number, H: number, pad?: { width: number; height: number; scale: number } | null, state?: TextState | null): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = pad?.width ?? W;
  canvas.height = pad?.height ?? H;
  const ctx = canvas.getContext("2d")!;
  ctx.globalAlpha = c.opacity;
  // For moving text: a bigger canvas, drawn larger around its centre, so FFmpeg can grow it without blur.
  if (pad) {
    ctx.translate(pad.width / 2, pad.height / 2);
    ctx.scale(pad.scale, pad.scale);
    ctx.translate(-W / 2, -H / 2);
  }
  if (c.kind === "shape") drawShape(ctx, c, W, H);
  else drawText(ctx, c, W, H, state);
  return canvas.toDataURL("image/png");
}
