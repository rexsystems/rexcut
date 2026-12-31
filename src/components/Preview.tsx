import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectedClip, useStore } from "../store";
import { PreviewEngine } from "../engine/preview";
import { clipBox } from "../engine/draw";
import { animated, setPropAt } from "../lib/keyframes";
import { ASPECT_PRESETS, clipEnd, isVisual, projectDuration } from "../lib/timeline";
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
      if (c.kind !== "text" && !m) continue;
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

  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const frame = e.currentTarget.parentElement!;
    const r = frame.getBoundingClientRect();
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
        className="pick-layer"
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
      {box && clip && (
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
