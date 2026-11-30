import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { selectedClip, useStore } from "../store";
import { PreviewEngine } from "../engine/preview";
import { clipBox } from "../engine/draw";
import { clipEnd, isVisual, projectDuration } from "../lib/timeline";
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

/** Drag to move the selected clip, drag the corner to scale it. */
function SelectionOverlay({ w, h }: { w: number; h: number }) {
  const clip = useStore(selectedClip);
  const time = useStore((s) => s.time);
  const media = useStore((s) => (clip?.mediaId ? s.media[clip.mediaId] : undefined));
  const hidden = useStore((s) => (clip ? s.project.tracks.find((t) => t.clips.some((c) => c.id === clip.id))?.hidden : true));
  const { update, begin, end } = useStore.getState();

  if (!clip || !isVisual(clip) || hidden || w < 2 || time < clip.start || time >= clipEnd(clip)) return null;
  const box = clipBox(clip, w, h, media?.width ?? 0, media?.height ?? 0);

  const drag = (mode: "move" | "scale") => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const sx = e.clientX;
    const sy = e.clientY;
    const start = { x: clip.x, y: clip.y, scale: clip.scale };
    const startDist = Math.hypot(box.w / 2, box.h / 2);
    begin();
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      update((p) => {
        for (const t of p.tracks)
          for (const c of t.clips)
            if (c.id === clip.id) {
              if (mode === "move") {
                let nx = start.x + dx / w;
                let ny = start.y + dy / h;
                // Snap to the canvas centre lines.
                if (Math.abs(nx) * w < 6) nx = 0;
                if (Math.abs(ny) * h < 6) ny = 0;
                c.x = nx;
                c.y = ny;
              } else {
                const rect = (e.target as HTMLElement).closest(".preview-frame")!.getBoundingClientRect();
                const cx = rect.left + box.cx;
                const cy = rect.top + box.cy;
                const dist = Math.hypot(ev.clientX - cx, ev.clientY - cy);
                c.scale = Math.max(0.05, Math.min(10, (start.scale * dist) / Math.max(1, startDist)));
              }
            }
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      end();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div
      className="sel-box"
      style={{ left: box.cx - box.w / 2, top: box.cy - box.h / 2, width: box.w, height: box.h, transform: `rotate(${box.rotation}deg)` }}
      onPointerDown={drag("move")}
      aria-hidden="true"
    >
      <span className="sel-handle" onPointerDown={drag("scale")} />
    </div>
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
      <button className="icon-btn fullscreen" onClick={() => void stageRef.current?.requestFullscreen?.()} aria-label="Full screen preview" title="Full screen preview">
        <IconFullscreen />
      </button>
    </div>
  );
}
