import { useEffect, useState, type ReactNode } from "react";
import { CLIP_COLORS } from "../lib/edit";
import { useStore } from "../store";
import type { Clip, KeyProp, Media, Project, TextStyle, TransitionKind } from "../types";
import { ASPECT_PRESETS, TRANSITION_DEFAULT, TRANSITION_MAX, TRANSITIONS, clipEnd, findClip, isEndless } from "../lib/timeline";
import { EASES, KEY_PROPS, KEY_SNAP, animated, clearKeys, keyIndex, keyTimes, keysOf, setPropAt, toggleKey } from "../lib/keyframes";
import { formatTime } from "../lib/time";
import { shapeName } from "../engine/shapes";
import { FONT_LABELS, FONT_STACKS } from "../engine/draw";
import { activeFilter } from "../lib/filters";
import { ColorField } from "./ColorField";
import { Slider, Toggle } from "./Controls";
import { AreaTab, BlendField, CropSection, EvenVolumeButton, KeySection, LutSection, RampSection, ShapeTab, SoundSections, TimeTricks, ToneSliders } from "./ClipEffects";
import { IconDetach, IconHistory, IconKey, IconRotate } from "./Icons";
import { FPS_OPTIONS, Select } from "./Select";
import { TextAnimFields } from "./TextAnimFields";

const FONT_OPTIONS = Object.entries(FONT_LABELS).map(([value, label]) => ({ value, label, style: { fontFamily: FONT_STACKS[value] } }));

type TabId = "text" | "shape" | "area" | "basic" | "color" | "audio" | "speed" | "fade" | "transition";

const TAB_LABEL: Record<TabId, string> = { text: "Text", shape: "Shape", area: "Area", basic: "Basic", color: "Color", audio: "Audio", speed: "Speed", fade: "Fade", transition: "Transition" };

function tabsFor(c: Clip, hasAudio: boolean): TabId[] {
  if (c.kind === "text") return ["text", "basic", "fade"];
  if (c.kind === "shape") return ["shape", "basic", "fade"];
  if (c.kind === "blur") return ["area", "fade"];
  if (c.kind === "image" || c.freeze) return ["basic", "color", "fade"];
  if (c.kind === "audio") return ["audio", "speed", "fade"];
  return hasAudio ? ["basic", "color", "audio", "speed", "fade"] : ["basic", "color", "speed", "fade"];
}

export function Inspector() {
  const selection = useStore((s) => s.selection);
  const clip = useStore((s) => (s.selection.length === 1 ? (findClip(s.project, s.selection[0])?.clip ?? null) : null));
  // Remembered across clips, so stepping through clips keeps you on the same kind of control.
  const [tab, setTab] = useState<TabId>("basic");

  // Coming to a text or shape from another kind of clip, what it says or looks like is what one wants to change first.
  const kind = clip?.kind;
  useEffect(() => {
    if (kind === "text" || kind === "shape") setTab((t) => (t === "basic" ? kind : t));
  }, [kind]);

  // Double-clicking text in the preview jumps straight to its words.
  useEffect(() => {
    const edit = () => {
      setTab("text");
      requestAnimationFrame(() => {
        const el = document.getElementById("text-content") as HTMLTextAreaElement | null;
        el?.focus();
        el?.select();
      });
    };
    // Clicking a transition on the timeline opens its settings.
    const transition = () => setTab("transition");
    // Double-clicking a clip on the timeline points at its settings here.
    const focus = () => {
      const el = document.querySelector<HTMLElement>(".panel.inspector");
      if (!el) return;
      el.classList.remove("flash");
      void el.offsetWidth;
      el.classList.add("flash");
      el.querySelector<HTMLElement>("[role=tab][aria-selected=true], button, input")?.focus({ preventScroll: true });
    };
    window.addEventListener("rexcut:edit-text", edit);
    window.addEventListener("rexcut:edit-transition", transition);
    window.addEventListener("rexcut:focus-inspector", focus);
    return () => {
      window.removeEventListener("rexcut:edit-text", edit);
      window.removeEventListener("rexcut:edit-transition", transition);
      window.removeEventListener("rexcut:focus-inspector", focus);
    };
  }, []);

  return (
    <aside className="panel inspector" aria-label="Properties">
      {clip ? (
        <ClipInspector key={clip.id} clip={clip} tab={tab} setTab={setTab} />
      ) : selection.length > 1 ? (
        <MultiInspector ids={selection} />
      ) : (
        <ProjectInspector />
      )}
    </aside>
  );
}

export function useClipUpdate(id: string) {
  const update = useStore((s) => s.update);
  return (fn: (c: Clip, p: Project) => void) =>
    update((p) => {
      const f = findClip(p, id);
      if (f) fn(f.clip, p);
    });
}

/** What a clip is called in the editor. Undefined when its file is unknown. */
export function clipName(c: Clip, media: Media | undefined): string | undefined {
  if (c.kind === "text") return c.text?.content.split("\n")[0] || "Text";
  if (c.kind === "shape") return c.shape ? shapeName(c.shape) : "Shape";
  if (c.kind === "blur") return c.region?.mode === "pixelate" ? "Pixelate" : "Blur";
  return media?.name;
}

const KIND_LABEL: Record<Clip["kind"], string> = { video: "Video", image: "Photo", audio: "Audio", text: "Text", shape: "Shape", blur: "Hidden area" };

function ClipInspector({ clip, tab, setTab }: { clip: Clip; tab: TabId; setTab: (t: TabId) => void }) {
  const media = useStore((s) => (clip.mediaId ? s.media[clip.mediaId] : undefined));
  const fps = useStore((s) => s.project.fps);
  const hasAudio = clip.kind === "audio" || (clip.kind === "video" && !!media?.hasAudio);
  // A main-track clip that follows another can have a transition into it.
  const afterCut = useStore((s) => {
    const f = findClip(s.project, clip.id);
    return !!f && !!f.track.main && f.index > 0;
  });
  const tabs = afterCut ? [...tabsFor(clip, hasAudio), "transition" as const] : tabsFor(clip, hasAudio);
  const active = tabs.includes(tab) ? tab : tabs[0];
  const name = clipName(clip, media) ?? "Missing file";

  return (
    <>
      <div className="insp-head">
        <span className={`kind-chip ${clip.kind}`}>{clip.freeze ? "Freeze" : KIND_LABEL[clip.kind]}</span>
        <span className="insp-name" title={media?.path ?? name}>
          {name}
        </span>
        <span className="insp-time">
          {formatTime(clip.start, fps)} · {clip.duration.toFixed(2)} s
        </span>
      </div>
      <div className="insp-tabs" role="tablist" aria-label="Clip properties">
        {tabs.map((t) => (
          <button
            key={t}
            role="tab"
            id={`insp-tab-${t}`}
            aria-controls="insp-panel"
            aria-selected={active === t}
            tabIndex={active === t ? 0 : -1}
            className="insp-tab"
            onClick={() => setTab(t)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
              e.preventDefault();
              const i = tabs.indexOf(active);
              const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
              setTab(next);
              document.getElementById(`insp-tab-${next}`)?.focus();
            }}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>
      <div className="panel-body" role="tabpanel" id="insp-panel" aria-labelledby={`insp-tab-${active}`}>
        {active === "text" && <TextTab clip={clip} />}
        {active === "shape" && <ShapeTab clip={clip} />}
        {active === "area" && <AreaPlace clip={clip} />}
        {active === "basic" && <BasicTab clip={clip} media={media} />}
        {active === "color" && <ColorTab clip={clip} />}
        {active === "audio" && <AudioTab clip={clip} media={media} />}
        {active === "speed" && <SpeedTab clip={clip} media={media} />}
        {active === "fade" && <FadeTab clip={clip} />}
        {active === "transition" && <TransitionTab clip={clip} />}
      </div>
    </>
  );
}

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="insp-section">
      <div className="insp-section-head">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Save the current look as a style, or give this text one of the saved looks. */
function MyStylesSection({ clip }: { clip: Clip }) {
  const presets = useStore((s) => s.textPresets);
  const { saveTextPreset, applyTextPreset, deleteTextPreset } = useStore.getState();
  const [naming, setNaming] = useState<string | null>(null);
  const t = clip.text!;
  const same = (p: (typeof presets)[number]) => (Object.keys(p.style) as (keyof typeof p.style)[]).every((k) => p.style[k] === t[k]);
  const save = () => {
    saveTextPreset(clip.id, naming ?? "");
    setNaming(null);
  };
  return (
    <Section
      title="My styles"
      action={
        naming === null && (
          <button className="btn small" onClick={() => setNaming(t.content.split("\n")[0].slice(0, 24))}>
            Save style
          </button>
        )
      }
    >
      {naming !== null && (
        <form
          className="save-style"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <label className="sr-only" htmlFor="style-name">
            Style name
          </label>
          <input
            id="style-name"
            autoFocus
            maxLength={40}
            placeholder="Name this style"
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setNaming(null))}
          />
          <button type="submit" className="btn small primary">
            Save
          </button>
          <button type="button" className="btn small ghost" onClick={() => setNaming(null)}>
            Cancel
          </button>
        </form>
      )}
      {presets.length === 0 ? (
        naming === null && <p className="muted small">Font, size, colors, outline and box, saved together so you can reuse them in any project.</p>
      ) : (
        <div className="chips my-style-chips" role="group" aria-label="Apply a saved style">
          {presets.map((p) => (
            <span key={p.id} className="chip-wrap">
              <button className="chip" aria-pressed={same(p)} onClick={() => applyTextPreset(p.id, [clip.id])} title={`Apply “${p.name}” to this text`}>
                <span className="chip-swatch" style={{ background: p.style.background ?? p.style.color, boxShadow: p.style.stroke ? `inset 0 0 0 2px ${p.style.strokeColor}` : undefined }} aria-hidden="true" />
                {p.name}
              </button>
              <button className="chip-x" onClick={() => deleteTextPreset(p.id)} aria-label={`Delete style ${p.name}`} title="Delete this style">
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </Section>
  );
}

/** Ends the length slider can have; it moves to the next one as a photo or title gets longer. */
const LENGTH_STOPS = [60, 300, 900, 1800, 3600];

/** How long a photo or a title stays on screen; video and audio get their length from trimming. */
function LengthSection({ clip }: { clip: Clip }) {
  const setDuration = useStore((s) => s.setClipDuration);
  // While the slider is being dragged its end stays where it was, so it cannot run away from the pointer.
  const settled = useStore((s) => (s.txBase ? findClip(s.txBase, clip.id)?.clip.duration : undefined)) ?? clip.duration;
  return (
    <Section title="On screen for">
      <div className="chips" role="group" aria-label="Length presets">
        {[1, 3, 5, 10, 30, 60, 300].map((v) => (
          <button key={v} className="chip" aria-pressed={Math.abs(clip.duration - v) < 1e-3} onClick={() => setDuration(clip.id, v)}>
            {v < 60 ? `${v} s` : `${v / 60} min`}
          </button>
        ))}
      </div>
      {/* No upper limit: the slider's end grows with the clip, and any length can be typed (also as m:ss). */}
      <Slider
        label="Length"
        value={clip.duration}
        min={0.1}
        max={Math.max(clip.duration, LENGTH_STOPS.find((m) => m >= settled * 1.25) ?? Math.ceil((settled * 1.25) / 3600) * 3600)}
        step={0.1}
        unit="s"
        inputMax={24 * 3600}
        onChange={(v) => setDuration(clip.id, v)}
      />
    </Section>
  );
}

function TextTab({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const t = clip.text!;
  const setText = (patch: Partial<TextStyle>) => set((c) => void (c.text = { ...c.text!, ...patch }));
  const { begin, end } = useStore.getState();
  return (
    <>
      <Section title="Words">
        <label className="sr-only" htmlFor="text-content">
          Text content
        </label>
        <textarea id="text-content" rows={3} value={t.content} onFocus={begin} onBlur={end} onChange={(e) => setText({ content: e.target.value })} />
      </Section>
      <Section title="Style">
        <div className="field row">
          <label htmlFor="text-font">Font</label>
          <Select id="text-font" value={t.font} options={FONT_OPTIONS} onChange={(font) => setText({ font })} />
        </div>
        <Slider label="Size" value={t.size} min={12} max={400} step={1} unit="px" onChange={(v) => setText({ size: v })} />
        <div className="seg" role="group" aria-label="Text style">
          <button aria-pressed={t.bold} onClick={() => setText({ bold: !t.bold })} className="seg-btn bold" aria-label="Bold">
            B
          </button>
          <button aria-pressed={t.italic} onClick={() => setText({ italic: !t.italic })} className="seg-btn italic" aria-label="Italic">
            I
          </button>
          {(["left", "center", "right"] as const).map((a) => (
            <button key={a} aria-pressed={t.align === a} onClick={() => setText({ align: a })} className="seg-btn">
              {a[0].toUpperCase() + a.slice(1)}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Colors">
        <div className="color-row">
          <ColorField label="Fill" value={t.color} onChange={(v) => setText({ color: v })} />
          <ColorField label="Outline" value={t.strokeColor} onChange={(v) => setText({ strokeColor: v, stroke: t.stroke || 4 })} />
          <ColorField label="Box" value={t.background ?? "#000000"} onChange={(v) => setText({ background: v })} />
        </div>
        <Slider label="Outline width" value={t.stroke} min={0} max={20} step={0.5} unit="px" reset={0} onChange={(v) => setText({ stroke: v })} />
        <Toggle label="Background box" checked={!!t.background} onChange={(v) => setText({ background: v ? "rgba(0,0,0,0.6)" : null })} />
      </Section>
      <Section title="Animation">
        <TextAnimFields value={t.anim} onChange={(anim) => set((c) => void (c.text = { ...c.text!, anim }))} />
        {t.anim?.words && t.anim.words !== "typewriter" && !(t.words && t.words.length) && <p className="muted small">Words are spread evenly over the clip. Auto captions time them to the speech.</p>}
      </Section>
      <MyStylesSection clip={clip} />
      <LengthSection clip={clip} />
    </>
  );
}

function BasicTab({ clip, media }: { clip: Clip; media?: Media }) {
  const set = useClipUpdate(clip.id);
  const pw = useStore((s) => s.project.width);
  const ph = useStore((s) => s.project.height);
  const time = useStore((s) => s.time);
  // Scale at which the source covers the whole canvas instead of fitting inside it.
  const fill = media && media.width && media.height ? Math.max(pw / media.width, ph / media.height) / Math.min(pw / media.width, ph / media.height) : 1;
  const isMedia = clip.kind === "video" || clip.kind === "image";
  // Values as they are at the playhead; edits on an animated property land on a keyframe there.
  const now = Math.min(Math.max(time, clip.start), clipEnd(clip));
  const shown = animated(clip, now);
  const put = (prop: KeyProp, v: number) => set((c) => setPropAt(c, prop, now, v));
  const key = (prop: KeyProp) => <KeyButton clip={clip} prop={prop} />;

  return (
    <>
      <Section title="Position and size">
        {isMedia && (
          <div className="seg" role="group" aria-label="Frame fit">
            <button className="seg-btn" aria-pressed={Math.abs(shown.scale - 1) < 1e-3 && shown.x === 0 && shown.y === 0} onClick={() => set((c) => (setPropAt(c, "scale", now, 1), setPropAt(c, "x", now, 0), setPropAt(c, "y", now, 0)))} title="Show the whole picture, with bars if the shapes differ">
              Fit
            </button>
            <button className="seg-btn" aria-pressed={Math.abs(shown.scale - fill) < 1e-3 && fill !== 1} disabled={fill === 1} onClick={() => set((c) => (setPropAt(c, "scale", now, fill), setPropAt(c, "x", now, 0), setPropAt(c, "y", now, 0)))} title="Cover the whole frame, cropping the edges">
              Fill
            </button>
          </div>
        )}
        <Slider label="Scale" value={shown.scale} min={0.05} max={5} step={0.01} display={100} unit="%" reset={1} onChange={(v) => put("scale", v)} extra={key("scale")} />
        <Slider label="Position X" value={shown.x} min={-1} max={1} step={0.001} display={100} unit="%" reset={0} onChange={(v) => put("x", v)} extra={key("x")} />
        <Slider label="Position Y" value={shown.y} min={-1} max={1} step={0.001} display={100} unit="%" reset={0} onChange={(v) => put("y", v)} extra={key("y")} />
      </Section>
      <Section
        title="Rotation"
        action={
          <button className="btn small" onClick={() => put("rotation", ((((shown.rotation + 90 + 180) % 360) + 360) % 360) - 180)} title="Rotate 90° clockwise">
            <IconRotate /> 90°
          </button>
        }
      >
        <Slider label="Angle" value={shown.rotation} min={-180} max={180} step={1} unit="°" reset={0} onChange={(v) => put("rotation", v)} extra={key("rotation")} />
        <Toggle label="Mirror" checked={clip.flipH} onChange={(v) => set((c) => void (c.flipH = v))} />
      </Section>
      {isMedia && media && <CropSection clip={clip} media={media} />}
      <Section title="Blend">
        <Slider label="Opacity" value={shown.opacity} min={0} max={1} step={0.01} display={100} unit="%" reset={1} onChange={(v) => put("opacity", v)} extra={key("opacity")} />
        <BlendField clip={clip} />
      </Section>
      <AnimationSection clip={clip} />
      {isEndless(clip) && <LengthSection clip={clip} />}
    </>
  );
}

/** Place of a hidden area, with the same keyframes as any other clip, so it can follow what it hides. */
function AreaPlace({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const time = useStore((s) => s.time);
  const now = Math.min(Math.max(time, clip.start), clipEnd(clip));
  const shown = animated(clip, now);
  return (
    <>
      <AreaTab clip={clip} keyButtons={{ x: <KeyButton clip={clip} prop="x" />, y: <KeyButton clip={clip} prop="y" />, at: { x: shown.x, y: shown.y }, put: (prop, v) => set((c) => setPropAt(c, prop, now, v)) }} />
      <AnimationSection clip={clip} />
      <LengthSection clip={clip} />
    </>
  );
}

const PROP_LABEL: Record<KeyProp, string> = { x: "Position X", y: "Position Y", scale: "Scale", rotation: "Angle", opacity: "Opacity" };

/** Diamond next to a property: adds a keyframe at the playhead, or removes the one there. */
function KeyButton({ clip, prop }: { clip: Clip; prop: KeyProp }) {
  const set = useClipUpdate(clip.id);
  const time = useStore((s) => s.time);
  const inside = time >= clip.start - 1e-6 && time <= clipEnd(clip) + 1e-6;
  const keys = keysOf(clip, prop);
  const here = keyIndex(keys, time - clip.start) >= 0;
  const label = !inside ? `Move the playhead over the clip to animate ${PROP_LABEL[prop]}` : here ? `Remove the ${PROP_LABEL[prop]} keyframe here` : `Add a ${PROP_LABEL[prop]} keyframe here`;
  return (
    <button className={`key-btn${keys ? " animated" : ""}`} aria-pressed={here} disabled={!inside} title={label} aria-label={label} onClick={() => set((c) => toggleKey(c, prop, Math.min(Math.max(time, c.start), clipEnd(c))))}>
      <IconKey filled={here} />
    </button>
  );
}

/** Jump between keyframes, pick how motion eases out of the keyframe at the playhead, or stop animating. */
function AnimationSection({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const time = useStore((s) => s.time);
  const seek = useStore((s) => s.setTime);
  const times = keyTimes(clip);
  if (!times.length) {
    return (
      <p className="muted small key-hint">
        To animate, move the playhead, press the diamond next to a value, then change the value somewhere else in the clip.
      </p>
    );
  }
  const local = time - clip.start;
  const prev = [...times].reverse().find((t) => t < local - KEY_SNAP);
  const next = times.find((t) => t > local + KEY_SNAP);
  const animatedProps = KEY_PROPS.filter((p) => keysOf(clip, p));
  const atKeys = animatedProps.map((p) => keysOf(clip, p)![keyIndex(keysOf(clip, p), local)]).filter(Boolean);
  const ease = atKeys.length ? (atKeys[0].ease ?? "smooth") : null;
  return (
    <Section title="Animation">
      <div className="key-nav">
        <button className="btn small" disabled={prev === undefined} onClick={() => seek(clip.start + prev!)} title="Previous keyframe">
          ◀ Previous
        </button>
        <span className="muted small">
          {times.length} keyframe{times.length === 1 ? "" : "s"}
        </span>
        <button className="btn small" disabled={next === undefined} onClick={() => seek(clip.start + next!)} title="Next keyframe">
          Next ▶
        </button>
      </div>
      {ease && (
        <div className="field">
          <span className="muted small">From this keyframe to the next</span>
          <div className="chips" role="group" aria-label="Motion from this keyframe">
            {EASES.map((e) => (
              <button
                key={e.id}
                className="chip"
                aria-pressed={ease === e.id}
                onClick={() =>
                  set((c) => {
                    for (const p of KEY_PROPS) {
                      const k = keysOf(c, p);
                      const i = keyIndex(k, local);
                      if (k && i >= 0) k[i].ease = e.id;
                    }
                  })
                }
              >
                {e.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <p className="muted small">Animated: {animatedProps.map((p) => PROP_LABEL[p]).join(", ")}.</p>
      <button className="btn small" onClick={() => set((c) => KEY_PROPS.forEach((p) => clearKeys(c, p, Math.min(Math.max(time, c.start), clipEnd(c)))))}>
        Stop animating
      </button>
    </Section>
  );
}

function ColorTab({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const f = activeFilter(clip);
  const touched = Math.abs(clip.brightness) > 1e-3 || Math.abs(clip.contrast - 1) > 1e-3 || Math.abs(clip.saturation - 1) > 1e-3 || !!(clip.temperature || clip.tint || clip.shadows || clip.highlights);
  return (
    <>
    <Section
      title={f && f.id !== "none" ? `Adjust · ${f.name} filter` : "Adjust"}
      action={
        <button className="btn small" disabled={!touched} onClick={() => set((c) => (Object.assign(c, { brightness: 0, contrast: 1, saturation: 1 }), delete c.temperature, delete c.tint, delete c.shadows, delete c.highlights))}>
          Reset all
        </button>
      }
    >
      <Slider label="Brightness" value={clip.brightness} min={-0.5} max={0.5} step={0.01} display={100} reset={0} onChange={(v) => set((c) => void (c.brightness = v))} />
      <Slider label="Contrast" value={clip.contrast} min={0.2} max={2} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.contrast = v))} />
      <Slider label="Saturation" value={clip.saturation} min={0} max={3} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.saturation = v))} />
      <ToneSliders clip={clip} />
      <p className="muted small">Ready-made looks are in Filters, on the left.</p>
    </Section>
      <LutSection clip={clip} />
      <KeySection clip={clip} />
    </>
  );
}

function AudioTab({ clip, media }: { clip: Clip; media?: Media }) {
  const set = useClipUpdate(clip.id);
  const detach = useStore((s) => s.detachAudio);
  return (
    <>
      <Section title="Volume" action={<EvenVolumeButton ids={[clip.id]} />}>
        <Slider label="Volume" value={clip.volume} min={0} max={4} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.volume = v))} />
        <Toggle label="Mute this clip" checked={clip.volume === 0} onChange={(v) => set((c) => void (c.volume = v ? 0 : 1))} />
      </Section>
      <SoundSections clip={clip} media={media} />
      {clip.kind === "video" && (
        <Section title="Separate the sound">
          <p className="muted small">Puts the sound on its own audio track so you can trim, move or fade it apart from the picture.</p>
          <button className="btn" onClick={() => detach(clip.id)} disabled={clip.volume === 0}>
            <IconDetach /> Detach audio
          </button>
          {clip.volume === 0 && <p className="muted small">This clip is muted. Turn the volume up to detach its sound.</p>}
        </Section>
      )}
    </>
  );
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 3, 5];

function SpeedTab({ clip }: { clip: Clip; media?: Media }) {
  // Keeps the same footage; the clip gets shorter or longer on the timeline and its keyframes stretch with it.
  const setSpeed = (v: number) => useStore.getState().setSpeed([clip.id], v);
  return (
    <>
    <Section title="Speed">
      <div className="chips" role="group" aria-label="Speed presets">
        {SPEEDS.map((v) => (
          <button key={v} className="chip" aria-pressed={Math.abs(clip.speed - v) < 1e-3} onClick={() => setSpeed(v)}>
            {v}×
          </button>
        ))}
      </div>
      <Slider label="Custom" value={clip.speed} min={0.1} max={10} step={0.05} unit="×" reset={1} onChange={setSpeed} />
      <p className="muted small">
        New length: {clip.duration.toFixed(2)} s. Sound keeps its pitch.
      </p>
    </Section>
      <RampSection clip={clip} />
      {clip.kind === "video" && <TimeTricks clip={clip} />}
    </>
  );
}

const FADES = [0, 0.3, 0.5, 1];

function FadeTab({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const max = Math.min(5, clip.duration);
  const both = clip.fadeIn === clip.fadeOut ? clip.fadeIn : -1;
  return (
    <Section title="Fade in and out">
      <div className="chips" role="group" aria-label="Fade both ends">
        {FADES.map((v) => (
          <button key={v} className="chip" aria-pressed={both === Math.min(v, max)} onClick={() => set((c) => Object.assign(c, { fadeIn: Math.min(v, max), fadeOut: Math.min(v, max) }))}>
            {v === 0 ? "None" : `${v} s`}
          </button>
        ))}
      </div>
      <Slider label="Fade in" value={clip.fadeIn} min={0} max={max} step={0.05} unit="s" reset={0} onChange={(v) => set((c) => void (c.fadeIn = v))} />
      <Slider label="Fade out" value={clip.fadeOut} min={0} max={max} step={0.05} unit="s" reset={0} onChange={(v) => set((c) => void (c.fadeOut = v))} />
      <p className="muted small">
        {clip.kind === "audio" ? "Volume rises and falls." : clip.kind === "video" ? "The picture fades from and to whatever is underneath, and the sound fades with it." : "Fades from and to whatever is underneath."}
      </p>
    </Section>
  );
}

function TransitionTab({ clip }: { clip: Clip }) {
  const setTransition = useStore((s) => s.setTransition);
  const allCuts = useStore((s) => s.transitionAllCuts);
  const prev = useStore((s) => {
    const f = findClip(s.project, clip.id);
    return f && f.index > 0 ? f.track.clips[f.index - 1] : null;
  });
  const tr = clip.transition;
  const limit = Math.min(TRANSITION_MAX, clip.duration, prev?.duration ?? TRANSITION_MAX);
  const pick = (kind: TransitionKind | null) => setTransition(clip.id, kind ? { kind, duration: tr?.duration ?? Math.min(TRANSITION_DEFAULT, limit) } : null);
  return (
    <Section title="Transition into this clip">
      <div className="chips transition-chips" role="group" aria-label="Transition">
        <button className="chip" aria-pressed={!tr} onClick={() => pick(null)}>
          None
        </button>
        {TRANSITIONS.map((t) => (
          <button key={t.kind} className="chip" aria-pressed={tr?.kind === t.kind} onClick={() => pick(t.kind)}>
            {t.name}
          </button>
        ))}
      </div>
      {tr && (
        <>
          <Slider label="Length" value={Math.min(tr.duration, limit)} min={0.1} max={Math.max(0.1, limit)} step={0.05} unit="s" reset={Math.min(TRANSITION_DEFAULT, limit)} onChange={(v) => setTransition(clip.id, { ...tr, duration: v })} />
          <p className="muted small">It plays across the cut, half before and half after. Clips that are too short shorten it.</p>
        </>
      )}
      <button className="btn small" onClick={() => allCuts(tr ? { ...tr } : null)}>
        {tr ? "Use on every cut" : "Remove from every cut"}
      </button>
    </Section>
  );
}

function ProjectInspector() {
  const p = useStore((s) => s.project);
  const path = useStore((s) => s.filePath);
  const update = useStore((s) => s.update);
  const ratio = p.width / p.height;

  return (
    <div className="panel-body">
      <h2 className="panel-title">Project</h2>
      <p className="muted small">Click a clip on the timeline to edit it.</p>

      <Section title="Canvas shape">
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
      </Section>

      <Section title="Playback">
        <div className="field row">
          <label htmlFor="proj-fps">Frame rate</label>
          <Select id="proj-fps" value={p.fps} options={FPS_OPTIONS} fallback={`${p.fps} fps`} onChange={(fps) => update((pr) => void (pr.fps = fps))} />
        </div>
        <ColorField label="Background" value={p.background} onChange={(v) => update((pr) => void (pr.background = v))} />
      </Section>

      {path && (
        <Section title="Safety net">
          <p className="muted small">RexCut keeps earlier versions of this project while you edit.</p>
          <button className="btn small" onClick={() => useStore.getState().set({ versionsOf: { path, name: p.name } })}>
            <IconHistory /> Earlier versions
          </button>
        </Section>
      )}

      <Section title="Keyboard">
        <dl className="shortcuts">
          <dt>Space</dt>
          <dd>Play / pause</dd>
          <dt>S</dt>
          <dd>Split at playhead</dd>
          <dt>Q / W</dt>
          <dd>Cut before / after playhead</dd>
          <dt>↑ / ↓</dt>
          <dd>Previous / next cut</dd>
          <dt>Ctrl+Z</dt>
          <dd>Undo (Shift: redo)</dd>
        </dl>
        <button className="btn small" onClick={() => useStore.getState().set({ helpOpen: true })}>
          All shortcuts <kbd>?</kbd>
        </button>
      </Section>
    </div>
  );
}

const MULTI_SPEEDS = [0.5, 1, 1.5, 2];

/** Several clips selected: the actions that make sense for all of them at once. */
function MultiInspector({ ids }: { ids: string[] }) {
  const linked = useStore((s) => ids.some((id) => findClip(s.project, id)?.clip.linkId));
  const s = useStore.getState();
  return (
    <div className="panel-body">
      <h2 className="panel-title">{ids.length} clips selected</h2>
      <p className="muted small">Drag any of them on the timeline and they all move together. Changes here apply to every selected clip.</p>
      <Section title="Together">
        <div className="multi-actions">
          <button className="btn small" onClick={linked ? s.unlinkSelected : s.linkSelected}>
            {linked ? "Unlink" : "Link together"}
          </button>
          <button className="btn small" onClick={s.duplicateSelected}>
            Duplicate
          </button>
          <button className="btn small" onClick={s.markSelection}>
            Mark in–out
          </button>
          <EvenVolumeButton ids={ids} />
        </div>
      </Section>
      <Section title="Speed">
        <div className="chips" role="group" aria-label="Speed for all selected clips">
          {MULTI_SPEEDS.map((v) => (
            <button key={v} className="chip" onClick={() => s.setSpeed(ids, v)}>
              {v}×
            </button>
          ))}
        </div>
      </Section>
      <Section title="Colour label">
        <div className="swatch-row" role="group" aria-label="Colour label for all selected clips">
          <button className="ctx-swatch none" aria-label="No colour" title="No colour" onClick={() => s.setClipColor(ids, undefined)} />
          {CLIP_COLORS.map((c) => (
            <button key={c} className="ctx-swatch" style={{ background: c }} aria-label={`Colour ${c}`} title="Colour label" onClick={() => s.setClipColor(ids, c)} />
          ))}
        </div>
      </Section>
      <Section title="Remove">
        <div className="multi-actions">
          <button className="btn small" onClick={s.rippleDeleteSelected} title="Delete and close the gaps they leave">
            Ripple delete
          </button>
          <button className="btn small danger" onClick={s.deleteSelected}>
            Delete {ids.length} clips
          </button>
        </div>
      </Section>
    </div>
  );
}
