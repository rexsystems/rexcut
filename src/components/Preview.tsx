import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { mixPeak } from "../lib/duck";
import { selectedClip, useStore } from "../store";
import { PreviewEngine } from "../engine/preview";
import { NO_CROP, clipBox } from "../engine/draw";
import { animated, setPropAt } from "../lib/keyframes";
import { ASPECT_PRESETS, clipEnd, containSize, isVisual, projectDuration } from "../lib/timeline";
import { formatTime } from "../lib/time";
import { IconFrameBack, IconFrameForward, IconFullscreen, IconPause, IconPlay } from "./Icons";
import { RatioIcon, Select } from "./Select";

/** Preview renders at most this many pixels on the long side; enough for a sharp monitor without wasting GPU. */
const MAX_PREVIEW = 1920;

export function Preview() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<PreviewEngine | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const width = useStore((s) => s.project.width);
  const height = useStore((s) => s.project.height);
  const cropping = useStore((s) => s.cropping);
  const selection = useStore((s) => s.selection);

  // Cropping and picking a color belong to the selected clip and end with it.
  useEffect(() => {
    const s = useStore.getState();
    if (s.cropping && !selection.includes(s.cropping)) s.set({ cropping: null });
    if (s.picking && !selection.includes(s.picking)) s.set({ picking: null });
  }, [selection]);

  useEffect(() => {
    const engine = new PreviewEngine(canvasRef.current!);
    engineRef.current = engine;
    return () => engine.destroy();
  }, []);

  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const fit = () => {
      const pad = getComputedStyle(el);
      const w = el.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
      const h = el.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
      const k = Math.min(w / width, h / height);
      setSize({ w: Math.max(1, Math.floor(width * k)), h: Math.max(1, Math.floor(height * k)) });
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width, height]);

  useEffect(() => {
    const c = canvasRef.current!;
    const dpr = window.devicePixelRatio || 1;
    const k = Math.min(1, MAX_PREVIEW / Math.max(size.w * dpr, size.h * dpr));
    c.width = Math.max(1, Math.round(size.w * dpr * k));
    c.height = Math.max(1, Math.round(size.h * dpr * k));
    engineRef.current?.invalidate();
  }, [size]);

  return (
    <section className="preview" aria-label="Preview">
      <div className="preview-stage" ref={wrapRef}>
        <div className="preview-frame" style={{ width: size.w, height: size.h }}>
          <canvas ref={canvasRef} style={{ width: size.w, height: size.h }} aria-label="Video preview" role="img" />
          {cropping ? <CropOverlay key={cropping} id={cropping} w={size.w} h={size.h} /> : <SelectionOverlay w={size.w} h={size.h} />}
          <EmptyHint />
        </div>
      </div>
      <Transport stageRef={wrapRef} />
    </section>
  );
}

function EmptyHint() {
  const empty = useStore((s) => projectDuration(s.project) === 0);
  if (!empty) return null;
  return (
    <div className="preview-empty">
      <p>Import media, then drag it onto the timeline.</p>
    </div>
  );
}

type DragMode = "move" | "scale" | "rotate";
type Guides = { v: boolean; h: boolean; angle: number | null };
const NO_GUIDES: Guides = { v: false, h: false, angle: null };

/** Topmost visible clip under a point of the preview, in the same order the canvas draws them. */
function hitTest(x: number, y: number, w: number, h: number): string | null {
  const s = useStore.getState();
  const t = s.time;
  for (const track of s.project.tracks) {
    if (track.kind === "audio" || track.hidden) continue;
    for (let i = track.clips.length - 1; i >= 0; i--) {
      const c = animated(track.clips[i], t);
      if (t < c.start || t >= clipEnd(c) || !isVisual(c) || c.opacity <= 0.02) continue;
      const m = c.mediaId ? s.media[c.mediaId] : undefined;
      if ((c.kind === "video" || c.kind === "image") && !m) continue;
      const box = clipBox(c, w, h, m?.width ?? 0, m?.height ?? 0);
      const a = (-box.rotation * Math.PI) / 180;
      const dx = x - box.cx;
      const dy = y - box.cy;
      const lx = dx * Math.cos(a) - dy * Math.sin(a);
      const ly = dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(lx) <= box.w / 2 && Math.abs(ly) <= box.h / 2) return c.id;
    }
  }
  return null;
}

/** Move, scale or rotate a clip with the pointer. One whole gesture is one undo step. */
function transform(mode: DragMode, clipId: string, e: React.PointerEvent, frame: Element, w: number, h: number, setGuides: (g: Guides) => void) {
  const s = useStore.getState();
  const found = s.project.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
  if (!found) return;
  // An animated clip is moved at the playhead: the change lands on a keyframe there.
  const now = s.time;
  const f = animated(found, now);
  const m = f.mediaId ? s.media[f.mediaId] : undefined;
  const box = clipBox(f, w, h, m?.width ?? 0, m?.height ?? 0);
  const rect = frame.getBoundingClientRect();
  const cx = rect.left + box.cx;
  const cy = rect.top + box.cy;
  const sx = e.clientX;
  const sy = e.clientY;
  const start = { x: f.x, y: f.y, scale: f.scale, rotation: f.rotation };
  const startDist = Math.max(1, Math.hypot(sx - cx, sy - cy));
  const startAngle = Math.atan2(sy - cy, sx - cx);
  let begun = false;
  const move = (ev: PointerEvent) => {
    if (!begun) {
      if (mode === "move" && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 2) return;
      begun = true;
      s.setPlaying(false);
      s.begin();
    }
    const g: Guides = { v: false, h: false, angle: null };
    s.updateFromBase((p) => {
      for (const t of p.tracks)
        for (const c of t.clips) {
          if (c.id !== clipId) continue;
          if (mode === "move") {
            let nx = start.x + (ev.clientX - sx) / w;
            let ny = start.y + (ev.clientY - sy) / h;
            // Snap to the canvas centre lines unless Alt is held.
            if (!ev.altKey && Math.abs(nx) * w < 6) (nx = 0), (g.v = true);
            if (!ev.altKey && Math.abs(ny) * h < 6) (ny = 0), (g.h = true);
            setPropAt(c, "x", now, nx);
            setPropAt(c, "y", now, ny);
          } else if (mode === "scale") {
            const dist = Math.hypot(ev.clientX - cx, ev.clientY - cy);
            setPropAt(c, "scale", now, Math.max(0.05, Math.min(10, (start.scale * dist) / startDist)));
          } else {
            let a = start.rotation + ((Math.atan2(ev.clientY - cy, ev.clientX - cx) - startAngle) * 180) / Math.PI;
            a = ((((a + 180) % 360) + 360) % 360) - 180;
            // Hold Shift for free rotation; otherwise stick to right angles when close.
            const right = Math.round(a / 90) * 90;
            if (!ev.shiftKey && Math.abs(a - right) < 4) a = right === 180 ? -180 : right;
            setPropAt(c, "rotation", now, Math.round(a * 10) / 10);
            g.angle = Math.round(a * 10) / 10;
          }
        }
    });
    setGuides(g);
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    setGuides(NO_GUIDES);
    if (begun) useStore.getState().end();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

/** Average color of a few pixels of the preview, at a point given as fractions of its size. */
function colorUnder(canvas: HTMLCanvasElement, x: number, y: number): string {
  const n = 5;
  const d = canvas.getContext("2d")!.getImageData(Math.round(x * canvas.width) - 2, Math.round(y * canvas.height) - 2, n, n).data;
  const mean = (c: number) => Math.round(Array.from({ length: n * n }, (_, i) => d[i * 4 + c]).reduce((a, b) => a + b, 0) / (n * n));
  return `#${[0, 1, 2].map((c) => mean(c).toString(16).padStart(2, "0")).join("")}`;
}

const MIN_CROP = 0.05;
type CropGrip = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const CROP_GRIPS: CropGrip[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** The whole picture of a clip with a frame over the part to keep. The engine draws the picture (see `cropping`). */
function CropOverlay({ id, w, h }: { id: string; w: number; h: number }) {
  const clip = useStore((s) => s.project.tracks.flatMap((t) => t.clips).find((c) => c.id === id));
  const media = useStore((s) => (clip?.mediaId ? s.media[clip.mediaId] : undefined));
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  if (!clip || !media) return null;
  const [pw, ph] = containSize(media.width, media.height, w, h);
  const c = clip.crop ?? NO_CROP;

  const grab = (grip: CropGrip) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const { clientX: x0, clientY: y0 } = e;
    const s = useStore.getState();
    s.begin();
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - x0) / pw;
      const dy = (ev.clientY - y0) / ph;
      const fit = (v: number, max: number) => Math.min(Math.max(0, max), Math.max(0, v));
      const next = { ...c };
      if (grip === "move") {
        const mx = Math.min(c.r, Math.max(-c.l, dx));
        const my = Math.min(c.b, Math.max(-c.t, dy));
        Object.assign(next, { l: c.l + mx, r: c.r - mx, t: c.t + my, b: c.b - my });
      } else {
        if (grip.includes("w")) next.l = fit(c.l + dx, 1 - c.r - MIN_CROP);
        if (grip.includes("e")) next.r = fit(c.r - dx, 1 - c.l - MIN_CROP);
        if (grip.includes("n")) next.t = fit(c.t + dy, 1 - c.b - MIN_CROP);
        if (grip.includes("s")) next.b = fit(c.b - dy, 1 - c.t - MIN_CROP);
      }
      s.updateFromBase((p) => {
        for (const t of p.tracks)
          for (const x of t.clips) {
            if (x.id !== id) continue;
            if (next.l + next.t + next.r + next.b < 1e-3) delete x.crop;
            else x.crop = next;
          }
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      useStore.getState().end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const done = () => useStore.getState().set({ cropping: null });
  return (
    <div
      ref={ref}
      className="crop-layer"
      tabIndex={-1}
      style={{ left: (w - pw) / 2, top: (h - ph) / 2, width: pw, height: ph }}
      onDoubleClick={done}
      onKeyDown={(e) => {
        if (e.key !== "Escape" && e.key !== "Enter") return;
        e.preventDefault();
        e.stopPropagation();
        done();
      }}
    >
      <div className="crop-frame" style={{ left: `${c.l * 100}%`, top: `${c.t * 100}%`, right: `${c.r * 100}%`, bottom: `${c.b * 100}%` }} onPointerDown={grab("move")}>
        {CROP_GRIPS.map((g) => (
          <span key={g} className={`crop-grip ${g}`} onPointerDown={grab(g)} />
        ))}
      </div>
    </div>
  );
}

/**
 * Click anything in the picture to select it and drag it straight away. The selected clip gets
 * corner handles to scale and a knob to rotate. Double-click text to edit the words.
 */
function SelectionOverlay({ w, h }: { w: number; h: number }) {
  const clip = useStore(selectedClip);
  const time = useStore((s) => s.time);
  const media = useStore((s) => (clip?.mediaId ? s.media[clip.mediaId] : undefined));
  const hidden = useStore((s) => (clip ? s.project.tracks.find((t) => t.clips.some((c) => c.id === clip.id))?.hidden : true));
  const [guides, setGuides] = useState<Guides>(NO_GUIDES);

  const picking = useStore((s) => s.picking);

  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const frame = e.currentTarget.parentElement!;
    const r = frame.getBoundingClientRect();
    if (picking) {
      const color = colorUnder(frame.querySelector("canvas")!, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      useStore.getState().update((p) => {
        for (const t of p.tracks) for (const c of t.clips) if (c.id === picking && c.key) c.key = { ...c.key, color };
      });
      useStore.getState().set({ picking: null });
      return;
    }
    const id = hitTest(e.clientX - r.left, e.clientY - r.top, w, h);
    const s = useStore.getState();
    if (!id) {
      s.select([]);
      return;
    }
    e.preventDefault();
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      s.select([id], true);
      return;
    }
    s.select([id]);
    transform("move", id, e, frame, w, h, setGuides);
  };

  const showBox = clip && isVisual(clip) && !hidden && w >= 2 && time >= clip.start && time < clipEnd(clip);
  const box = showBox ? clipBox(animated(clip, time), w, h, media?.width ?? 0, media?.height ?? 0) : null;
  const knob = box ? (box.cy - box.h / 2 > 34 ? "top" : box.cy + box.h / 2 < h - 34 ? "bottom" : "inside") : "top";

  const drag = (mode: DragMode) => (e: React.PointerEvent) => {
    if (e.button !== 0 || !clip) return;
    e.preventDefault();
    e.stopPropagation();
    transform(mode, clip.id, e, (e.currentTarget as HTMLElement).closest(".preview-frame")!, w, h, setGuides);
  };

  return (
    <>
      <div
        className={`pick-layer${picking ? " picking" : ""}`}
        onPointerDown={pick}
        onDoubleClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const id = hitTest(e.clientX - r.left, e.clientY - r.top, w, h);
          const c = id ? useStore.getState().project.tracks.flatMap((t) => t.clips).find((x) => x.id === id) : undefined;
          if (c?.kind === "text") window.dispatchEvent(new CustomEvent("rexcut:edit-text"));
        }}
        aria-hidden="true"
      />
      {guides.v && <span className="guide v" aria-hidden="true" />}
      {guides.h && <span className="guide h" aria-hidden="true" />}
      {box && clip && !picking && (
        <div
          className="sel-box"
          style={{ left: box.cx - box.w / 2, top: box.cy - box.h / 2, width: box.w, height: box.h, transform: `rotate(${box.rotation}deg)` }}
          onPointerDown={drag("move")}
          onDoubleClick={() => clip.kind === "text" && window.dispatchEvent(new CustomEvent("rexcut:edit-text"))}
          aria-hidden="true"
        >
          {(["nw", "ne", "sw", "se"] as const).map((c) => (
            <span key={c} className={`sel-handle ${c}`} onPointerDown={drag("scale")} />
          ))}
          {clip.kind !== "blur" && <span className={`sel-rotate ${knob}`} onPointerDown={drag("rotate")} title="Drag to rotate. Hold Shift for free angles." />}
          {guides.angle !== null && (
            <span className="sel-angle" style={{ transform: `translateX(-50%) rotate(${-box.rotation}deg)` }}>
              {guides.angle}°
            </span>
          )}
        </div>
      )}
    </>
  );
}

function Transport({ stageRef }: { stageRef: React.RefObject<HTMLDivElement | null> }) {
  const playing = useStore((s) => s.playing);
  const time = useStore((s) => s.time);
  const fps = useStore((s) => s.project.fps);
  const total = useStore((s) => projectDuration(s.project));
  const { setPlaying, setTime } = useStore.getState();
  const step = (d: number) => {
    setPlaying(false);
    setTime(useStore.getState().time + d / fps);
  };

  return (
    <div className="transport" role="toolbar" aria-label="Playback">
      <span className="timecode current">{formatTime(time, fps)}</span>
      <div className="transport-buttons">
        <button className="icon-btn" onClick={() => step(-1)} aria-label="Previous frame" title="Previous frame (←)">
          <IconFrameBack />
        </button>
        <button className="icon-btn play" onClick={() => setPlaying(!playing)} disabled={total === 0} aria-label={playing ? "Pause" : "Play"} title="Play / pause (Space)">
          {playing ? <IconPause /> : <IconPlay />}
        </button>
        <button className="icon-btn" onClick={() => step(1)} aria-label="Next frame" title="Next frame (→)">
          <IconFrameForward />
        </button>
      </div>
      <span className="transport-end">
        <span className="timecode total">{formatTime(total, fps)}</span>
        <LevelMeter />
      </span>
      <RatioSelect />
      <button className="icon-btn fullscreen" onClick={() => void stageRef.current?.requestFullscreen?.()} aria-label="Full screen preview" title="Full screen preview">
        <IconFullscreen />
      </button>
    </div>
  );
}

/** How loud the timeline is right now, worked out from the waveforms. Red means the export would distort. */
function LevelMeter() {
  const project = useStore((s) => s.project);
  const media = useStore((s) => s.media);
  const time = useStore((s) => s.time);
  const playing = useStore((s) => s.playing);
  const held = useRef({ db: -60, at: 0 });
  const peak = mixPeak(project, media, time);
  const db = Math.max(-60, 20 * Math.log10(Math.max(1e-3, peak)));
  const now = performance.now();
  // The mark stays on the loudest moment for a second, long enough to read.
  if (!playing || db >= held.current.db || now - held.current.at > 1000) held.current = { db, at: now };
  const at = (v: number) => `${((v + 48) / 48) * 100}%`;
  const label = peak > 1 ? "Too loud: turn some clips down" : `Sound level ${db <= -48 ? "silent" : `${Math.round(db)} dB`}`;
  return (
    <span className={`meter${held.current.db > 0 ? " hot" : ""}`} role="img" aria-label={label} data-tip={`${label}\nBest between -12 and -3 dB at the loudest moments`}>
      <span className="meter-bar" style={{ clipPath: `inset(0 calc(100% - ${at(Math.max(-48, Math.min(0, db)))}) 0 0)` }} />
      {held.current.db > -48 && <span className="meter-hold" style={{ left: at(Math.min(-0.8, held.current.db)) }} />}
    </span>
  );
}

function RatioSelect() {
  const w = useStore((s) => s.project.width);
  const h = useStore((s) => s.project.height);
  const update = useStore((s) => s.update);
  const cur = ASPECT_PRESETS.find((a) => Math.abs(a.w / a.h - w / h) < 0.01);
  return (
    <div className="ratio-select">
      <label htmlFor="ratio-select">Ratio</label>
      <Select
        id="ratio-select"
        value={cur?.label ?? "custom"}
        fallback={`${w}×${h}`}
        options={ASPECT_PRESETS.map((a) => ({ value: a.label, label: a.label, note: a.hint, icon: <RatioIcon w={a.w} h={a.h} /> }))}
        onChange={(label) => {
          const a = ASPECT_PRESETS.find((x) => x.label === label);
          if (a)
            update((p) => {
              p.width = a.w;
              p.height = a.h;
            });
        }}
      />
    </div>
  );
}
