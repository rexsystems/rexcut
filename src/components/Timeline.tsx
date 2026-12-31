import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { TOOLS, useStore, type Tool } from "../store";
import type { Clip, Marker, Media, Project, Track } from "../types";
import { MIN_CLIP, TRANSITIONS, clipEnd, cutBefore, findClip, isEndless, maxDuration, newTrack, packTrack, projectDuration, resolveOverlaps, trackKindFor } from "../lib/timeline";
import { clamp, formatTime, uid } from "../lib/time";
import { keyTimes } from "../lib/keyframes";
import * as edit from "../lib/edit";
import { sourceAt } from "../lib/retime";
import { clipName } from "./Inspector";
import { MEDIA_MIME, mediaDrag } from "../lib/dnd";
import { pickAndImport } from "../lib/actions";
import {
  IconDuck,
  IconEye,
  IconSnow,
  IconEyeOff,
  IconFilm,
  IconFit,
  IconGap,
  IconGrip,
  IconHeadphones,
  IconImport,
  IconLink,
  IconLock,
  IconLoop,
  IconMagnet,
  IconMarker,
  IconMusic,
  IconMute,
  IconOverwrite,
  IconPlus,
  IconPointer,
  IconRazor,
  IconRipple,
  IconRoll,
  IconSlide,
  IconSlip,
  IconSplit,
  IconText,
  IconTransition,
  IconTrash,
  IconTrimEnd,
  IconTrimStart,
  IconUnlink,
  IconUnlock,
  IconVolume,
  IconZoomIn,
  IconZoomOut,
} from "./Icons";

export const HEAD_W = 204;
const RULER_H = 30;
const SNAP_PX = 9;

const TOOL_ICONS: Record<Tool, () => React.JSX.Element> = {
  select: IconPointer,
  razor: IconRazor,
  ripple: IconRipple,
  roll: IconRoll,
  slip: IconSlip,
  slide: IconSlide,
};

export function trackHeight(t: Track) {
  if (t.height) return t.height;
  if (t.main) return 96;
  if (t.kind === "visual") return 72;
  if (t.kind === "audio") return 60;
  return 36;
}

interface Viewport {
  left: number;
  width: number;
}

/** The scrolling area, shared with drags so they can scroll the view when the pointer nears an edge. */
let scroller: HTMLDivElement | null = null;

/** Timeline time under a screen x position. */
export function timeAtX(clientX: number): number {
  const ruler = document.querySelector(".timeline .ruler");
  const z = useStore.getState().zoom;
  return ruler ? Math.max(0, (clientX - ruler.getBoundingClientRect().left) / z) : 0;
}

/** The track lane (or the new-track zone) under a screen point, if any. */
export function laneAt(x: number, y: number): HTMLElement | undefined {
  return document.elementsFromPoint(x, y).find((n) => (n as HTMLElement).dataset?.trackId || (n as HTMLElement).dataset?.newTrack) as HTMLElement | undefined;
}

/**
 * The lane the pointer is over, or, when it is over the track headers or just outside the lanes but still
 * level with the timeline, the lane at the same height. Undefined when the pointer is above or below the
 * timeline altogether, so a drag can keep the row it had.
 */
export function laneNear(x: number, y: number): HTMLElement | undefined {
  const hit = laneAt(x, y);
  if (hit) return hit;
  const el = scroller;
  if (!el) return undefined;
  const r = el.getBoundingClientRect();
  if (y < r.top + RULER_H || y > r.bottom) return undefined;
  for (const n of document.querySelectorAll<HTMLElement>(".timeline .lane[data-track-id], .timeline [data-new-track]")) {
    const b = n.getBoundingClientRect();
    if (y >= b.top && y < b.bottom) return n;
  }
  return undefined;
}

const fmtDelta = (dt: number, fps: number) => `${dt < 0 ? "−" : "+"}${formatTime(Math.abs(dt), fps)}`;

function tip(ev: PointerEvent | null, text: string | null) {
  if (!ev || text === null) {
    if (useStore.getState().dragTip) useStore.setState({ dragTip: null });
    return;
  }
  useStore.setState({ dragTip: { x: ev.clientX, y: ev.clientY, text } });
}

/** How close to the edge of the timeline (in pixels) the pointer has to get before the view starts to scroll. */
const EDGE = 40;

/** Scroll speed in pixels per frame for a pointer `over` pixels into (or past) the edge zone. */
const edgeSpeed = (over: number) => Math.sign(over) * Math.min(60, 3 + Math.abs(over) * 0.45);

/**
 * Follows a pointer drag on the window, also when the pointer leaves the timeline or the app window.
 * The pointer is captured once the drag starts, moves are handled once per frame (so a fast mouse never
 * queues up work), dx includes how far the view scrolled meanwhile, and holding the pointer near or past
 * an edge keeps scrolling the timeline. Escape cancels the drag when `onCancel` is given.
 */
function dragSession(
  e: { clientX: number; clientY: number; pointerId?: number },
  opts: {
    threshold?: number;
    cursor?: string;
    /** Also scroll up and down when the pointer nears the top or bottom of the tracks. */
    vscroll?: boolean;
    onStart?: () => void;
    onMove: (ev: PointerEvent, dx: number, dy: number) => void;
    onEnd?: (moved: boolean, ev: PointerEvent) => void;
    onCancel?: () => void;
  },
) {
  const sx = e.clientX;
  const sy = e.clientY;
  const el = scroller;
  const sl0 = el?.scrollLeft ?? 0;
  const th = opts.threshold ?? 3;
  let started = false;
  let done = false;
  let last: PointerEvent | null = null;
  let dirty = false;
  let raf = 0;
  let captured: { node: Element; id: number } | null = null;

  const capture = (ev: PointerEvent) => {
    const node = el ?? document.documentElement;
    try {
      node.setPointerCapture(ev.pointerId);
      captured = { node, id: ev.pointerId };
    } catch {
      // Not every pointer can be captured (synthetic events); the window listeners still follow it.
    }
  };
  const run = (ev: PointerEvent) => {
    const dx = ev.clientX - sx + ((el?.scrollLeft ?? 0) - sl0);
    const dy = ev.clientY - sy;
    if (!started) {
      if (Math.abs(ev.clientX - sx) < th && Math.abs(dy) < th) return;
      started = true;
      capture(ev);
      opts.onStart?.();
      document.body.classList.add("drag-active");
      if (opts.cursor) document.body.classList.add(opts.cursor);
    }
    opts.onMove(ev, dx, dy);
  };
  const frame = () => {
    raf = 0;
    if (!last || done) return;
    let again = false;
    if (started && el) {
      const r = el.getBoundingClientRect();
      const lo = r.left + HEAD_W + EDGE;
      const hi = r.right - EDGE;
      const over = last.clientX < lo ? last.clientX - lo : last.clientX > hi ? last.clientX - hi : 0;
      if (over) {
        // Keep going while the pointer stays at the edge: the content grows as the clip moves out.
        el.scrollLeft += edgeSpeed(over);
        dirty = true;
        again = true;
      }
      if (opts.vscroll && el.scrollHeight > el.clientHeight + 1) {
        const top = r.top + RULER_H + EDGE / 2;
        const bottom = r.bottom - EDGE / 2;
        const vy = last.clientY < top ? last.clientY - top : last.clientY > bottom ? last.clientY - bottom : 0;
        if (vy) {
          const before = el.scrollTop;
          el.scrollTop += edgeSpeed(vy) * 0.6;
          if (el.scrollTop !== before) dirty = true;
          again = true;
        }
      }
    }
    if (dirty) {
      dirty = false;
      run(last);
    }
    if (again) raf = requestAnimationFrame(frame);
  };
  const move = (ev: PointerEvent) => {
    if (e.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
    last = ev;
    dirty = true;
    if (!raf) raf = requestAnimationFrame(frame);
  };
  const cleanup = () => {
    done = true;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", lost);
    cancelAnimationFrame(raf);
    if (captured) {
      try {
        if (captured.node.hasPointerCapture(captured.id)) captured.node.releasePointerCapture(captured.id);
      } catch {
        // Already released.
      }
    }
    document.body.classList.remove("drag-active");
    if (opts.cursor) document.body.classList.remove(opts.cursor);
    tip(null, null);
  };
  const up = (ev: PointerEvent) => {
    if (e.pointerId !== undefined && ev.pointerId !== e.pointerId) return;
    if (done) return;
    // The last move may still be waiting for its frame: apply it so the drop lands where the pointer is.
    if (dirty || !started) run(ev);
    cleanup();
    opts.onEnd?.(started, ev);
  };
  const key = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape" || !started || !opts.onCancel) return;
    ev.preventDefault();
    ev.stopPropagation();
    cleanup();
    opts.onCancel();
  };
  // If the window loses focus mid-drag (alt-tab, a system dialog) the release never arrives: finish here.
  const lost = () => {
    if (done) return;
    cleanup();
    if (last) opts.onEnd?.(started, last);
    else opts.onEnd?.(false, new PointerEvent("pointerup", { clientX: sx, clientY: sy }));
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  window.addEventListener("keydown", key, true);
  window.addEventListener("blur", lost);
}

/** Moves `dt` so the nearest of `edges` lands on a snap point. Returns the new dt and where it snapped. */
function snapEdges(edges: number[], dt: number, pts: number[], tol: number): { dt: number; at: number | null } {
  if (!tol) return { dt, at: null };
  let best: { dt: number; at: number; d: number } | null = null;
  for (const e of edges) {
    const n = edit.nearest(e + dt, pts, tol);
    if (n === null) continue;
    const d = Math.abs(n - (e + dt));
    if (!best || d < best.d) best = { dt: n - e, at: n, d };
  }
  return best ? { dt: best.dt, at: best.at } : { dt, at: null };
}

const setSnapAt = (v: number | null) => {
  if (useStore.getState().snapAt !== v) useStore.setState({ snapAt: v });
};

/* ================================================================== root */

export function Timeline() {
  const project = useStore((s) => s.project);
  const zoom = useStore((s) => s.zoom);
  const tool = useStore((s) => s.tool);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState<Viewport>({ left: 0, width: 1000 });
  const duration = projectDuration(project);
  const contentW = Math.max(vp.width + HEAD_W, (duration + 30) * zoom + HEAD_W);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
    scroller = el;
    let raf = 0;
    const read = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setVp({ left: el.scrollLeft, width: el.clientWidth - HEAD_W }));
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro.disconnect();
      if (scroller === el) scroller = null;
    };
  }, []);

  // Ctrl/Cmd + wheel (and trackpad pinch) zooms around the pointer; Alt + wheel scrolls sideways.
  useEffect(() => {
    const el = scrollRef.current!;
    const onWheel = (e: WheelEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        el.scrollLeft += e.deltaY || e.deltaX;
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const s = useStore.getState();
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left - HEAD_W;
      const t = (el.scrollLeft + x) / s.zoom;
      const z = clamp(s.zoom * Math.exp(-e.deltaY * 0.0025), 2, 600);
      s.setZoom(z);
      requestAnimationFrame(() => (el.scrollLeft = t * z - x));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Dragging something in from the library (or the computer) near an edge scrolls the timeline too.
  // The browser repeats dragover a few times a second even while the pointer rests, which keeps it going.
  useEffect(() => {
    const el = scrollRef.current!;
    const onDragOver = (e: DragEvent) => {
      const r = el.getBoundingClientRect();
      const lo = r.left + HEAD_W + EDGE;
      const hi = r.right - EDGE;
      const over = e.clientX < lo ? e.clientX - lo : e.clientX > hi ? e.clientX - hi : 0;
      if (over) el.scrollLeft += edgeSpeed(over) * 2.5;
      const top = r.top + RULER_H + EDGE / 2;
      const bottom = r.bottom - EDGE / 2;
      const vy = e.clientY < top ? e.clientY - top : e.clientY > bottom ? e.clientY - bottom : 0;
      if (vy) el.scrollTop += edgeSpeed(vy) * 1.5;
    };
    el.addEventListener("dragover", onDragOver);
    return () => el.removeEventListener("dragover", onDragOver);
  }, []);

  // Keep the playhead visible while playing, and when a shortcut jumps it out of view.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.time === prev.time) return;
        const el = scrollRef.current;
        if (!el || document.body.classList.contains("drag-active")) return;
        const x = s.time * s.zoom;
        const w = el.clientWidth - HEAD_W;
        if (s.playing) {
          if (x > el.scrollLeft + w - 40 || x < el.scrollLeft) el.scrollLeft = s.rate < 0 ? x - w + 40 : x - 40;
        } else if (Math.abs(s.time - prev.time) > 0.5 && (x > el.scrollLeft + w || x < el.scrollLeft)) el.scrollLeft = x - w / 2;
      }),
    [],
  );

  // When the first clip lands on an empty timeline, zoom so the whole edit fits.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.project === prev.project || prev.view !== "editor") return;
        const el = scrollRef.current;
        if (projectDuration(prev.project) > 0 || !el) return;
        const after = projectDuration(s.project);
        if (after <= 0) return;
        s.setZoom(clamp((el.clientWidth - HEAD_W - 60) / after, 2, 120));
        el.scrollLeft = 0;
      }),
    [],
  );

  // Zoom-to-fit and zoom-to-selection requests from shortcuts.
  useEffect(() => {
    const fitAll = () => zoomTo(0, projectDuration(useStore.getState().project));
    const fitSel = () => {
      const s = useStore.getState();
      const span = edit.spanOf(s.project, s.selection) ?? s.project.range;
      if (span) zoomTo(span.start, span.end);
      else fitAll();
    };
    window.addEventListener("rexcut:zoom-fit", fitAll);
    window.addEventListener("rexcut:zoom-selection", fitSel);
    return () => {
      window.removeEventListener("rexcut:zoom-fit", fitAll);
      window.removeEventListener("rexcut:zoom-selection", fitSel);
    };
  }, []);

  return (
    <section className={`timeline tool-${tool}`} aria-label="Timeline">
      <TimelineToolbar />
      <div className="timeline-scroll" ref={scrollRef}>
        <div className="timeline-content" style={{ width: contentW }}>
          <Ruler zoom={zoom} vp={vp} />
          <RangeOverlay zoom={zoom} />
          <MarkerLines zoom={zoom} />
          <NewTrackZone />
          {project.tracks.map((t) => (
            <TrackRow key={t.id} track={t} project={project} zoom={zoom} vp={vp} />
          ))}
          <TimelineEmpty />
          <div className="timeline-pad" />
          <OsDropGuide zoom={zoom} />
          <SnapLine zoom={zoom} />
          <Playhead zoom={zoom} />
          <div className="marquee" aria-hidden="true" />
        </div>
      </div>
      <StatusBar />
      <DragGhostView />
      <DragTipView />
    </section>
  );
}

function zoomTo(a: number, b: number) {
  const el = scroller;
  if (!el || b <= a) return;
  const z = clamp((el.clientWidth - HEAD_W - 60) / (b - a), 2, 600);
  useStore.getState().setZoom(z);
  requestAnimationFrame(() => (el.scrollLeft = Math.max(0, a * z - 30)));
}

/* ================================================================== toolbar */

function ToolButton({ id }: { id: Tool }) {
  const tool = useStore((s) => s.tool);
  const info = TOOLS.find((t) => t.id === id)!;
  const Icon = TOOL_ICONS[id];
  return (
    <button className="tl-tool" aria-pressed={tool === id} onClick={() => useStore.getState().setTool(id)} data-tip={`${info.name} (${info.key})\n${info.hint}`} aria-label={`${info.name} tool, key ${info.key}`}>
      <Icon />
    </button>
  );
}

function Toggle({ on, onClick, label, hint, children }: { on: boolean; onClick: () => void; label: string; hint: string; children: React.ReactNode }) {
  return (
    <button className="tl-toggle" aria-pressed={on} onClick={onClick} data-tip={`${label}: ${on ? "on" : "off"}\n${hint}`} aria-label={label}>
      {children}
    </button>
  );
}

function TimelineToolbar() {
  const selection = useStore((s) => s.selection);
  const linked = useStore((s) => s.selection.some((id) => findClip(s.project, id)?.clip.linkId));
  const zoom = useStore((s) => s.zoom);
  const snap = useStore((s) => s.snap);
  const overwrite = useStore((s) => s.overwrite);
  const linkedSel = useStore((s) => s.linkedSelection);
  const loop = useStore((s) => s.loop);
  const hasRange = useStore((s) => !!s.project.range);
  const s = useStore.getState();
  const has = selection.length > 0;
  return (
    <div className="timeline-toolbar" role="toolbar" aria-label="Timeline tools">
      <div className="tl-group tools" role="group" aria-label="Editing tool">
        {TOOLS.map((t) => (
          <ToolButton key={t.id} id={t.id} />
        ))}
      </div>
      <span className="divider" aria-hidden="true" />
      <div className="tl-group" role="group" aria-label="Edit">
        <button className="tool-btn" onClick={s.splitAtPlayhead} data-tip={"Split (S)\nCut the clip under the playhead in two. Shift+S cuts every track."}>
          <IconSplit /> <span className="tl-label">Split</span>
        </button>
        <button className="tool-btn icon-only" onClick={() => s.trimToPlayhead("start")} data-tip={"Trim start (Q)\nRemove the part of the clip before the playhead"} aria-label="Trim start to playhead">
          <IconTrimStart />
        </button>
        <button className="tool-btn icon-only" onClick={() => s.trimToPlayhead("end")} data-tip={"Trim end (W)\nRemove the part of the clip after the playhead"} aria-label="Trim end to playhead">
          <IconTrimEnd />
        </button>
        <button className="tool-btn icon-only" onClick={s.rippleDeleteSelected} disabled={!has} data-tip={"Ripple delete (Shift+Delete)\nDelete and pull everything after it back, leaving no gap"} aria-label="Ripple delete">
          <IconGap />
        </button>
        <button className="tool-btn icon-only danger" onClick={s.deleteSelected} disabled={!has} data-tip={"Delete (Delete)\nRemove the selected clips and leave a gap"} aria-label="Delete selected clips">
          <IconTrash />
        </button>
        <button
          className="tool-btn icon-only"
          onClick={linked ? s.unlinkSelected : s.linkSelected}
          disabled={!linked && selection.length < 2}
          data-tip={linked ? "Unlink (Ctrl+L)\nLet these clips move on their own" : "Link (Ctrl+L)\nMake the selected clips move, trim and cut together"}
          aria-label={linked ? "Unlink clips" : "Link clips"}
        >
          {linked ? <IconUnlink /> : <IconLink />}
        </button>
        <button className="tool-btn icon-only" onClick={() => s.addMarker()} data-tip={"Add marker (M)\nMark a moment; Shift+M jumps to the next one"} aria-label="Add marker at playhead">
          <IconMarker />
        </button>
        <button className="tool-btn icon-only" onClick={s.freezeFrame} data-tip={"Freeze frame (F)\nHold the frame under the playhead for 2 seconds"} aria-label="Freeze frame at playhead">
          <IconSnow />
        </button>
      </div>
      <span className="divider" aria-hidden="true" />
      <div className="tl-group" role="group" aria-label="Options">
        <Toggle on={snap} onClick={() => s.set({ snap: !snap })} label="Snapping" hint="Edges stick to clips, the playhead and markers. Hold Ctrl while dragging to skip it.">
          <IconMagnet />
        </Toggle>
        <Toggle on={linkedSel} onClick={() => s.set({ linkedSelection: !linkedSel })} label="Linked selection" hint="Clicking a clip also picks the clips linked to it">
          <IconLink />
        </Toggle>
        <Toggle on={overwrite} onClick={() => s.set({ overwrite: !overwrite })} label="Overwrite" hint="Dropped and moved clips replace what they land on, instead of pushing it later">
          <IconOverwrite />
        </Toggle>
        <Toggle on={loop} onClick={() => s.set({ loop: !loop })} label="Loop in–out" hint={hasRange ? "Play the in–out range over and over" : "Set in (I) and out (O) first, then play it on a loop"}>
          <IconLoop />
        </Toggle>
      </div>
      <div className="zoom">
        <button className="icon-btn" onClick={() => s.setZoom(zoom / 1.4)} aria-label="Zoom out" data-tip="Zoom out (−)">
          <IconZoomOut />
        </button>
        <label className="sr-only" htmlFor="zoom-range">
          Timeline zoom
        </label>
        <input id="zoom-range" type="range" min={0} max={1} step={0.001} value={Math.log(zoom / 2) / Math.log(300)} style={{ ["--to" as string]: Math.log(zoom / 2) / Math.log(300) }} onChange={(e) => s.setZoom(2 * Math.pow(300, +e.target.value))} data-tip="Zoom (Ctrl + mouse wheel)" />
        <button className="icon-btn" onClick={() => s.setZoom(zoom * 1.4)} aria-label="Zoom in" data-tip="Zoom in (+)">
          <IconZoomIn />
        </button>
        <button className="icon-btn" onClick={() => window.dispatchEvent(new Event("rexcut:zoom-fit"))} aria-label="Fit the whole edit" data-tip={"Fit (\\)\nShow the whole edit. Z zooms to the selection."}>
          <IconFit />
        </button>
      </div>
    </div>
  );
}

function TimelineEmpty() {
  const empty = useStore((s) => projectDuration(s.project) === 0);
  if (!empty) return null;
  return (
    <div className="timeline-empty" style={{ left: HEAD_W + 24 }}>
      <IconImport />
      <div>
        <strong>Your timeline is empty</strong>
        <span>Drag videos, photos or music here from the library or straight from your computer.</span>
      </div>
      <button className="btn small" onClick={() => void pickAndImport()}>
        Import media
      </button>
    </div>
  );
}

/* ================================================================== ruler, markers, range */

const STEPS = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

function tickLabel(t: number) {
  const m = Math.floor(t / 60);
  const s = t % 60;
  if (t >= 3600) return `${Math.floor(t / 3600)}:${String(m % 60).padStart(2, "0")}:${String(Math.floor(s)).padStart(2, "0")}`;
  return Number.isInteger(+s.toFixed(6)) ? `${m}:${String(Math.round(s)).padStart(2, "0")}` : `${m}:${s.toFixed(2).padStart(5, "0")}`;
}

function RulerHead() {
  const time = useStore((s) => s.time);
  const fps = useStore((s) => s.project.fps);
  return (
    <div className="track-head ruler-head" style={{ width: HEAD_W }}>
      <span className="ruler-time" data-tip="Playhead position">
        {formatTime(time, fps)}
      </span>
      <button
        className="icon-btn small add-track-btn"
        aria-label="Add a track"
        data-tip="Add a track"
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          useStore.getState().set({ menu: { x: r.left, y: r.bottom + 4, kind: "addTrack" } });
        }}
      >
        <IconPlus />
      </button>
    </div>
  );
}

function Ruler({ zoom, vp }: { zoom: number; vp: Viewport }) {
  const markers = useStore((s) => s.project.markers);
  const step = STEPS.find((s) => s * zoom >= 90) ?? 3600;
  const minor = step / 5;
  const from = Math.max(0, Math.floor(vp.left / zoom / step) * step);
  const to = (vp.left + vp.width) / zoom + step;
  const ticks: number[] = [];
  for (let i = 0, t = from; t <= to && i < 2000; i++, t = from + i * minor) ticks.push(+t.toFixed(6));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const s = useStore.getState();
    s.setPlaying(false);
    const t0 = timeAtX(e.clientX);
    if (e.shiftKey) {
      // Shift-drag on the ruler marks the in–out range.
      dragSession(e, {
        threshold: 2,
        onStart: () => useStore.getState().begin(),
        onMove: (ev) => {
          const t1 = timeAtX(ev.clientX);
          useStore.getState().updateFromBase((p) => {
            p.range = edit.cleanRange({ start: Math.min(t0, t1), end: Math.max(t0, t1) });
          });
        },
        onEnd: (moved) => moved && useStore.getState().end(),
      });
      return;
    }
    s.setTime(t0);
    dragSession(e, { threshold: 0, onMove: (ev) => useStore.getState().setTime(timeAtX(ev.clientX)) });
  };

  return (
    <div className="ruler-row" style={{ height: RULER_H }}>
      <RulerHead />
      <div
        className="ruler"
        onPointerDown={onPointerDown}
        onContextMenu={(e) => {
          e.preventDefault();
          useStore.getState().set({ menu: { x: e.clientX, y: e.clientY, kind: "ruler", t: timeAtX(e.clientX) } });
        }}
        data-tip={"Click or drag to move the playhead\nShift+drag marks an in–out range"}
      >
        {ticks.map((t) => {
          const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
          return (
            <span key={t} className={major ? "tick major" : "tick"} style={{ left: t * zoom }}>
              {major && <span className="tick-label">{tickLabel(t)}</span>}
            </span>
          );
        })}
        <RangeBar zoom={zoom} />
        {markers?.map((m) => <MarkerFlag key={m.id} marker={m} zoom={zoom} />)}
      </div>
    </div>
  );
}

function MarkerFlag({ marker, zoom }: { marker: Marker; zoom: number }) {
  const renaming = useStore((s) => s.renaming?.kind === "marker" && s.renaming.id === marker.id);
  const fps = useStore((s) => s.project.fps);
  return (
    <div
      className="marker-flag"
      style={{ left: marker.t * zoom, ["--mk" as string]: marker.color }}
      data-tip={`${marker.label || "Marker"} · ${formatTime(marker.t, fps)}\nDrag to move, double-click to name, right-click for more`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const s = useStore.getState();
        s.setPlaying(false);
        const t0 = marker.t;
        const pts = edit.snapPoints(s.project, new Set(), s.time).filter((p) => Math.abs(p - t0) > 1e-6);
        dragSession(e, {
          onStart: () => useStore.getState().begin(),
          onMove: (ev, dx) => {
            const st = useStore.getState();
            let t = Math.max(0, t0 + dx / st.zoom);
            const sn = st.snap && !ev.ctrlKey ? edit.nearest(t, pts, SNAP_PX / st.zoom) : null;
            if (sn !== null) t = sn;
            setSnapAt(sn);
            st.updateFromBase((p) => {
              const m = p.markers?.find((x) => x.id === marker.id);
              if (m) m.t = t;
            });
            tip(ev, formatTime(t, st.project.fps));
          },
          onEnd: (moved) => {
            setSnapAt(null);
            if (moved) useStore.getState().end();
            else useStore.getState().setTime(t0);
          },
        });
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        useStore.getState().set({ renaming: { kind: "marker", id: marker.id } });
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        useStore.getState().set({ menu: { x: e.clientX, y: e.clientY, kind: "marker", markerId: marker.id } });
      }}
    >
      <IconMarker />
      {renaming ? (
        <InlineName
          value={marker.label}
          placeholder="Marker name"
          onDone={(v) => {
            const s = useStore.getState();
            s.set({ renaming: null });
            if (v !== null && v !== marker.label) s.patchMarker(marker.id, { label: v });
          }}
        />
      ) : (
        marker.label && <span className="marker-label">{marker.label}</span>
      )}
    </div>
  );
}

function RangeBar({ zoom }: { zoom: number }) {
  const range = useStore((s) => s.project.range);
  const fps = useStore((s) => s.project.fps);
  if (!range) return null;
  const grab = (part: "start" | "end" | "body") => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const s = useStore.getState();
    const r0 = { ...range };
    const pts = edit.snapPoints(s.project, new Set(), s.time).filter((p) => Math.abs(p - r0.start) > 1e-6 && Math.abs(p - r0.end) > 1e-6);
    dragSession(e, {
      cursor: part === "body" ? "dragging" : "trimming",
      onStart: () => useStore.getState().begin(),
      onMove: (ev, dx) => {
        const st = useStore.getState();
        const tol = st.snap && !ev.ctrlKey ? SNAP_PX / st.zoom : 0;
        const edges = part === "body" ? [r0.start, r0.end] : [part === "start" ? r0.start : r0.end];
        const sn = snapEdges(edges, dx / st.zoom, pts, tol);
        const dt = sn.dt;
        setSnapAt(sn.at);
        const len = r0.end - r0.start;
        const next = part === "body" ? { start: Math.max(0, r0.start + dt), end: Math.max(0, r0.start + dt) + len } : part === "start" ? { start: r0.start + dt, end: r0.end } : { start: r0.start, end: r0.end + dt };
        st.updateFromBase((p) => {
          p.range = edit.cleanRange(next) ?? p.range;
        });
        const cur = useStore.getState().project.range;
        if (cur) tip(ev, `In ${formatTime(cur.start, fps)} · Out ${formatTime(cur.end, fps)} · ${formatTime(cur.end - cur.start, fps)} long`);
      },
      onEnd: (moved) => {
        setSnapAt(null);
        if (moved) useStore.getState().end();
      },
    });
  };
  return (
    <div className="range-bar" style={{ left: range.start * zoom, width: (range.end - range.start) * zoom }} onPointerDown={grab("body")} data-tip={`In–out range, ${formatTime(range.end - range.start, fps)} long\nDrag to move it, drag its ends to change it. Alt+X clears it.`}>
      <span className="range-handle start" onPointerDown={grab("start")} aria-hidden="true" />
      <span className="range-handle end" onPointerDown={grab("end")} aria-hidden="true" />
    </div>
  );
}

function RangeOverlay({ zoom }: { zoom: number }) {
  const range = useStore((s) => s.project.range);
  if (!range) return null;
  return <div className="range-overlay" style={{ left: HEAD_W + range.start * zoom, width: (range.end - range.start) * zoom, top: RULER_H }} aria-hidden="true" />;
}

function MarkerLines({ zoom }: { zoom: number }) {
  const markers = useStore((s) => s.project.markers);
  if (!markers?.length) return null;
  return (
    <>
      {markers.map((m) => (
        <div key={m.id} className="marker-line" style={{ left: HEAD_W + m.t * zoom, top: RULER_H, ["--mk" as string]: m.color }} aria-hidden="true" />
      ))}
    </>
  );
}

/** A text box that edits a name in place: Enter or clicking away saves, Escape cancels. */
function InlineName({ value, placeholder, onDone }: { value: string; placeholder: string; onDone: (v: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v === null ? null : v.trim());
  };
  return (
    <input
      ref={ref}
      className="inline-name"
      defaultValue={value}
      placeholder={placeholder}
      aria-label={placeholder}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value);
        if (e.key === "Escape") finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

/* ================================================================== tracks */

/** Dropping media here creates a new track above the others. */
function NewTrackZone() {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`new-track-zone${over ? " over" : ""}`}
      data-new-track="1"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(MEDIA_MIME)) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData(MEDIA_MIME);
        if (id) useStore.getState().addMediaToTimeline(id, { newTrack: true, start: timeAtX(e.clientX) });
      }}
    >
      <span style={{ left: HEAD_W + 8 }}>
        <IconPlus /> Drop here to put it on a new track
      </span>
    </div>
  );
}

export function trackLabel(t: Track, project: Project) {
  if (t.name) return t.name;
  if (t.main) return "Main video";
  const same = project.tracks.filter((x) => x.kind === t.kind && !x.main);
  const base = t.kind === "visual" ? "Overlay" : t.kind === "text" ? "Text" : "Audio";
  return same.length > 1 ? `${base} ${same.indexOf(t) + 1}` : base;
}

function TrackHead({ track, project, h }: { track: Track; project: Project; h: number }) {
  const renaming = useStore((s) => s.renaming?.kind === "track" && s.renaming.id === track.id);
  const s = useStore.getState();
  const label = trackLabel(track, project);
  const count = track.clips.length;

  const startReorder = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rows = [...document.querySelectorAll<HTMLElement>(".timeline .track-row")];
    let target = -1;
    dragSession(e, {
      cursor: "dragging",
      onMove: (ev) => {
        // The drop line goes on the row edge nearest the pointer.
        let best = 0;
        let bd = Infinity;
        rows.forEach((r, i) => {
          const rect = r.getBoundingClientRect();
          for (const [y, idx] of [
            [rect.top, i],
            [rect.bottom, i + 1],
          ] as const) {
            const d = Math.abs(ev.clientY - y);
            if (d < bd) {
              bd = d;
              best = idx;
            }
          }
        });
        target = best;
        const ref = rows[Math.min(best, rows.length - 1)].getBoundingClientRect();
        document.documentElement.style.setProperty("--reorder-y", `${best >= rows.length ? ref.bottom : ref.top}px`);
        document.body.classList.add("reorder-line");
        tip(ev, `Move "${label}"`);
      },
      onEnd: (moved) => {
        document.body.classList.remove("reorder-line");
        if (moved && target >= 0) useStore.getState().moveTrack(track.id, target);
      },
    });
  };

  const startResize = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const h0 = h;
    dragSession(e, {
      threshold: 0,
      cursor: "resizing-row",
      onStart: () => useStore.getState().begin(),
      onMove: (_ev, _dx, dy) => {
        const height = clamp(Math.round(h0 + dy), 28, 180);
        useStore.getState().updateFromBase((p) => {
          const t = p.tracks.find((x) => x.id === track.id);
          if (t) t.height = height;
        });
      },
      onEnd: (moved) => moved && useStore.getState().end(),
    });
  };

  return (
    <div
      className={`track-head${track.locked ? " locked" : ""}`}
      style={{ width: HEAD_W }}
      onContextMenu={(e) => {
        e.preventDefault();
        s.set({ menu: { x: e.clientX, y: e.clientY, kind: "track", trackId: track.id } });
      }}
    >
      <span className="track-grip" onPointerDown={startReorder} data-tip="Drag to move this track up or down" aria-hidden="true">
        <IconGrip />
      </span>
      <span className={`track-icon ${track.kind}`} aria-hidden="true">
        {track.kind === "audio" ? <IconMusic /> : track.kind === "text" ? <IconText /> : <IconFilm />}
      </span>
      {renaming ? (
        <InlineName
          value={track.name ?? ""}
          placeholder={label}
          onDone={(v) => {
            const st = useStore.getState();
            st.set({ renaming: null });
            if (v !== null && v !== (track.name ?? "")) st.patchTrack(track.id, { name: v || undefined });
          }}
        />
      ) : (
        <span className="track-name" onDoubleClick={() => s.set({ renaming: { kind: "track", id: track.id } })} data-tip={`${label}${track.main ? "\nThe main track is magnetic: its clips always stay back to back" : ""}\n${count} clip${count === 1 ? "" : "s"} · double-click to rename`}>
          {label}
        </span>
      )}
      <span className="track-tools">
        <button className={`icon-btn small${track.locked ? " on" : ""}`} aria-pressed={!!track.locked} onClick={() => s.patchTrack(track.id, { locked: !track.locked })} aria-label={track.locked ? "Unlock track" : "Lock track"} data-tip={track.locked ? "Unlock track" : "Lock track so nothing on it can change"}>
          {track.locked ? <IconLock /> : <IconUnlock />}
        </button>
        {track.kind === "audio" && (
          <button className={`icon-btn small${track.solo ? " on" : ""}`} aria-pressed={!!track.solo} onClick={() => s.patchTrack(track.id, { solo: !track.solo })} aria-label={track.solo ? "Stop solo" : "Solo track"} data-tip={track.solo ? "Stop solo" : "Solo: hear only this track"}>
            <IconHeadphones />
          </button>
        )}
        {track.kind === "audio" && (
          <button className={`icon-btn small${track.duck ? " on" : ""}`} aria-pressed={!!track.duck} onClick={() => s.patchTrack(track.id, { duck: track.duck ? undefined : true })} aria-label={track.duck ? "Stop lowering this track" : "Lower this track under other sound"} data-tip={track.duck ? "Stop lowering this track" : "Duck: lower this track while others are heard\nFor music under a voice"}>
            <IconDuck />
          </button>
        )}
        {track.kind !== "audio" && (
          <button className={`icon-btn small${track.hidden ? " on" : ""}`} aria-pressed={track.hidden} onClick={() => s.patchTrack(track.id, { hidden: !track.hidden })} aria-label={track.hidden ? "Show track" : "Hide track"} data-tip={track.hidden ? "Show track" : "Hide this track in the preview and the export"}>
            {track.hidden ? <IconEyeOff /> : <IconEye />}
          </button>
        )}
        {track.kind !== "text" && (
          <button className={`icon-btn small${track.muted ? " on" : ""}`} aria-pressed={track.muted} onClick={() => s.patchTrack(track.id, { muted: !track.muted })} aria-label={track.muted ? "Unmute track" : "Mute track"} data-tip={track.muted ? "Unmute track" : "Mute track"}>
            {track.muted ? <IconMute /> : <IconVolume />}
          </button>
        )}
      </span>
      <span className="track-resize" onPointerDown={startResize} data-tip="Drag to make the track taller or shorter" aria-hidden="true" />
    </div>
  );
}

const mediaKindOf = (m: Media) => trackKindFor(m.kind === "audio" ? "audio" : m.kind === "image" ? "image" : "video");

const TrackRow = memo(function TrackRow({ track, project, zoom, vp }: { track: Track; project: Project; zoom: number; vp: Viewport }) {
  const media = useStore((s) => s.media);
  const selection = useStore((s) => s.selection);
  const h = trackHeight(track);
  const [ghost, setGhost] = useState<{ start: number; dur: number; ok: boolean } | null>(null);

  const dropTime = (clientX: number, dur: number) => {
    const s = useStore.getState();
    const t = timeAtX(clientX);
    if (!s.snap) return t;
    const pts = edit.snapPoints(s.project, new Set(), s.time);
    const sn = snapEdges([t, t + dur], 0, pts, SNAP_PX / s.zoom);
    return Math.max(0, t + sn.dt);
  };

  return (
    <div className={`track-row ${track.kind}${track.main ? " main" : ""}${track.locked ? " locked" : ""}`} style={{ height: h }}>
      <TrackHead track={track} project={project} h={h} />
      <div
        className={`lane${ghost ? " drop-over" : ""}${track.hidden ? " is-hidden" : ""}`}
        data-track-id={track.id}
        data-track-kind={track.kind}
        data-locked={track.locked ? "1" : undefined}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget || e.button !== 0) return;
          laneDown(e);
        }}
        onDoubleClick={(e) => {
          if (e.target !== e.currentTarget) return;
          // Double-clicking a gap closes it.
          if (useStore.getState().closeGapAt(track.id, timeAtX(e.clientX))) useStore.getState().toast("info", "Gap closed");
        }}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          useStore.getState().set({ menu: { x: e.clientX, y: e.clientY, kind: "lane", trackId: track.id, t: timeAtX(e.clientX) } });
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes(MEDIA_MIME)) return;
          e.preventDefault();
          const m = useStore.getState().media[mediaDrag() ?? ""];
          const ok = (m ? mediaKindOf(m) === track.kind : true) && !track.locked;
          e.dataTransfer.dropEffect = "copy";
          const dur = m ? (m.kind === "image" ? 5 : Math.max(0.1, m.duration)) : 3;
          const start = dropTime(e.clientX, dur);
          if (!ghost || Math.abs(ghost.start - start) > 1e-3 || ghost.ok !== ok) setGhost({ start, dur, ok });
        }}
        onDragLeave={() => setGhost(null)}
        onDrop={(e) => {
          const g = ghost;
          setGhost(null);
          const id = e.dataTransfer.getData(MEDIA_MIME);
          const s = useStore.getState();
          const m = s.media[id];
          if (!m) return;
          const fits = mediaKindOf(m) === track.kind && !track.locked;
          s.placeMedia([id], { trackId: fits ? track.id : null, start: g?.start ?? timeAtX(e.clientX) });
        }}
      >
        {track.clips.map((c, i) => {
          const x = c.start * zoom;
          const w = c.duration * zoom;
          if (x > vp.left + vp.width + 200 || x + w < vp.left - 200) return null;
          return <ClipView key={c.id} clip={c} index={i} track={track} media={c.mediaId ? media[c.mediaId] : undefined} zoom={zoom} height={h} selected={selection.includes(c.id)} vp={vp} />;
        })}
        {ghost && (
          <div className={`drop-ghost${ghost.ok ? "" : " elsewhere"}`} style={{ left: ghost.start * zoom, width: Math.max(4, ghost.dur * zoom), height: h - 6 }} aria-hidden="true">
            {ghost.ok ? (track.main ? "Insert here" : "Drop here") : "Goes on a matching track"}
          </div>
        )}
        {track.main &&
          track.clips.map((c, i) => {
            const cut = cutBefore(track, i);
            if (!cut) return null;
            const name = TRANSITIONS.find((t) => t.kind === cut.kind)?.name ?? "Transition";
            const w = Math.max(16, cut.duration * zoom);
            return (
              <button
                key={`tr-${c.id}`}
                className="cut-transition"
                style={{ left: cut.at * zoom - w / 2, width: w, top: h / 2 - 10 }}
                data-tip={`${name}, ${cut.duration.toFixed(2)} s\nClick to edit`}
                aria-label={`${name} transition, ${cut.duration.toFixed(2)} seconds. Edit`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  useStore.getState().select([c.id]);
                  window.dispatchEvent(new Event("rexcut:edit-transition"));
                }}
              >
                <IconTransition />
              </button>
            );
          })}
      </div>
    </div>
  );
});

/** Empty lane: a click moves the playhead and clears the selection, a drag draws a selection box. */
function laneDown(e: React.PointerEvent) {
  const s = useStore.getState();
  s.setPlaying(false);
  const additive = e.shiftKey || e.ctrlKey || e.metaKey;
  const base = additive ? s.selection : [];
  const t0 = timeAtX(e.clientX);
  const y0 = e.clientY;
  const content = (e.currentTarget as HTMLElement).closest(".timeline-content") as HTMLElement;
  const css = document.documentElement.style;
  dragSession(e, {
    threshold: 4,
    onMove: (ev) => {
      const t1 = timeAtX(ev.clientX);
      const top = Math.min(y0, ev.clientY);
      const bottom = Math.max(y0, ev.clientY);
      const rows = new Set<string>();
      for (const lane of document.querySelectorAll<HTMLElement>(".timeline .lane[data-track-id]")) {
        const r = lane.getBoundingClientRect();
        if (r.bottom > top && r.top < bottom && !lane.dataset.locked) rows.add(lane.dataset.trackId!);
      }
      const st = useStore.getState();
      const hit = edit.clipsInBox(st.project, Math.min(t0, t1), Math.max(t0, t1), rows);
      st.set({ selection: [...new Set([...base, ...(st.linkedSelection ? edit.withLinked(st.project, hit) : hit)])] });
      const c = content.getBoundingClientRect();
      css.setProperty("--mq-l", `${HEAD_W + Math.min(t0, t1) * st.zoom}px`);
      css.setProperty("--mq-w", `${Math.abs(t1 - t0) * st.zoom}px`);
      css.setProperty("--mq-t", `${top - c.top}px`);
      css.setProperty("--mq-h", `${bottom - top}px`);
      document.body.classList.add("marquee-on");
      tip(ev, hit.length ? `${hit.length} clip${hit.length === 1 ? "" : "s"}` : "Drag over clips to select them");
    },
    onEnd: (moved) => {
      document.body.classList.remove("marquee-on");
      if (moved) return;
      const st = useStore.getState();
      if (!additive) st.select([]);
      st.setTime(t0);
    },
  });
}

/* ================================================================== clips */

type Grip = "body" | "start" | "end";

const ClipView = memo(function ClipView({ clip, index, track, media, zoom, height, selected, vp }: { clip: Clip; index: number; track: Track; media?: Media; zoom: number; height: number; selected: boolean; vp: Viewport }) {
  const x = clip.start * zoom;
  const w = Math.max(2, clip.duration * zoom);
  const ch = height - 6;
  const [razorX, setRazorX] = useState<number | null>(null);
  const tool = useStore((s) => s.tool);
  const fps = useStore((s) => s.project.fps);
  const lifted = useStore((s) => s.lifted.length > 0 && s.lifted.includes(clip.id));

  const onPointerDown = (grip: Grip) => (e: React.PointerEvent) => {
    if (e.button !== 0 || track.locked) return;
    e.stopPropagation();
    const s = useStore.getState();
    s.setPlaying(false);

    if (s.tool === "razor") {
      let t = timeAtX(e.clientX);
      if (s.snap && !e.ctrlKey) t = edit.nearest(t, [s.time, ...(s.project.markers ?? []).map((m) => m.t)], SNAP_PX / s.zoom) ?? t;
      s.razorAt(clip.id, t, e.shiftKey);
      return;
    }
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      s.select([clip.id], true);
      return;
    }
    if (!s.selection.includes(clip.id)) s.select([clip.id]);

    if (grip !== "body") {
      if (s.tool === "roll") return startRoll(e, clip, grip);
      return startTrim(e, clip, grip, s.tool === "ripple");
    }
    if (s.tool === "slip") return startSlip(e, clip);
    if (s.tool === "slide") return startSlide(e, clip);
    startMove(e, clip, track);
  };

  const missing = media?.missing || (!!clip.mediaId && !media);
  const label = clipName(clip, media) ?? "Missing media";
  const showWaveStrip = clip.kind === "video" && !clip.freeze && !!media?.waveform && clip.volume > 0 && ch >= 40;
  const waveH = showWaveStrip ? Math.round(ch * 0.4) : 0;
  const prevTouch = index > 0 && Math.abs(clipEnd(track.clips[index - 1]) - clip.start) < edit.TOUCH;
  const trimTip =
    tool === "roll"
      ? "Drag to roll this cut"
      : tool === "ripple"
        ? "Drag to ripple trim"
        : isEndless(clip)
          ? "Drag to make it as long or short as you like\nShift pushes the clips after it"
          : "Drag to trim\nShift pushes the clips after it";

  return (
    <div
      className={`clip ${clip.kind}${selected ? " selected" : ""}${missing ? " missing" : ""}${clip.linkId ? " linked" : ""}${clip.color ? " colored" : ""}${lifted ? " lifted" : ""}${w < 36 ? " narrow" : ""}`}
      style={{ left: x, width: w, height: ch, ["--clip-color" as string]: clip.color }}
      onPointerDown={onPointerDown("body")}
      onPointerMove={(e) => {
        if (tool !== "razor") return;
        const r = e.currentTarget.getBoundingClientRect();
        setRazorX(e.clientX - r.left);
      }}
      onPointerLeave={() => setRazorX(null)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        window.dispatchEvent(new Event("rexcut:focus-inspector"));
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const s = useStore.getState();
        if (!s.selection.includes(clip.id)) s.select([clip.id]);
        s.set({ menu: { x: e.clientX, y: e.clientY, kind: "clips", t: timeAtX(e.clientX), trackId: track.id } });
      }}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-haspopup="menu"
      aria-label={`${clip.kind} clip ${label}, ${formatTime(clip.duration, fps)} long`}
      onKeyDown={(e) => {
        const s = useStore.getState();
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          s.select([clip.id]);
        } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          e.stopPropagation();
          if (!s.selection.includes(clip.id)) s.select([clip.id]);
          const r = e.currentTarget.getBoundingClientRect();
          s.set({ menu: { x: r.left + 8, y: r.bottom + 4, kind: "clips", trackId: track.id } });
        }
      }}
    >
      {clip.kind === "video" && media?.thumbs && <Thumbnails clip={clip} media={media} zoom={zoom} height={ch - waveH} vp={vp} x={x} />}
      {clip.kind === "image" && media?.previewUrl && <div className="clip-image" style={{ backgroundImage: `url("${media.previewUrl}")`, backgroundSize: `auto ${ch}px` }} />}
      {clip.kind === "audio" && media?.waveform && <WaveformView clip={clip} media={media} zoom={zoom} height={ch} top={0} vp={vp} x={x} />}
      {showWaveStrip && <WaveformView clip={clip} media={media!} zoom={zoom} height={waveH} top={ch - waveH} vp={vp} x={x} strip />}
      {clip.color && <span className="clip-color" aria-hidden="true" />}
      <span className="clip-label">
        {clip.linkId && (
          <span className="clip-badge" data-tip="Linked: moves together with its partner" aria-label="Linked">
            <IconLink />
          </span>
        )}
        {clip.freeze ? <b className="clip-speed">Freeze</b> : clip.ramp ? <b className="clip-speed">Ramp {+clip.speed.toFixed(2)}×</b> : clip.speed !== 1 && <b className="clip-speed">{+clip.speed.toFixed(2)}×</b>}
        {clip.reversed && <b className="clip-speed">Reversed</b>}
        <span className="clip-name">{label}</span>
        {w > 140 && <span className="clip-dur">{formatTime(clip.duration, fps)}</span>}
      </span>
      {(clip.fadeIn > 0 || clip.fadeOut > 0) && (
        <svg className="clip-fades" width={w} height={ch} aria-hidden="true">
          {clip.fadeIn > 0 && <path d={`M0 ${ch} L${clip.fadeIn * zoom} 0 L0 0Z`} />}
          {clip.fadeOut > 0 && <path d={`M${w} ${ch} L${w - clip.fadeOut * zoom} 0 L${w} 0Z`} />}
        </svg>
      )}
      {selected && clip.keyframes && (
        <span className="clip-keys" aria-hidden="true">
          {keyTimes(clip)
            .filter((t) => t >= -1e-6 && t <= clip.duration + 1e-6)
            .map((t) => (
              <span key={t} className="clip-key" style={{ left: t * zoom }} />
            ))}
        </span>
      )}
      {selected && !track.locked && tool === "select" && w > 48 && clip.kind !== "text" && <FadeHandles clip={clip} zoom={zoom} />}
      {selected && !track.locked && tool === "select" && clip.kind === "audio" && <VolumeLine clip={clip} height={ch} />}
      {razorX !== null && <span className="razor-line" style={{ left: razorX }} aria-hidden="true" />}
      <span className={`trim left${prevTouch ? " touching" : ""}`} onPointerDown={onPointerDown("start")} data-tip={trimTip} aria-hidden="true" />
      <span className="trim right" onPointerDown={onPointerDown("end")} data-tip={trimTip} aria-hidden="true" />
    </div>
  );
});

/** The clips that go along with a clip: the selection when it is part of it, else the clip and its links. */
function companions(clipId: string): string[] {
  const s = useStore.getState();
  if (s.selection.includes(clipId)) return s.selection;
  return s.linkedSelection ? edit.withLinked(s.project, [clipId]) : [clipId];
}

function startMove(e: React.PointerEvent, clip: Clip, track: Track) {
  const s = useStore.getState();
  const ids = companions(clip.id);
  const linked = new Set(edit.withLinked(s.project, [clip.id]));
  const single = ids.every((id) => linked.has(id));
  const kind = trackKindFor(clip.kind);
  const orig = { ...clip };
  const span = edit.spanOf(s.project, ids) ?? { start: clip.start, end: clipEnd(clip) };
  const pts = edit.snapPoints(s.project, new Set(ids), s.time);
  const rows = edit.tracksFor(s.project, kind, false);
  const fromRow = rows.findIndex((t) => t.id === track.id);
  let rowDelta = 0;
  // Where the clip goes stays put while the pointer is off the lanes (over the headers, above or below the
  // timeline), so leaving the timeline never throws the clip back to where it started.
  let target = track.id;
  let makeNew = false;
  // A new track keeps the same id for the whole drag, so the pointer can sit on it without it flickering away.
  const newId = uid("t");
  // Where in the clip it was grabbed, so the floating copy stays under the same spot of the pointer.
  const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
  const media = clip.mediaId ? s.media[clip.mediaId] : undefined;
  const ghostBase = {
    w: clamp(clip.duration * s.zoom, 24, 420),
    h: clamp(box.height, 24, 72),
    kind: clip.kind,
    label: clipName(clip, media) ?? "Clip",
    image: clip.kind === "image" ? media?.previewUrl : media?.thumbs?.url,
    color: clip.color,
  };
  const grabX = clamp(e.clientX - box.left, 8, ghostBase.w - 8);
  const grabY = clamp(e.clientY - box.top, 4, ghostBase.h - 4);
  const finish = () => {
    setSnapAt(null);
    useStore.setState({ dragGhost: null, lifted: [] });
  };

  dragSession(e, {
    cursor: "dragging",
    vscroll: true,
    onStart: () => {
      useStore.getState().begin();
      useStore.setState({ lifted: ids });
    },
    onMove: (ev, dx) => {
      const st = useStore.getState();
      const tol = st.snap && !ev.ctrlKey ? SNAP_PX / st.zoom : 0;
      const copy = ev.altKey;
      const lane = laneNear(ev.clientX, ev.clientY);
      const pointerT = timeAtX(ev.clientX);
      let snapped: number | null = null;
      let dt = dx / st.zoom;
      let floating = false;

      if (single) {
        // One clip (with its linked clips): may change rows, go onto or off the main track, or start a new track.
        if (lane?.dataset.newTrack || (lane && lane.dataset.trackId === newId)) makeNew = true;
        else if (lane?.dataset.trackId && lane.dataset.trackKind === kind && !lane.dataset.locked) {
          target = lane.dataset.trackId;
          makeNew = false;
        }
        const sn = snapEdges([orig.start, clipEnd(orig)], dt, pts, tol);
        dt = sn.dt;
        snapped = sn.at;
        let moved = 0;
        st.updateFromBase((p) => {
          const f = findClip(p, clip.id);
          if (!f) return;
          const c = f.clip;
          const from = f.track;
          if (copy) {
            const dup: Clip = { ...structuredClone(c), id: uid("c") };
            delete dup.linkId;
            from.clips.splice(f.index, 0, dup);
          }
          let dest = p.tracks.find((t) => t.id === target) ?? from;
          if (makeNew) {
            dest = { ...newTrack(kind), id: newId };
            edit.insertTrack(p, dest);
          }
          if (dest !== from) {
            from.clips.splice(from.clips.indexOf(c), 1);
            dest.clips.push(c);
          }
          if (dest.main) {
            // The main track keeps its clips back to back, so the clip waits in the slot it would drop into
            // and a copy of it follows the pointer.
            edit.insertOnMain(dest, c, pointerT);
            snapped = null;
            floating = true;
          } else {
            c.start = Math.max(0, orig.start + dt);
            if (st.overwrite) edit.overwriteRange(dest, c.start, clipEnd(c), new Set([c.id]));
            else resolveOverlaps(dest, c.id);
          }
          if (from.main && from !== dest) packTrack(from);
          moved = c.start - orig.start;
          const partners = ids.filter((id) => id !== clip.id);
          if (partners.length) edit.moveClips(p, partners, moved, { overwrite: st.overwrite, copy });
        }, { keepTracks: true });
        tip(ev, `${copy ? "Copy · " : ""}${makeNew ? "New track · " : ""}${formatTime(Math.max(0, orig.start + moved), st.project.fps)}  ${fmtDelta(moved, st.project.fps)}`);
      } else {
        // A group keeps its shape: it moves in time and up or down whole rows.
        const sn = snapEdges([span.start, span.end], dt, pts, tol);
        dt = sn.dt;
        snapped = sn.at;
        if (lane?.dataset.trackId && lane.dataset.trackKind === kind) {
          const row = rows.findIndex((t) => t.id === lane.dataset.trackId);
          if (row >= 0 && fromRow >= 0) rowDelta = row - fromRow;
        }
        let applied = 0;
        st.updateFromBase((p) => {
          applied = edit.moveClips(p, ids, dt, { trackDelta: rowDelta, overwrite: st.overwrite, copy }).dt;
        }, { keepTracks: true });
        tip(ev, `${copy ? "Copy" : "Move"} ${ids.length} clips  ${fmtDelta(applied, st.project.fps)}`);
      }
      setSnapAt(snapped);
      // Off the timeline the clip can only follow along the time axis, so a copy also rides with the pointer.
      const r = scroller?.getBoundingClientRect();
      if (r && (ev.clientY < r.top || ev.clientY > r.bottom || ev.clientX < r.left + HEAD_W || ev.clientX > r.right)) floating = true;
      useStore.setState({
        dragGhost: floating && single ? { ...ghostBase, x: ev.clientX - grabX, y: ev.clientY - grabY } : null,
      });
    },
    onEnd: (moved) => {
      finish();
      if (moved) useStore.getState().end();
    },
    onCancel: () => {
      finish();
      useStore.getState().cancel();
    },
  });
}

function startTrim(e: React.PointerEvent, clip: Clip, side: "start" | "end", ripple: boolean) {
  const s = useStore.getState();
  const partners = clip.linkId ? companions(clip.id).filter((id) => id !== clip.id && findClip(s.project, id)?.clip.linkId === clip.linkId) : [];
  const edge = side === "start" ? clip.start : clipEnd(clip);
  const pts = edit.snapPoints(s.project, new Set([clip.id, ...partners]), s.time);
  const media = clip.mediaId ? s.media[clip.mediaId] : undefined;
  // Photos and titles have no footage to run out of, so they stretch as far as you drag.
  const endless = isEndless(clip);
  const finish = () => {
    setSnapAt(null);
    useStore.setState({ lifted: [] });
  };
  dragSession(e, {
    cursor: "trimming",
    threshold: 1,
    onStart: () => {
      useStore.getState().begin();
      useStore.setState({ lifted: [clip.id] });
    },
    onMove: (ev, dx) => {
      const st = useStore.getState();
      const tol = st.snap && !ev.ctrlKey ? SNAP_PX / st.zoom : 0;
      const sn = snapEdges([edge], dx / st.zoom, pts, tol);
      // Holding Shift (or Alt) while trimming pushes the clips after it along, like the Ripple tool.
      const rip = ripple || ev.shiftKey || ev.altKey;
      let applied = 0;
      st.updateFromBase((p) => {
        applied = edit.trimClip(p, clip.id, side, sn.dt, st.media, rip);
        for (const id of partners) edit.trimClip(p, id, side, applied, st.media, rip);
      }, { keepTracks: true });
      setSnapAt(sn.at !== null && Math.abs(sn.dt - applied) < 1e-6 ? sn.at : null);
      const now = findClip(useStore.getState().project, clip.id)?.clip;
      if (!now) return tip(ev, null);
      const fps = st.project.fps;
      // Say why the edge stopped short of the pointer, so a blocked trim never feels broken.
      let why = "";
      if (Math.abs(sn.dt - applied) > 0.5 / fps) {
        if (now.duration <= MIN_CLIP + 1e-6) why = "\nShortest a clip can be";
        else if (!endless && side === "end" && now.duration >= maxDuration(now, media) - 1e-3) why = "\nEnd of the footage";
        else if (!endless && side === "start" && edit.headroom(now) < 1e-3) why = "\nStart of the footage";
        else if (side === "start" && now.start <= 1e-6) why = "\nStart of the timeline";
        else if (!rip) why = "\nNext to another clip · hold Shift to push it along";
      }
      tip(ev, `${rip ? "Ripple trim · " : ""}${formatTime(now.duration, fps)} long  ${fmtDelta(side === "end" ? applied : -applied, fps)}${why}`);
    },
    onEnd: (moved) => {
      finish();
      if (moved) useStore.getState().end();
    },
    onCancel: () => {
      finish();
      useStore.getState().cancel();
    },
  });
}

function startRoll(e: React.PointerEvent, clip: Clip, side: "start" | "end") {
  const s = useStore.getState();
  const f = findClip(s.project, clip.id)!;
  const left = side === "end" ? clip : edit.prevTouching(f.track, clip);
  if (!left || !edit.nextTouching(f.track, left)) {
    s.toast("info", "Roll moves a cut between two clips that touch. Drag the edge where they meet.");
    return;
  }
  const cut = clipEnd(left);
  const pts = edit.snapPoints(s.project, new Set([left.id]), s.time).filter((p) => Math.abs(p - cut) > 1e-6);
  dragSession(e, {
    cursor: "trimming",
    threshold: 1,
    onStart: () => useStore.getState().begin(),
    onMove: (ev, dx) => {
      const st = useStore.getState();
      const sn = snapEdges([cut], dx / st.zoom, pts, st.snap && !ev.ctrlKey ? SNAP_PX / st.zoom : 0);
      let applied = 0;
      st.updateFromBase((p) => {
        applied = edit.rollEdit(p, left.id, sn.dt, st.media);
      });
      setSnapAt(sn.at);
      tip(ev, `Roll cut  ${fmtDelta(applied, st.project.fps)}`);
    },
    onEnd: (moved) => {
      setSnapAt(null);
      if (moved) useStore.getState().end();
    },
  });
}

function startSlip(e: React.PointerEvent, clip: Clip) {
  if ((clip.kind !== "video" && clip.kind !== "audio") || clip.freeze) {
    useStore.getState().toast("info", "Slip works on video and audio clips.");
    return;
  }
  const partners = companions(clip.id).filter((id) => id !== clip.id);
  dragSession(e, {
    cursor: "dragging",
    onStart: () => useStore.getState().begin(),
    onMove: (ev, dx) => {
      const st = useStore.getState();
      st.updateFromBase((p) => {
        const applied = edit.slipClip(p, clip.id, dx / st.zoom, st.media);
        for (const id of partners) edit.slipClip(p, id, applied, st.media);
      });
      const now = findClip(useStore.getState().project, clip.id)?.clip;
      tip(ev, now ? `Slip · footage starts at ${formatTime(now.inPoint, st.project.fps)}` : null);
    },
    onEnd: (moved) => moved && useStore.getState().end(),
  });
}

function startSlide(e: React.PointerEvent, clip: Clip) {
  const s = useStore.getState();
  const pts = edit.snapPoints(s.project, new Set([clip.id]), s.time);
  dragSession(e, {
    cursor: "dragging",
    onStart: () => useStore.getState().begin(),
    onMove: (ev, dx) => {
      const st = useStore.getState();
      const sn = snapEdges([clip.start, clipEnd(clip)], dx / st.zoom, pts, st.snap && !ev.ctrlKey ? SNAP_PX / st.zoom : 0);
      let applied = 0;
      st.updateFromBase((p) => {
        applied = edit.slideClip(p, clip.id, sn.dt, st.media);
      });
      setSnapAt(sn.at);
      tip(ev, `Slide  ${fmtDelta(applied, st.project.fps)}`);
    },
    onEnd: (moved) => {
      setSnapAt(null);
      if (moved) useStore.getState().end();
    },
  });
}

/** Handles at the top corners of a selected clip: drag them inward to fade in and out. */
function FadeHandles({ clip, zoom }: { clip: Clip; zoom: number }) {
  const grab = (side: "in" | "out") => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const v0 = side === "in" ? clip.fadeIn : clip.fadeOut;
    dragSession(e, {
      threshold: 1,
      cursor: "trimming",
      onStart: () => useStore.getState().begin(),
      onMove: (ev, dx) => {
        const st = useStore.getState();
        const v = clamp(v0 + (side === "in" ? dx : -dx) / st.zoom, 0, clip.duration);
        st.updateFromBase((p) => {
          const c = findClip(p, clip.id)?.clip;
          if (!c) return;
          if (side === "in") c.fadeIn = v;
          else c.fadeOut = v;
          edit.clampFades(c);
        });
        tip(ev, `Fade ${side} ${v.toFixed(2)} s`);
      },
      onEnd: (moved) => moved && useStore.getState().end(),
    });
  };
  return (
    <>
      <span className="fade-handle in" style={{ left: clip.fadeIn * zoom }} onPointerDown={grab("in")} data-tip="Drag right to fade in" aria-hidden="true" />
      <span className="fade-handle out" style={{ right: clip.fadeOut * zoom }} onPointerDown={grab("out")} data-tip="Drag left to fade out" aria-hidden="true" />
    </>
  );
}

/** Volume line on a selected audio clip: drag it up or down. */
function VolumeLine({ clip, height }: { clip: Clip; height: number }) {
  const top = 4 + (1 - clamp(clip.volume, 0, 2) / 2) * (height - 8);
  return (
    <span
      className="volume-line"
      style={{ top }}
      data-tip={`Volume ${Math.round(clip.volume * 100)}%\nDrag up or down`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        const v0 = clip.volume;
        dragSession(e, {
          threshold: 1,
          cursor: "resizing-row",
          onStart: () => useStore.getState().begin(),
          onMove: (ev, _dx, dy) => {
            const v = Math.round(clamp(v0 - (dy / (height - 8)) * 2, 0, 2) * 100) / 100;
            useStore.getState().updateFromBase((p) => {
              const c = findClip(p, clip.id)?.clip;
              if (c) c.volume = v;
            });
            tip(ev, `Volume ${Math.round(v * 100)}%`);
          },
          onEnd: (moved) => moved && useStore.getState().end(),
        });
      }}
    />
  );
}

/** Only the visible part of a clip gets thumbnail tiles, so long clips at high zoom stay cheap. */
function Thumbnails({ clip, media, zoom, height, vp, x }: { clip: Clip; media: Media; zoom: number; height: number; vp: Viewport; x: number }) {
  const th = media.thumbs!;
  const tileW = (th.tileWidth / th.tileHeight) * height;
  const w = clip.duration * zoom;
  const first = Math.max(0, Math.floor((vp.left - x) / tileW) - 1);
  const last = Math.min(Math.ceil(w / tileW), Math.ceil((vp.left + vp.width - x) / tileW) + 1);
  const tiles = [];
  for (let i = first; i < last; i++) {
    const t = sourceAt(clip, ((i + 0.5) * tileW) / zoom);
    const idx = clamp(Math.floor((t / Math.max(0.001, media.duration)) * th.count), 0, th.count - 1);
    tiles.push(
      <span
        key={i}
        className="thumb"
        style={{
          left: i * tileW,
          width: tileW,
          backgroundImage: `url("${th.url}")`,
          backgroundSize: `${th.count * tileW}px ${height}px`,
          backgroundPosition: `${-idx * tileW}px 0`,
        }}
      />,
    );
  }
  return (
    <div className="thumbs" style={{ height }}>
      {tiles}
    </div>
  );
}

function WaveformView({ clip, media, zoom, height, top, vp, x, strip }: { clip: Clip; media: Media; zoom: number; height: number; top: number; vp: Viewport; x: number; strip?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = clip.duration * zoom;
  const from = Math.max(0, Math.floor(vp.left - x - 100));
  const to = Math.min(w, vp.left + vp.width - x + 100);
  const cw = Math.max(1, Math.floor(to - from));
  const peaks = media.waveform!;
  const key = useMemo(() => `${from}|${cw}|${zoom}|${clip.inPoint}|${clip.speed}|${clip.volume}|${height}|${media.id}|${peaks.peaks.length}|${clip.duration}|${clip.ramp ?? ""}`, [from, cw, zoom, clip.inPoint, clip.speed, clip.volume, height, media.id, peaks.peaks.length, clip.duration, clip.ramp]);

  useEffect(() => {
    const c = ref.current;
    if (!c || to <= from) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = cw * dpr;
    c.height = height * dpr;
    const ctx = c.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cw, height);
    ctx.fillStyle = getComputedStyle(c).color;
    const pps = peaks.peaksPerSecond;
    const mid = strip ? height / 2 : height / 2 + 7;
    const amp = strip ? height / 2 - 3 : (height - 18) / 2;
    const gain = Math.min(2, clip.volume);
    for (let px = 0; px < cw; px++) {
      const t0 = sourceAt(clip, (from + px) / zoom);
      const t1 = sourceAt(clip, (from + px + 1) / zoom);
      let peak = 0;
      for (let i = Math.floor(t0 * pps); i <= Math.floor(t1 * pps); i++) peak = Math.max(peak, peaks.peaks[i] ?? 0);
      // The stored peaks are square roots, which flattens speech and music into a band; this brings the shape back.
      const v = Math.min(1, (peak / 255) ** 1.5 * gain) * amp;
      ctx.fillRect(px, mid - v, 1, Math.max(1, v * 2));
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (to <= from) return null;
  return <canvas ref={ref} className={`wave${strip ? " strip" : ""}`} style={{ left: from, top, width: cw, height }} aria-hidden="true" />;
}

/* ================================================================== guides */

function SnapLine({ zoom }: { zoom: number }) {
  const at = useStore((s) => s.snapAt);
  if (at === null) return null;
  return <div className="snap-line" style={{ left: HEAD_W + at * zoom }} aria-hidden="true" />;
}

function OsDropGuide({ zoom }: { zoom: number }) {
  const drop = useStore((s) => s.osDrop);
  if (!drop) return null;
  return (
    <div className="os-drop-line" style={{ left: HEAD_W + drop.t * zoom }} aria-hidden="true">
      <span>{drop.count > 1 ? `Drop ${drop.count} files here` : "Drop here"}</span>
    </div>
  );
}

/** The copy of a grabbed clip that rides under the pointer while the real one waits in the slot it would drop into. */
function DragGhostView() {
  const g = useStore((s) => s.dragGhost);
  if (!g) return null;
  return (
    <div
      className={`drag-ghost ${g.kind}`}
      style={{ transform: `translate3d(${g.x}px, ${g.y}px, 0)`, width: g.w, height: g.h, ["--clip-color" as string]: g.color }}
      aria-hidden="true"
    >
      {g.image && <span className="drag-ghost-img" style={{ backgroundImage: `url("${g.image}")` }} />}
      <span className="drag-ghost-label">{g.label}</span>
    </div>
  );
}

function DragTipView() {
  const t = useStore((s) => s.dragTip);
  if (!t) return null;
  return (
    <div className="drag-tip" style={{ left: t.x + 14, top: t.y + 18 }} role="status">
      {t.text}
    </div>
  );
}

function Playhead({ zoom }: { zoom: number }) {
  const time = useStore((s) => s.time);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    useStore.getState().setPlaying(false);
    dragSession(e, {
      threshold: 0,
      cursor: "trimming",
      onMove: (ev) => {
        const st = useStore.getState();
        let t = timeAtX(ev.clientX);
        // While scrubbing, the playhead sticks to cuts and markers.
        if (st.snap && !ev.ctrlKey) t = edit.nearest(t, edit.snapPoints(st.project, new Set(), -1), SNAP_PX / st.zoom) ?? t;
        st.setTime(t);
      },
    });
  };
  return (
    <div className="playhead" style={{ transform: `translateX(${HEAD_W + time * zoom}px)` }}>
      <div className="playhead-grip" onPointerDown={onPointerDown} data-tip="Drag to scrub" aria-hidden="true" />
    </div>
  );
}

/** One line under the timeline that says what the current tool does and what is selected. */
function StatusBar() {
  const tool = useStore((s) => s.tool);
  const count = useStore((s) => s.selection.length);
  // A number, not the span itself: a selector that returns a new object every time re-renders forever.
  const selected = useStore((s) => {
    const span = edit.spanOf(s.project, s.selection);
    return span ? span.end - span.start : null;
  });
  const total = useStore((s) => projectDuration(s.project));
  const range = useStore((s) => s.project.range);
  const fps = useStore((s) => s.project.fps);
  const rate = useStore((s) => (s.playing ? s.rate : 0));
  const info = TOOLS.find((t) => t.id === tool)!;
  const Icon = TOOL_ICONS[tool];
  return (
    <footer className="timeline-status" aria-label="Timeline status">
      <span className="st-tool">
        <Icon />
        <b>{info.name}</b>
        <span className="st-hint">{info.hint}</span>
      </span>
      <span className="st-sel">{count ? `${count} clip${count === 1 ? "" : "s"} selected${selected !== null ? ` · ${formatTime(selected, fps)}` : ""}` : "Click a clip to select it, or drag on empty space to select several"}</span>
      <span className="st-right">
        {rate !== 0 && rate !== 1 && <b className="st-rate">{rate > 0 ? "▶" : "◀"} {Math.abs(rate)}×</b>}
        {range && <span className="st-range">In–out {formatTime(range.end - range.start, fps)}</span>}
        <span>Length {formatTime(total, fps)}</span>
      </span>
    </footer>
  );
}
