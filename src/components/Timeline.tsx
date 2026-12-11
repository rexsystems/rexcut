import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import type { Clip, Media, Project, Track } from "../types";
import { MIN_CLIP, TRANSITIONS, clipEnd, collides, cutBefore, findClip, maxDuration, newTrack, projectDuration, resolveOverlaps, trackKindFor } from "../lib/timeline";
import { clamp } from "../lib/time";
import { keyTimes, shiftKeys, shiftedKeys } from "../lib/keyframes";
import { IconDuplicate, IconEye, IconEyeOff, IconFilm, IconMusic, IconMute, IconSplit, IconText, IconTrash, IconTrimEnd, IconTransition, IconTrimStart, IconVolume, IconZoomIn, IconZoomOut } from "./Icons";

const HEAD_W = 132;
const RULER_H = 28;
const SNAP_PX = 8;

function trackHeight(t: Track) {
  if (t.main) return 64;
  if (t.kind === "visual") return 50;
  if (t.kind === "audio") return 44;
  return 34;
}

interface Viewport {
  left: number;
  width: number;
}

export function Timeline() {
  const project = useStore((s) => s.project);
  const zoom = useStore((s) => s.zoom);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [vp, setVp] = useState<Viewport>({ left: 0, width: 1000 });
  const [snap, setSnap] = useState(true);
  const duration = projectDuration(project);
  const contentW = Math.max(vp.width, (duration + 20) * zoom + HEAD_W);

  useLayoutEffect(() => {
    const el = scrollRef.current!;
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
    };
  }, []);

  // Ctrl/Cmd + wheel zooms around the pointer; plain wheel scrolls vertically, Shift+wheel horizontally.
  useEffect(() => {
    const el = scrollRef.current!;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const s = useStore.getState();
      const rect = el.getBoundingClientRect();
      const x = e.clientX - rect.left - HEAD_W;
      const t = (el.scrollLeft + x) / s.zoom;
      const z = clamp(s.zoom * Math.exp(-e.deltaY * 0.002), 2, 600);
      s.setZoom(z);
      requestAnimationFrame(() => (el.scrollLeft = t * z - x));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Keep the playhead visible while playing.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (!s.playing || s.time === prev.time) return;
        const el = scrollRef.current;
        if (!el) return;
        const x = s.time * s.zoom;
        const w = el.clientWidth - HEAD_W;
        if (x > el.scrollLeft + w - 40 || x < el.scrollLeft) el.scrollLeft = x - 40;
      }),
    [],
  );

  // When the first clip lands on an empty timeline, zoom so the whole edit fits.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        if (s.project === prev.project || prev.view !== "editor") return;
        const before = projectDuration(prev.project);
        const after = projectDuration(s.project);
        const el = scrollRef.current;
        if (before > 0 || after <= 0 || !el) return;
        const w = el.clientWidth - HEAD_W - 60;
        s.setZoom(clamp(w / after, 2, 120));
        el.scrollLeft = 0;
      }),
    [],
  );

  const fit = () => {
    const d = projectDuration(useStore.getState().project);
    if (d > 0) {
      useStore.getState().setZoom((vp.width - 60) / d);
      scrollRef.current!.scrollLeft = 0;
    }
  };

  return (
    <section className="timeline" aria-label="Timeline">
      <TimelineToolbar snap={snap} setSnap={setSnap} fit={fit} />
      <div className="timeline-scroll" ref={scrollRef}>
        <div className="timeline-content" style={{ width: contentW }}>
          <Ruler zoom={zoom} vp={vp} />
          <NewTrackZone />
          {project.tracks.map((t, i) => (
            <TrackRow key={t.id} track={t} index={i} project={project} zoom={zoom} vp={vp} snap={snap} />
          ))}
          <TimelineEmpty />
          <div className="timeline-pad" />
          <SnapLine zoom={zoom} />
          <Playhead zoom={zoom} />
        </div>
      </div>
    </section>
  );
}

function TimelineToolbar({ snap, setSnap, fit }: { snap: boolean; setSnap: (v: boolean) => void; fit: () => void }) {
  const selection = useStore((s) => s.selection.length);
  const zoom = useStore((s) => s.zoom);
  const { splitAtPlayhead, trimToPlayhead, deleteSelected, duplicateSelected, setZoom } = useStore.getState();
  return (
    <div className="timeline-toolbar" role="toolbar" aria-label="Timeline tools">
      <button className="tool-btn" onClick={splitAtPlayhead} title="Split the clip under the playhead (S)">
        <IconSplit /> Split
      </button>
      <button className="tool-btn" onClick={() => trimToPlayhead("start")} title="Remove the part of the clip before the playhead (Q)">
        <IconTrimStart /> Trim start
      </button>
      <button className="tool-btn" onClick={() => trimToPlayhead("end")} title="Remove the part of the clip after the playhead (W)">
        <IconTrimEnd /> Trim end
      </button>
      <span className="divider" aria-hidden="true" />
      <button className="tool-btn" onClick={duplicateSelected} disabled={!selection} title="Duplicate the selected clips (Ctrl+D)">
        <IconDuplicate /> Duplicate
      </button>
      <button className="tool-btn danger" onClick={deleteSelected} disabled={!selection} title="Delete the selected clips (Del)">
        <IconTrash /> Delete
      </button>
      <span className="divider" aria-hidden="true" />
      <label className="toggle compact" title="Snap clips to edges and the playhead">
        <input type="checkbox" role="switch" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
        <span className="toggle-track" aria-hidden="true" />
        Snap
      </label>
      <div className="zoom">
        <button className="icon-btn" onClick={() => setZoom(zoom / 1.4)} aria-label="Zoom out" title="Zoom out (-)">
          <IconZoomOut />
        </button>
        <label className="sr-only" htmlFor="zoom-range">
          Timeline zoom
        </label>
        <input id="zoom-range" type="range" min={0} max={1} step={0.001} value={Math.log(zoom / 2) / Math.log(300)} onChange={(e) => setZoom(2 * Math.pow(300, +e.target.value))} />
        <button className="icon-btn" onClick={() => setZoom(zoom * 1.4)} aria-label="Zoom in" title="Zoom in (+)">
          <IconZoomIn />
        </button>
        <button className="btn ghost small" onClick={fit}>
          Fit
        </button>
      </div>
    </div>
  );
}

function TimelineEmpty() {
  const empty = useStore((s) => projectDuration(s.project) === 0);
  if (!empty) return null;
  return (
    <p className="timeline-empty" style={{ left: HEAD_W + 16 }}>
      Drag clips here from the library, or double-click a file to add it to the end.
    </p>
  );
}

const STEPS = [1 / 30, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];

function tickLabel(t: number) {
  const m = Math.floor(t / 60);
  const s = t % 60;
  if (t >= 3600) return `${Math.floor(t / 3600)}:${String(m % 60).padStart(2, "0")}:${String(Math.floor(s)).padStart(2, "0")}`;
  return Number.isInteger(s) ? `${m}:${String(s).padStart(2, "0")}` : `${m}:${s.toFixed(2).padStart(5, "0")}`;
}

function Ruler({ zoom, vp }: { zoom: number; vp: Viewport }) {
  const step = STEPS.find((s) => s * zoom >= 90) ?? 3600;
  const minor = step / 5;
  const from = Math.max(0, Math.floor(vp.left / zoom / step) * step);
  const to = (vp.left + vp.width) / zoom + step;
  const ticks: number[] = [];
  for (let t = from; t <= to; t += minor) ticks.push(+t.toFixed(6));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const lane = e.currentTarget;
    lane.setPointerCapture(e.pointerId);
    const s = useStore.getState();
    s.setPlaying(false);
    const seek = (x: number) => s.setTime((x - lane.getBoundingClientRect().left) / useStore.getState().zoom);
    seek(e.clientX);
    const move = (ev: PointerEvent) => seek(ev.clientX);
    const up = () => {
      lane.removeEventListener("pointermove", move);
      lane.removeEventListener("pointerup", up);
    };
    lane.addEventListener("pointermove", move);
    lane.addEventListener("pointerup", up);
  };

  return (
    <div className="ruler-row" style={{ height: RULER_H }}>
      <div className="track-head ruler-head" style={{ width: HEAD_W }} />
      <div className="ruler" onPointerDown={onPointerDown} title="Click or drag to move the playhead">
        {ticks.map((t) => {
          const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
          return (
            <span key={t} className={major ? "tick major" : "tick"} style={{ left: t * zoom }}>
              {major && <span className="tick-label">{tickLabel(t)}</span>}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** Dropping media here creates a new track above the others. */
function NewTrackZone() {
  const [over, setOver] = useState(false);
  return (
    <div
      className={`new-track-zone${over ? " over" : ""}`}
      data-new-track="1"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("application/x-rexcut-media")) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData("application/x-rexcut-media");
        if (!id) return;
        const lane = e.currentTarget.getBoundingClientRect();
        const s = useStore.getState();
        s.addMediaToTimeline(id, { newTrack: true, start: Math.max(0, (e.clientX - lane.left - HEAD_W) / s.zoom) });
      }}
    >
      <span style={{ left: HEAD_W + 8 }}>Drop here for a new track</span>
    </div>
  );
}

function trackLabel(t: Track, project: Project) {
  if (t.main) return "Main";
  const same = project.tracks.filter((x) => x.kind === t.kind && !x.main);
  const n = same.indexOf(t) + 1;
  const base = t.kind === "visual" ? "Overlay" : t.kind === "text" ? "Text" : "Audio";
  return same.length > 1 ? `${base} ${n}` : base;
}

const TrackRow = memo(function TrackRow({ track, project, zoom, vp, snap }: { track: Track; index: number; project: Project; zoom: number; vp: Viewport; snap: boolean }) {
  const media = useStore((s) => s.media);
  const selection = useStore((s) => s.selection);
  const update = useStore((s) => s.update);
  const h = trackHeight(track);
  const [over, setOver] = useState(false);
  const canMute = track.kind !== "text";
  const canHide = track.kind !== "audio";

  const setFlag = (k: "muted" | "hidden") =>
    update((p) => {
      const t = p.tracks.find((x) => x.id === track.id);
      if (t) t[k] = !t[k];
    });

  return (
    <div className={`track-row ${track.kind}${track.main ? " main" : ""}`} style={{ height: h }}>
      <div className="track-head" style={{ width: HEAD_W }}>
        <span className="track-icon" aria-hidden="true">
          {track.kind === "audio" ? <IconMusic /> : track.kind === "text" ? <IconText /> : <IconFilm />}
        </span>
        <span className="track-name">{trackLabel(track, project)}</span>
        <span className="track-tools">
          {canHide && (
            <button className="icon-btn small" aria-pressed={track.hidden} onClick={() => setFlag("hidden")} aria-label={track.hidden ? "Show track" : "Hide track"} title={track.hidden ? "Show track" : "Hide track"}>
              {track.hidden ? <IconEyeOff /> : <IconEye />}
            </button>
          )}
          {canMute && (
            <button className="icon-btn small" aria-pressed={track.muted} onClick={() => setFlag("muted")} aria-label={track.muted ? "Unmute track" : "Mute track"} title={track.muted ? "Unmute track" : "Mute track"}>
              {track.muted ? <IconMute /> : <IconVolume />}
            </button>
          )}
        </span>
      </div>
      <div
        className={`lane${over ? " drop-over" : ""}${track.hidden ? " is-hidden" : ""}`}
        data-track-id={track.id}
        data-track-kind={track.kind}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget || e.button !== 0) return;
          // Clicking empty space clears the selection and moves the playhead there; keep dragging to scrub.
          const lane = e.currentTarget;
          const s = useStore.getState();
          s.select([]);
          s.setPlaying(false);
          const seek = (x: number) => s.setTime((x - lane.getBoundingClientRect().left) / useStore.getState().zoom);
          seek(e.clientX);
          lane.setPointerCapture(e.pointerId);
          const move = (ev: PointerEvent) => seek(ev.clientX);
          const up = () => {
            lane.removeEventListener("pointermove", move);
            lane.removeEventListener("pointerup", up);
          };
          lane.addEventListener("pointermove", move);
          lane.addEventListener("pointerup", up);
        }}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          const s = useStore.getState();
          s.select([]);
          s.set({ menu: { x: e.clientX, y: e.clientY } });
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("application/x-rexcut-media")) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            setOver(true);
          }
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          const id = e.dataTransfer.getData("application/x-rexcut-media");
          const s = useStore.getState();
          const m = s.media[id];
          if (!m) return;
          const kind = trackKindFor(m.kind === "audio" ? "audio" : m.kind === "image" ? "image" : "video");
          const start = Math.max(0, (e.clientX - e.currentTarget.getBoundingClientRect().left) / s.zoom);
          s.addMediaToTimeline(id, kind === track.kind ? { trackId: track.id, start } : { start });
        }}
      >
        {track.clips.map((c) => {
          const x = c.start * zoom;
          const w = c.duration * zoom;
          if (x > vp.left + vp.width + 200 || x + w < vp.left - 200) return null;
          return <ClipView key={c.id} clip={c} media={c.mediaId ? media[c.mediaId] : undefined} zoom={zoom} height={h} selected={selection.includes(c.id)} vp={vp} snap={snap} />;
        })}
        {track.main &&
          track.clips.map((c, i) => {
            const cut = cutBefore(track, i);
            if (!cut) return null;
            const name = TRANSITIONS.find((t) => t.kind === cut.kind)?.name ?? "Transition";
            const w = Math.max(14, cut.duration * zoom);
            return (
              <button
                key={`tr-${c.id}`}
                className="cut-transition"
                style={{ left: cut.at * zoom - w / 2, width: w, top: h / 2 - 9 }}
                title={`${name}, ${cut.duration.toFixed(2)} s`}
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

function snapPoints(p: Project, exclude: Set<string>): number[] {
  const pts = [0, useStore.getState().time];
  for (const t of p.tracks) for (const c of t.clips) if (!exclude.has(c.id)) pts.push(c.start, clipEnd(c));
  return pts;
}

function nearest(v: number, pts: number[], tol: number): number | null {
  let best: number | null = null;
  let bd = tol;
  for (const p of pts) {
    const d = Math.abs(p - v);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}

type DragMode = "move" | "trim-left" | "trim-right";

const ClipView = memo(function ClipView({ clip, media, zoom, height, selected, vp, snap }: { clip: Clip; media?: Media; zoom: number; height: number; selected: boolean; vp: Viewport; snap: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const x = clip.start * zoom;
  const w = Math.max(2, clip.duration * zoom);

  const onPointerDown = useCallback(
    (mode: DragMode) => (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const s = useStore.getState();
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        s.select([clip.id], true);
        return;
      }
      if (!s.selection.includes(clip.id)) s.select([clip.id]);
      s.setPlaying(false);

      const sx = e.clientX;
      const base = findClip(s.project, clip.id);
      if (!base) return;
      const orig = { ...base.clip };
      const fromTrack = base.track.id;
      const pts = snapPoints(s.project, new Set([clip.id]));
      let started = false;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);

      const move = (ev: PointerEvent) => {
        const dxPx = ev.clientX - sx;
        if (!started) {
          if (Math.abs(dxPx) < 3 && Math.abs(ev.clientY - e.clientY) < 3) return;
          started = true;
          s.begin();
          document.body.classList.add(mode === "move" ? "dragging" : "trimming");
        }
        const z = useStore.getState().zoom;
        const tol = snap ? SNAP_PX / z : 0;
        let dt = dxPx / z;

        // Which lane is under the pointer (for moving between tracks)?
        let targetTrack = fromTrack;
        let makeNew = false;
        if (mode === "move") {
          const el = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => (n as HTMLElement).dataset?.trackId || (n as HTMLElement).dataset?.newTrack) as HTMLElement | undefined;
          if (el?.dataset.newTrack) makeNew = true;
          else if (el?.dataset.trackId && el.dataset.trackKind === trackKindFor(orig.kind)) targetTrack = el.dataset.trackId;
        }

        let snapped: number | null = null;
        const rulerEl = document.querySelector(".timeline .ruler");
        const pointerT = rulerEl ? (ev.clientX - rulerEl.getBoundingClientRect().left) / z : orig.start + dt;

        useStore.getState().updateFromBase((p) => {
          const f = findClip(p, clip.id);
          if (!f) return;
          const c = f.clip;
          const m = media;
          if (mode === "move") {
            let start = Math.max(0, orig.start + dt);
            if (tol) {
              const a = nearest(start, pts, tol);
              const b = nearest(start + orig.duration, pts, tol);
              if (a !== null && (b === null || Math.abs(a - start) <= Math.abs(b - start - orig.duration))) {
                start = a;
                snapped = a;
              } else if (b !== null) {
                start = b - orig.duration;
                snapped = b;
              }
            }
            c.start = Math.max(0, start);
            let dest = p.tracks.find((t) => t.id === targetTrack)!;
            if (makeNew) {
              dest = newTrack(trackKindFor(orig.kind));
              const firstSame = p.tracks.findIndex((t) => t.kind === dest.kind);
              p.tracks.splice(dest.kind === "audio" ? (firstSame < 0 ? p.tracks.length : firstSame) : 0, 0, dest);
            }
            if (dest.id !== f.track.id) {
              f.track.clips.splice(f.index, 1);
              dest.clips.push(c);
            }
            if (dest.main) {
              // Insert where the pointer is, measured against the centres of the other clips; packing closes gaps.
              const centre = pointerT;
              const others = dest.clips.filter((o) => o.id !== c.id).sort((a, b) => a.start - b.start);
              const idx = others.filter((o) => o.start + o.duration / 2 < centre).length;
              c.start = idx < others.length ? others[idx].start - 1e-4 : Number.MAX_SAFE_INTEGER;
            } else if (collides(dest, c.start, c.duration, c.id)) resolveOverlaps(dest, c.id);
          } else if (mode === "trim-left") {
            const minDt = c.kind === "video" || c.kind === "audio" ? -orig.inPoint / orig.speed : -orig.start;
            dt = clamp(dt, Math.max(minDt, -orig.start), orig.duration - MIN_CLIP);
            if (tol && !f.track.main) {
              const sp = nearest(orig.start + dt, pts, tol);
              if (sp !== null) {
                dt = clamp(sp - orig.start, Math.max(minDt, -orig.start), orig.duration - MIN_CLIP);
                snapped = sp;
              }
            }
            if (!f.track.main) c.start = orig.start + dt;
            c.duration = orig.duration - dt;
            c.inPoint = Math.max(0, orig.inPoint + dt * orig.speed);
            c.keyframes = shiftedKeys(orig.keyframes, -dt);
            if (!f.track.main) resolveOverlapsLeft(f.track, c);
          } else {
            const maxD = maxDuration(orig, m);
            let d = clamp(orig.duration + dt, MIN_CLIP, maxD);
            if (tol) {
              const sp = nearest(orig.start + d, pts, tol);
              if (sp !== null) {
                d = clamp(sp - orig.start, MIN_CLIP, maxD);
                snapped = sp;
              }
            }
            c.duration = d;
            if (!f.track.main && collides(f.track, c.start, c.duration, c.id)) resolveOverlaps(f.track, c.id);
          }
        });
        // On the magnetic main track clips are re-packed, so a snap there is not where the clip ends up.
        const onMain = mode === "move" && useStore.getState().project.tracks.find((t) => t.clips.some((x) => x.id === clip.id))?.main;
        const next = onMain ? null : snapped;
        if (useStore.getState().snapAt !== next) useStore.setState({ snapAt: next });
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        document.body.classList.remove("dragging", "trimming");
        useStore.setState({ snapAt: null });
        if (started) useStore.getState().end();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    [clip.id, media, snap],
  );

  const missing = media?.missing || (clip.kind !== "text" && !media);
  const label = clip.kind === "text" ? clip.text?.content.split("\n")[0] || "Text" : (media?.name ?? "Missing media");

  return (
    <div
      ref={ref}
      className={`clip ${clip.kind}${selected ? " selected" : ""}${missing ? " missing" : ""}`}
      style={{ left: x, width: w, height: height - 6 }}
      onPointerDown={onPointerDown("move")}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const s = useStore.getState();
        if (!s.selection.includes(clip.id)) s.select([clip.id]);
        s.set({ menu: { x: e.clientX, y: e.clientY } });
      }}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-haspopup="menu"
      aria-label={`${clip.kind} clip ${label}`}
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
          s.set({ menu: { x: r.left + 8, y: r.bottom + 4 } });
        }
      }}
    >
      {clip.kind === "video" && media?.thumbs && <Thumbnails clip={clip} media={media} zoom={zoom} height={height - 6} vp={vp} x={x} />}
      {clip.kind === "image" && media?.previewUrl && <div className="clip-image" style={{ backgroundImage: `url("${media.previewUrl}")`, backgroundSize: `auto ${height - 6}px` }} />}
      {clip.kind === "audio" && media?.waveform && <WaveformView clip={clip} media={media} zoom={zoom} height={height - 6} vp={vp} x={x} />}
      <span className="clip-label">
        {clip.speed !== 1 && <b className="clip-speed">{clip.speed.toFixed(2).replace(/\.?0+$/, "")}×</b>}
        {label}
      </span>
      {(clip.fadeIn > 0 || clip.fadeOut > 0) && (
        <svg className="clip-fades" width={w} height={height - 6} aria-hidden="true">
          {clip.fadeIn > 0 && <path d={`M0 ${height - 6} L${clip.fadeIn * zoom} 0 L0 0Z`} />}
          {clip.fadeOut > 0 && <path d={`M${w} ${height - 6} L${w - clip.fadeOut * zoom} 0 L${w} 0Z`} />}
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
      <span className="trim left" onPointerDown={onPointerDown("trim-left")} aria-hidden="true" />
      <span className="trim right" onPointerDown={onPointerDown("trim-right")} aria-hidden="true" />
    </div>
  );
});

/** After a left trim moved a clip earlier, push nothing: instead clamp so it cannot run over the previous clip. */
function resolveOverlapsLeft(t: Track, c: Clip) {
  const prev = t.clips.filter((x) => x.id !== c.id && clipEnd(x) <= c.start + c.duration && x.start < c.start + 1e-6).sort((a, b) => clipEnd(b) - clipEnd(a))[0];
  if (prev && clipEnd(prev) > c.start) {
    const fix = clipEnd(prev) - c.start;
    c.start += fix;
    c.duration -= fix;
    c.inPoint += fix * c.speed;
    shiftKeys(c, -fix);
  }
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
    const t = clip.inPoint + ((i + 0.5) * tileW * clip.speed) / zoom;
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
  return <div className="thumbs">{tiles}</div>;
}

function WaveformView({ clip, media, zoom, height, vp, x }: { clip: Clip; media: Media; zoom: number; height: number; vp: Viewport; x: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = clip.duration * zoom;
  const from = Math.max(0, vp.left - x - 100);
  const to = Math.min(w, vp.left + vp.width - x + 100);
  const cw = Math.max(1, Math.floor(to - from));
  const peaks = media.waveform!;
  const key = useMemo(() => `${from}|${cw}|${zoom}|${clip.inPoint}|${clip.speed}|${clip.volume}|${height}`, [from, cw, zoom, clip.inPoint, clip.speed, clip.volume, height]);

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
    const mid = height / 2 + 6;
    const amp = (height - 16) / 2;
    const gain = Math.min(2, clip.volume);
    for (let px = 0; px < cw; px++) {
      const t0 = clip.inPoint + ((from + px) / zoom) * clip.speed;
      const t1 = clip.inPoint + ((from + px + 1) / zoom) * clip.speed;
      let peak = 0;
      for (let i = Math.floor(t0 * pps); i <= Math.floor(t1 * pps); i++) peak = Math.max(peak, peaks.peaks[i] ?? 0);
      const v = Math.min(1, (peak / 255) * gain) * amp;
      ctx.fillRect(px, mid - v, 1, Math.max(1, v * 2));
    }
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (to <= from) return null;
  return <canvas ref={ref} className="wave" style={{ left: from, width: cw, height }} aria-hidden="true" />;
}

function SnapLine({ zoom }: { zoom: number }) {
  const at = useStore((s) => s.snapAt);
  if (at === null) return null;
  return <div className="snap-line" style={{ left: HEAD_W + at * zoom }} aria-hidden="true" />;
}

function Playhead({ zoom }: { zoom: number }) {
  const time = useStore((s) => s.time);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const ruler = el.closest(".timeline-content")!.querySelector(".ruler")!;
    const s = useStore.getState();
    s.setPlaying(false);
    const move = (ev: PointerEvent) => s.setTime((ev.clientX - ruler.getBoundingClientRect().left) / useStore.getState().zoom);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  };
  return (
    <div className="playhead" style={{ transform: `translateX(${HEAD_W + time * zoom}px)` }}>
      <div className="playhead-grip" onPointerDown={onPointerDown} aria-hidden="true" />
    </div>
  );
}
