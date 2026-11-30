import { useStore } from "../store";
import type { Clip, Project, TextStyle } from "../types";
import { ASPECT_PRESETS, findClip, maxDuration } from "../lib/timeline";
import { formatTime } from "../lib/time";
import { FONT_LABELS } from "../engine/draw";
import { ColorField, Slider, Toggle } from "./Controls";

export function Inspector() {
  const selection = useStore((s) => s.selection);
  const clip = useStore((s) => (s.selection.length === 1 ? (findClip(s.project, s.selection[0])?.clip ?? null) : null));

  return (
    <aside className="panel inspector" aria-label="Properties">
      {clip ? (
        <ClipInspector key={clip.id} clip={clip} />
      ) : selection.length > 1 ? (
        <div className="panel-body">
          <h2 className="panel-title">{selection.length} clips selected</h2>
          <p className="muted">Delete, duplicate or split them together. Select one clip to edit its properties.</p>
        </div>
      ) : (
        <ProjectInspector />
      )}
    </aside>
  );
}

function useClipUpdate(id: string) {
  const update = useStore((s) => s.update);
  return (fn: (c: Clip, p: Project) => void) =>
    update((p) => {
      const f = findClip(p, id);
      if (f) fn(f.clip, p);
    });
}

const KIND_LABEL: Record<Clip["kind"], string> = { video: "Video", image: "Image", audio: "Audio", text: "Text" };

function ClipInspector({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const media = useStore((s) => (clip.mediaId ? s.media[clip.mediaId] : undefined));
  const fps = useStore((s) => s.project.fps);
  const visual = clip.kind !== "audio";
  const hasAudio = clip.kind === "audio" || (clip.kind === "video" && media?.hasAudio);
  const timed = clip.kind === "video" || clip.kind === "audio";
  const setText = (patch: Partial<TextStyle>) => set((c) => void (c.text = { ...c.text!, ...patch }));

  return (
    <div className="panel-body">
      <h2 className="panel-title">
        <span className={`kind-dot ${clip.kind}`} aria-hidden="true" />
        {KIND_LABEL[clip.kind]}
        <span className="muted title-meta">
          {formatTime(clip.start, fps)} · {clip.duration.toFixed(2)} s
        </span>
      </h2>
      {media && <p className="muted small ellipsis" title={media.path}>{media.name}</p>}

      {clip.kind === "text" && clip.text && (
        <fieldset>
          <legend>Text</legend>
          <label className="sr-only" htmlFor="text-content">
            Text content
          </label>
          <textarea id="text-content" rows={3} value={clip.text.content} onFocus={useStore.getState().begin} onBlur={useStore.getState().end} onChange={(e) => setText({ content: e.target.value })} />
          <div className="field row">
            <label htmlFor="text-font">Font</label>
            <select id="text-font" value={clip.text.font} onChange={(e) => setText({ font: e.target.value })}>
              {Object.entries(FONT_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <Slider label="Size" value={clip.text.size} min={12} max={400} step={1} unit="px" onChange={(v) => setText({ size: v })} />
          <div className="seg" role="group" aria-label="Text style">
            <button aria-pressed={clip.text.bold} onClick={() => setText({ bold: !clip.text!.bold })} className="seg-btn bold">
              B
            </button>
            <button aria-pressed={clip.text.italic} onClick={() => setText({ italic: !clip.text!.italic })} className="seg-btn italic">
              I
            </button>
            {(["left", "center", "right"] as const).map((a) => (
              <button key={a} aria-pressed={clip.text!.align === a} onClick={() => setText({ align: a })} className="seg-btn">
                {a[0].toUpperCase() + a.slice(1)}
              </button>
            ))}
          </div>
          <div className="color-row">
            <ColorField label="Color" value={clip.text.color} onChange={(v) => setText({ color: v })} />
            <ColorField label="Outline" value={clip.text.strokeColor} onChange={(v) => setText({ strokeColor: v, stroke: clip.text!.stroke || 4 })} />
            <ColorField label="Box" value={clip.text.background ?? "#000000"} onChange={(v) => setText({ background: v })} />
          </div>
          <Slider label="Outline width" value={clip.text.stroke} min={0} max={20} step={0.5} unit="px" onChange={(v) => setText({ stroke: v })} />
          <Toggle label="Background box" checked={!!clip.text.background} onChange={(v) => setText({ background: v ? "rgba(0,0,0,0.6)" : null })} />
        </fieldset>
      )}

      {visual && (
        <fieldset>
          <legend>Transform</legend>
          <Slider label="Scale" value={clip.scale} min={0.05} max={5} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.scale = v))} />
          <Slider label="Position X" value={clip.x} min={-1} max={1} step={0.001} display={100} unit="%" reset={0} onChange={(v) => set((c) => void (c.x = v))} />
          <Slider label="Position Y" value={clip.y} min={-1} max={1} step={0.001} display={100} unit="%" reset={0} onChange={(v) => set((c) => void (c.y = v))} />
          <Slider label="Rotation" value={clip.rotation} min={-180} max={180} step={1} unit="°" reset={0} onChange={(v) => set((c) => void (c.rotation = v))} />
          <Slider label="Opacity" value={clip.opacity} min={0} max={1} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.opacity = v))} />
          <Toggle label="Mirror" checked={clip.flipH} onChange={(v) => set((c) => void (c.flipH = v))} />
        </fieldset>
      )}

      {(clip.kind === "video" || clip.kind === "image") && (
        <fieldset>
          <legend>Adjust</legend>
          <Slider label="Brightness" value={clip.brightness} min={-0.5} max={0.5} step={0.01} display={100} reset={0} onChange={(v) => set((c) => void (c.brightness = v))} />
          <Slider label="Contrast" value={clip.contrast} min={0.2} max={2} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.contrast = v))} />
          <Slider label="Saturation" value={clip.saturation} min={0} max={3} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.saturation = v))} />
        </fieldset>
      )}

      {(timed || hasAudio) && (
        <fieldset>
          <legend>{hasAudio ? "Audio & speed" : "Speed"}</legend>
          {hasAudio && <Slider label="Volume" value={clip.volume} min={0} max={4} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.volume = v))} />}
          {timed && (
            <Slider
              label="Speed"
              value={clip.speed}
              min={0.1}
              max={10}
              step={0.05}
              unit="×"
              reset={1}
              onChange={(v) =>
                set((c) => {
                  // Keep the same source range; the clip gets shorter or longer on the timeline.
                  const src = c.duration * c.speed;
                  c.speed = v;
                  c.duration = Math.min(src / v, maxDuration(c, media));
                })
              }
            />
          )}
        </fieldset>
      )}

      <fieldset>
        <legend>Fade</legend>
        <Slider label="Fade in" value={clip.fadeIn} min={0} max={Math.min(5, clip.duration)} step={0.05} unit="s" reset={0} onChange={(v) => set((c) => void (c.fadeIn = v))} />
        <Slider label="Fade out" value={clip.fadeOut} min={0} max={Math.min(5, clip.duration)} step={0.05} unit="s" reset={0} onChange={(v) => set((c) => void (c.fadeOut = v))} />
      </fieldset>
    </div>
  );
}

function ProjectInspector() {
  const p = useStore((s) => s.project);
  const update = useStore((s) => s.update);
  const ratio = p.width / p.height;

  return (
    <div className="panel-body">
      <h2 className="panel-title">Project</h2>
      <p className="muted small">Select a clip on the timeline to edit it.</p>

      <fieldset>
        <legend>Canvas</legend>
        <ul className="ratio-grid">
          {ASPECT_PRESETS.map((a) => {
            const active = Math.abs(a.w / a.h - ratio) < 0.01;
            const k = 26 / Math.max(a.w, a.h);
            return (
              <li key={a.label}>
                <button
                  className="ratio-btn"
                  aria-pressed={active}
                  title={a.hint}
                  onClick={() =>
                    update((pr) => {
                      pr.width = a.w;
                      pr.height = a.h;
                    })
                  }
                >
                  <span className="ratio-shape" style={{ width: a.w * k, height: a.h * k }} aria-hidden="true" />
                  {a.label}
                </button>
              </li>
            );
          })}
        </ul>
        <p className="muted small">
          {p.width} × {p.height}
        </p>
      </fieldset>

      <fieldset>
        <legend>Playback</legend>
        <div className="field row">
          <label htmlFor="proj-fps">Frame rate</label>
          <select id="proj-fps" value={p.fps} onChange={(e) => update((pr) => void (pr.fps = +e.target.value))}>
            {[23.976, 24, 25, 29.97, 30, 50, 60].map((f) => (
              <option key={f} value={f}>
                {f} fps
              </option>
            ))}
          </select>
        </div>
        <ColorField label="Background" value={p.background} onChange={(v) => update((pr) => void (pr.background = v))} />
      </fieldset>

      <fieldset>
        <legend>Shortcuts</legend>
        <dl className="shortcuts">
          <dt>Space</dt>
          <dd>Play / pause</dd>
          <dt>S or Ctrl+B</dt>
          <dd>Split at playhead</dd>
          <dt>Delete</dt>
          <dd>Delete selected</dd>
          <dt>Ctrl+D</dt>
          <dd>Duplicate</dd>
          <dt>← →</dt>
          <dd>Step one frame (Shift: 1 s)</dd>
          <dt>Ctrl+Z / Ctrl+Shift+Z</dt>
          <dd>Undo / redo</dd>
          <dt>Ctrl + wheel</dt>
          <dd>Zoom the timeline</dd>
        </dl>
      </fieldset>
    </div>
  );
}
