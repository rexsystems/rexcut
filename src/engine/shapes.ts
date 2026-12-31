import type { Clip, ShapeStyle, ShapeType } from "../types";

/** Drawn with the system's emoji font, in the preview and in the export alike. */
const EMOJI_FONT = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';

const ACCENT = "#ff6b3d";
const base: Omit<ShapeStyle, "type" | "w" | "h"> = { fill: ACCENT, stroke: 0, strokeColor: "#000000" };

export const SHAPES: { type: ShapeType; name: string; style: ShapeStyle }[] = [
  { type: "arrow", name: "Arrow", style: { ...base, type: "arrow", w: 420, h: 170 } },
  { type: "line", name: "Line", style: { ...base, type: "line", w: 480, h: 14 } },
  { type: "rect", name: "Frame", style: { ...base, type: "rect", w: 480, h: 280, fill: null, stroke: 12, strokeColor: ACCENT } },
  { type: "ellipse", name: "Circle", style: { ...base, type: "ellipse", w: 320, h: 320, fill: null, stroke: 12, strokeColor: ACCENT } },
  { type: "bubble", name: "Speech", style: { ...base, type: "bubble", w: 460, h: 300, fill: "#ffffff" } },
  { type: "star", name: "Star", style: { ...base, type: "star", w: 320, h: 320, fill: "#ffd23f" } },
  { type: "check", name: "Check", style: { ...base, type: "check", w: 280, h: 240, fill: "#3ddc97" } },
  { type: "cross", name: "Cross", style: { ...base, type: "cross", w: 260, h: 260, fill: "#ff4d5e" } },
];

export const STICKERS = ["😂", "😭", "😱", "🤯", "😎", "💀", "🔥", "💯", "🎯", "👑", "🏆", "❤️", "👍", "👎", "👀", "💥", "⚡", "🚀", "🎮", "🎉"];

export const shapeName = (s: ShapeStyle) => (s.type === "emoji" ? (s.glyph ?? "Sticker") : (SHAPES.find((x) => x.type === s.type)?.name ?? "Shape"));

function polygon(ctx: CanvasRenderingContext2D, points: [number, number][]) {
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/** Outline of a shape centred on 0,0. */
function outline(ctx: CanvasRenderingContext2D, type: ShapeType, w: number, h: number) {
  const x = w / 2;
  const y = h / 2;
  ctx.beginPath();
  if (type === "ellipse") ctx.ellipse(0, 0, x, y, 0, 0, Math.PI * 2);
  else if (type === "arrow") {
    const head = Math.min(h * 0.9, w * 0.5);
    polygon(ctx, [[-x, -y * 0.38], [x - head, -y * 0.38], [x - head, -y], [x, 0], [x - head, y], [x - head, y * 0.38], [-x, y * 0.38]]);
  } else if (type === "star") {
    polygon(ctx, Array.from({ length: 10 }, (_, i) => {
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      const k = i % 2 ? 0.42 : 1;
      return [Math.cos(a) * x * k, Math.sin(a) * y * k];
    }));
  } else if (type === "bubble") {
    const foot = y * 0.62;
    polygon(ctx, [[-x, -y], [x, -y], [x, foot], [-x * 0.35, foot], [-x * 0.7, y], [-x * 0.68, foot], [-x, foot]]);
  } else if (type === "check") {
    polygon(ctx, [[-x, y * 0.1], [-x * 0.62, -y * 0.28], [-x * 0.22, y * 0.22], [x * 0.66, -y], [x, -y * 0.6], [-x * 0.22, y]]);
  } else if (type === "cross") {
    const a = 0.3;
    polygon(ctx, [[-x, -y * (1 - a)], [-x * (1 - a), -y], [0, -y * a], [x * (1 - a), -y], [x, -y * (1 - a)], [x * a, 0], [x, y * (1 - a)], [x * (1 - a), y], [0, y * a], [-x * (1 - a), y], [-x, y * (1 - a)], [-x * a, 0]]);
  } else ctx.rect(-x, -y, w, h);
}

/** Draws the shape centred on 0,0 at `unit` px per style px. */
export function paintShape(ctx: CanvasRenderingContext2D, s: ShapeStyle, unit: number) {
  const w = s.w * unit;
  const h = s.h * unit;
  if (s.type === "emoji") {
    ctx.save();
    ctx.scale(s.w / s.h, 1);
    ctx.font = `${h * 0.82}px ${EMOJI_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#ffffff";
    // Emoji fonts disagree about where a glyph sits, so it is centred by what it really covers.
    const m = ctx.measureText(s.glyph ?? "");
    ctx.fillText(s.glyph ?? "", 0, (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    ctx.restore();
    return;
  }
  const line = s.stroke * unit;
  // The outline is drawn inside the size, so a thick one does not grow the shape.
  outline(ctx, s.type, Math.max(1, w - line), Math.max(1, h - line));
  if (s.fill) {
    ctx.fillStyle = s.fill;
    ctx.fill();
  }
  if (line > 0) {
    ctx.lineWidth = line;
    ctx.lineJoin = s.type === "rect" || s.type === "line" ? "miter" : "round";
    ctx.strokeStyle = s.strokeColor;
    ctx.stroke();
  }
}

export function drawShape(ctx: CanvasRenderingContext2D, c: Clip, W: number, H: number) {
  if (!c.shape) return;
  ctx.save();
  ctx.translate(W / 2 + c.x * W, H / 2 + c.y * H);
  ctx.rotate((c.rotation * Math.PI) / 180);
  ctx.scale(c.scale * (c.flipH ? -1 : 1), c.scale);
  paintShape(ctx, c.shape, Math.min(W, H) / 1080);
  ctx.restore();
}
