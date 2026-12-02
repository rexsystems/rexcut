import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectedClip, useStore } from "../store";
import { PreviewEngine } from "../engine/preview";
import { clipBox } from "../engine/draw";
import { ASPECT_PRESETS, clipEnd, isVisual, projectDuration } from "../lib/timeline";
import { formatTime } from "../lib/time";
import { IconFrameBack, IconFrameForward, IconFullscreen, IconPause, IconPlay } from "./Icons";

/** Preview renders at most this many pixels on the long side; enough for a sharp monitor without wasting GPU. */
const MAX_PREVIEW = 1920;

export function Preview() {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<PreviewEngine | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const width = useStore((s) => s.project.width);
  const height = useStore((s) => s.project.height);

  useEffect(() => {
    const engine = new PreviewEngine(canvasRef.current!);
    engineRef.current = engine;
    return () => engine.destroy();
  }, []);

  useLayoutEffect(() => {
    const el = wrapRef.current!;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const k = Math.min(r.width / width, r.height / height);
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
          <SelectionOverlay w={size.w} h={size.h} />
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

/** Drag to move the selected clip, a corner to scale it, the top knob to rotate it. Double-click text to edit the words. */
function SelectionOverlay({ w, h }: { w: number; h: number }) {
  const clip = useStore(selectedClip);
  const time = useStore((s) => s.time);
  const media = useStore((s) => (clip?.mediaId ? s.media[clip.mediaId] : undefined));
  const hidden = useStore((s) => (clip ? s.project.tracks.find((t) => t.clips.some((c) => c.id === clip.id))?.hidden : true));
  const [guides, setGuides] = useState({ v: false, h: false, angle: null as number | null });
  const { update, begin, end } = useStore.getState();

  if (!clip || !isVisual(clip) || hidden || w < 2 || time < clip.start || time >= clipEnd(clip)) return null;
  const box = clipBox(clip, w, h, media?.width ?? 0, media?.height ?? 0);
  const knob = box.cy - box.h / 2 > 34 ? "top" : box.cy + box.h / 2 < h - 34 ? "bottom" : "inside";

  const drag = (mode: DragMode) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const rect = handle.closest(".preview-frame")!.getBoundingClientRect();
    const cx = rect.left + box.cx;
    const cy = rect.top + box.cy;
    const sx = e.clientX;
    const sy = e.clientY;
    const start = { x: clip.x, y: clip.y, scale: clip.scale, rotation: clip.rotation };
    const startDist = Math.max(1, Math.hypot(sx - cx, sy - cy));
    const startAngle = Math.atan2(sy - cy, sx - cx);
    begin();
    const move = (ev: PointerEvent) => {
      const g = { v: false, h: false, angle: null as number | null };
      update((p) => {
        for (const t of p.tracks)
          for (const c of t.clips) {
            if (c.id !== clip.id) continue;
            if (mode === "move") {
              let nx = start.x + (ev.clientX - sx) / w;
              let ny = start.y + (ev.clientY - sy) / h;
              // Snap to the canvas centre lines unless Alt is held.
              if (!ev.altKey && Math.abs(nx) * w < 6) (nx = 0), (g.v = true);
              if (!ev.altKey && Math.abs(ny) * h < 6) (ny = 0), (g.h = true);
              c.x = nx;
              c.y = ny;
            } else if (mode === "scale") {
              const dist = Math.hypot(ev.clientX - cx, ev.clientY - cy);
              c.scale = Math.max(0.05, Math.min(10, (start.scale * dist) / startDist));
            } else {
              let a = start.rotation + ((Math.atan2(ev.clientY - cy, ev.clientX - cx) - startAngle) * 180) / Math.PI;
              a = ((((a + 180) % 360) + 360) % 360) - 180;
              // Hold Shift for free rotation; otherwise stick to right angles when close.
              const right = Math.round(a / 90) * 90;
              if (!ev.shiftKey && Math.abs(a - right) < 4) a = right === 180 ? -180 : right;
              c.rotation = Math.round(a * 10) / 10;
              g.angle = c.rotation;
            }
          }
      });
      setGuides(g);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setGuides({ v: false, h: false, angle: null });
      end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <>
      {guides.v && <span className="guide v" aria-hidden="true" />}
      {guides.h && <span className="guide h" aria-hidden="true" />}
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
        <span className={`sel-rotate ${knob}`} onPointerDown={drag("rotate")} title="Drag to rotate. Hold Shift for free angles." />
        {guides.angle !== null && (
          <span className="sel-angle" style={{ transform: `translateX(-50%) rotate(${-box.rotation}deg)` }}>
            {guides.angle}°
          </span>
        )}
      </div>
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
      <span className="timecode total">{formatTime(total, fps)}</span>
      <RatioSelect />
      <button className="icon-btn fullscreen" onClick={() => void stageRef.current?.requestFullscreen?.()} aria-label="Full screen preview" title="Full screen preview">
        <IconFullscreen />
      </button>
    </div>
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
      <select
        id="ratio-select"
        value={cur?.label ?? "custom"}
        onChange={(e) => {
          const a = ASPECT_PRESETS.find((x) => x.label === e.target.value);
          if (a)
            update((p) => {
              p.width = a.w;
              p.height = a.h;
            });
        }}
      >
        {!cur && <option value="custom">{w}×{h}</option>}
        {ASPECT_PRESETS.map((a) => (
          <option key={a.label} value={a.label} title={a.hint}>
            {a.label}
          </option>
        ))}
      </select>
    </div>
  );
}
