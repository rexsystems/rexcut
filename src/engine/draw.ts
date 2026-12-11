import type { Clip, TextStyle } from "../types";
import { containSize } from "../lib/timeline";
import type { TextState } from "../lib/textAnim";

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

/** On-canvas box of a visual clip in canvas pixels; used for hit-testing and the selection frame. */
export function clipBox(c: Clip, W: number, H: number, srcW: number, srcH: number): Box {
  let w: number, h: number;
  if (c.kind === "text" && c.text) {
    const m = textMetrics(c.text, W, H);
    w = m.w;
    h = m.h;
  } else {
    [w, h] = containSize(srcW, srcH, W, H);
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

export function drawMedia(ctx: CanvasRenderingContext2D, c: Clip, source: CanvasImageSource, srcW: number, srcH: number, W: number, H: number) {
  const [w, h] = containSize(srcW, srcH, W, H);
  ctx.save();
  ctx.translate(W / 2 + c.x * W, H / 2 + c.y * H);
  ctx.rotate((c.rotation * Math.PI) / 180);
  ctx.scale(c.scale * (c.flipH ? -1 : 1), c.scale);
  const filters: string[] = [];
  // FFmpeg's eq brightness is additive; a multiplicative CSS brightness is a close visual match for small values.
  if (Math.abs(c.brightness) > 1e-3) filters.push(`brightness(${1 + c.brightness})`);
  if (Math.abs(c.contrast - 1) > 1e-3) filters.push(`contrast(${c.contrast})`);
  if (Math.abs(c.saturation - 1) > 1e-3) filters.push(`saturate(${c.saturation})`);
  if (filters.length) ctx.filter = filters.join(" ");
  ctx.drawImage(source, -w / 2, -h / 2, w, h);
  ctx.restore();
}

/** Renders one text clip to a transparent full-frame PNG for export. Fades are applied by FFmpeg. */
export async function textToPng(c: Clip, W: number, H: number, pad?: { width: number; height: number; scale: number } | null, state?: TextState | null): Promise<string> {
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
  drawText(ctx, c, W, H, state);
  return canvas.toDataURL("image/png");
}
