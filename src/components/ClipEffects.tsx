import { useEffect, useRef } from "react";
import { STICKERS, SHAPES, paintShape } from "../engine/shapes";
import { addLut, evenVolume, refreshLuts, reverseClip } from "../lib/effects";
import { RAMPS, activeRamp, partsOf, rampValues } from "../lib/retime";
import { clipEnd, findClip } from "../lib/timeline";
import { isDesktop } from "../api";
import { useStore } from "../store";
import type { BlendMode, ChromaKey, Clip, Crop, DenoiseLevel, Media, ShapeStyle } from "../types";
import { ColorField } from "./ColorField";
import { Slider, Toggle } from "./Controls";
import { IconCrop, IconPicker, IconPlus, IconReverse, IconSnow } from "./Icons";
import { Section, useClipUpdate } from "./Inspector";
import { Select } from "./Select";

/* ---------------------------------------------------------------- crop and blend */

const FULL: Crop = { l: 0, t: 0, r: 0, b: 0 };
const CROP_SHAPES: { label: string; ratio: number }[] = [
  { label: "1:1", ratio: 1 },
  { label: "4:5", ratio: 4 / 5 },
  { label: "9:16", ratio: 9 / 16 },
  { label: "16:9", ratio: 16 / 9 },
];

/** The biggest crop with the given shape, around the middle of the current one. */
function cropTo(ratio: number, c: Crop, w: number, h: number): Crop {
  const cw = Math.min(1, (ratio * h) / w);
  const ch = Math.min(1, w / ratio / h);
  const cx = Math.min(1 - cw / 2, Math.max(cw / 2, (c.l + 1 - c.r) / 2));
  const cy = Math.min(1 - ch / 2, Math.max(ch / 2, (c.t + 1 - c.b) / 2));
  return { l: cx - cw / 2, r: 1 - cx - cw / 2, t: cy - ch / 2, b: 1 - cy - ch / 2 };
}

export function CropSection({ clip, media }: { clip: Clip; media: Media }) {
  const set = useClipUpdate(clip.id);
  const cropping = useStore((s) => s.cropping === clip.id);
  const crop = clip.crop ?? FULL;
  const shape = ((1 - crop.l - crop.r) * media.width) / ((1 - crop.t - crop.b) * media.height);
  const toggle = () => {
    const s = useStore.getState();
    // The frame has to be on screen to be cropped.
    if (!cropping && (s.time < clip.start || s.time >= clipEnd(clip))) s.setTime(clip.start + Math.min(0.05, clip.duration / 2));
    s.setPlaying(false);
    s.set({ cropping: cropping ? null : clip.id });
  };
  return (
    <Section
      title="Crop"
      action={
        clip.crop && (
          <button className="btn small" onClick={() => set((c) => void delete c.crop)}>
            Reset
          </button>
        )
      }
    >
      <button className={`btn small${cropping ? " primary" : ""}`} aria-pressed={cropping} onClick={toggle}>
        <IconCrop /> {cropping ? "Done" : "Crop on the picture"}
      </button>
      <div className="chips crop-shapes" role="group" aria-label="Crop to a shape">
        {CROP_SHAPES.map((s) => (
          <button key={s.label} className="chip" aria-pressed={!!clip.crop && Math.abs(shape - s.ratio) < 0.01} onClick={() => set((c) => void (c.crop = cropTo(s.ratio, crop, media.width, media.height)))}>
            {s.label}
          </button>
        ))}
      </div>
    </Section>
  );
}

const BLENDS: { value: BlendMode; label: string; note: string }[] = [
  { value: "normal", label: "Normal", note: "Covers what is below" },
  { value: "screen", label: "Screen", note: "Black disappears: fire, light leaks" },
  { value: "lighten", label: "Lighten", note: "Keeps the brighter of the two" },
  { value: "multiply", label: "Multiply", note: "White disappears: ink, paper" },
  { value: "darken", label: "Darken", note: "Keeps the darker of the two" },
  { value: "overlay", label: "Overlay", note: "More contrast and texture" },
  { value: "difference", label: "Difference", note: "Inverts, for glitch looks" },
];

export function BlendField({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  return (
    <div className="field">
      <label htmlFor="clip-blend">Mix with what is below</label>
      <Select
        id="clip-blend"
        value={clip.blend ?? "normal"}
        options={BLENDS}
        onChange={(v) =>
          set((c) => {
            if (v === "normal") delete c.blend;
            else c.blend = v;
          })
        }
      />
    </div>
  );
}

/* ---------------------------------------------------------------- color */

type Tone = "temperature" | "tint" | "shadows" | "highlights";

export function ToneSliders({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const slider = (key: Tone, label: string) => (
    <Slider
      label={label}
      value={clip[key] ?? 0}
      min={-1}
      max={1}
      step={0.01}
      display={100}
      reset={0}
      onChange={(v) =>
        set((c) => {
          if (v) c[key] = v;
          else delete c[key];
        })
      }
    />
  );
  return (
    <>
      {slider("shadows", "Shadows")}
      {slider("highlights", "Highlights")}
      {slider("temperature", "Warmth")}
      {slider("tint", "Tint")}
    </>
  );
}

export function LutSection({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const files = useStore((s) => s.lutFiles);
  useEffect(() => void refreshLuts(), []);
  const pick = (id: string) =>
    set((c) => {
      const file = useStore.getState().lutFiles.find((f) => f.id === id);
      if (!file) delete c.lut;
      else c.lut = { id: file.id, name: file.name, amount: c.lut?.amount ?? 1 };
    });
  const add = async () => {
    const file = await addLut();
    if (file) pick(file.id);
  };
  return (
    <Section
      title="LUT"
      action={
        <button className="btn small" onClick={() => void add()} disabled={!isDesktop()}>
          <IconPlus /> Add .cube
        </button>
      }
    >
      {files.length === 0 && !clip.lut ? (
        <p className="muted small">Color looks made by others or by your camera's maker, as .cube files. They stay in your library for every project.</p>
      ) : (
        <>
          <label className="sr-only" htmlFor="clip-lut">
            LUT
          </label>
          <Select id="clip-lut" value={clip.lut?.id ?? ""} fallback={clip.lut?.name} options={[{ value: "", label: "None" }, ...files.map((f) => ({ value: f.id, label: f.name }))]} onChange={pick} />
          {clip.lut && <Slider label="Strength" value={clip.lut.amount} min={0} max={1} step={0.01} display={100} unit="%" reset={1} onChange={(v) => set((c) => void (c.lut && (c.lut.amount = v)))} />}
        </>
      )}
    </Section>
  );
}

const KEY_DEFAULT: ChromaKey = { color: "#00b140", range: 0.3, soft: 0.2, spill: 0.6 };

export function KeySection({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const picking = useStore((s) => s.picking === clip.id);
  const key = clip.key;
  const put = (patch: Partial<ChromaKey>) => set((c) => void (c.key = { ...KEY_DEFAULT, ...c.key, ...patch }));
  return (
    <Section title="Green screen">
      <Toggle
        label="Remove a color"
        checked={!!key}
        onChange={(on) => {
          useStore.getState().set({ picking: null });
          if (on) put({});
          else set((c) => void delete c.key);
        }}
      />
      {key ? (
        <>
          <div className="key-color">
            <ColorField label="Screen color" value={key.color} onChange={(color) => put({ color })} />
            <button className={`btn small${picking ? " primary" : ""}`} aria-pressed={picking} onClick={() => useStore.getState().set({ picking: picking ? null : clip.id })}>
              <IconPicker /> {picking ? "Click the screen" : "Pick from picture"}
            </button>
          </div>
          <Slider label="Range" value={key.range} min={0} max={1} step={0.01} display={100} unit="%" reset={KEY_DEFAULT.range} onChange={(range) => put({ range })} />
          <Slider label="Soft edge" value={key.soft} min={0} max={1} step={0.01} display={100} unit="%" reset={KEY_DEFAULT.soft} onChange={(soft) => put({ soft })} />
          <Slider label="Remove color cast" value={key.spill} min={0} max={1} step={0.01} display={100} unit="%" reset={KEY_DEFAULT.spill} onChange={(spill) => put({ spill })} />
        </>
      ) : (
        <p className="muted small">Put this clip on a track above the background, then remove its green or blue screen.</p>
      )}
    </Section>
  );
}

/* ---------------------------------------------------------------- time */

/** The speed through a clip as a small graph, drawn from the same parts the export plays. */
function RampShape({ values }: { values: number[] }) {
  const top = Math.max(...values);
  const points = values.map((v, i) => `${((i + 0.5) / values.length) * 48},${20 - (v / top) * 18}`);
  return (
    <svg width="48" height="22" viewBox="0 0 48 22" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <polyline points={points.join(" ")} />
    </svg>
  );
}

export function RampSection({ clip }: { clip: Clip }) {
  const setRamp = useStore((s) => s.setRamp);
  const on = activeRamp(clip);
  const speeds = partsOf(clip).map((p) => p.speed);
  return (
    <Section title="Speed ramp">
      <div className="ramps" role="group" aria-label="Speed ramp">
        <button className="ramp" aria-pressed={!clip.ramp} onClick={() => setRamp([clip.id], null)} title="The same speed all the way">
          <RampShape values={[1, 1]} />
          Steady
        </button>
        {RAMPS.map((r) => (
          <button key={r.id} className="ramp" aria-pressed={on === r} onClick={() => setRamp([clip.id], rampValues(r))} title={r.hint}>
            <RampShape values={rampValues(r)} />
            {r.name}
          </button>
        ))}
      </div>
      {clip.ramp && (
        <p className="muted small">
          From {Math.min(...speeds).toFixed(1)}× to {Math.max(...speeds).toFixed(1)}×. The slider above sets the average.
        </p>
      )}
    </Section>
  );
}

export function TimeTricks({ clip }: { clip: Clip }) {
  const job = useStore((s) => s.job);
  const freeze = useStore((s) => s.freezeFrame);
  return (
    <Section title="Time tricks">
      <div className="multi-actions">
        <button className="btn small" onClick={freeze} title="Hold the frame under the playhead for 2 seconds (F)">
          <IconSnow /> Freeze frame
        </button>
        <button className="btn small" onClick={() => void reverseClip(clip.id)} disabled={!!job || !isDesktop()}>
          <IconReverse /> {clip.reversed ? "Play forwards" : "Reverse"}
        </button>
      </div>
      {!clip.reversed && <p className="muted small">Reversing makes a new file next to your projects. Your original is not touched.</p>}
    </Section>
  );
}

/* ---------------------------------------------------------------- sound */

const NOISE: { id: DenoiseLevel | null; label: string }[] = [
  { id: null, label: "Off" },
  { id: "light", label: "Light" },
  { id: "strong", label: "Strong" },
];

export function SoundSections({ clip, media }: { clip: Clip; media?: Media }) {
  const set = useClipUpdate(clip.id);
  const track = useStore((s) => findClip(s.project, clip.id)?.track);
  const patchTrack = useStore((s) => s.patchTrack);
  const waiting = clip.denoise && media && !media.clean?.[clip.denoise];
  return (
    <>
      <Section title="Background noise">
        <div className="seg" role="group" aria-label="Noise reduction">
          {NOISE.map((n) => (
            <button
              key={n.label}
              className="seg-btn"
              aria-pressed={(clip.denoise ?? null) === n.id}
              disabled={!isDesktop()}
              onClick={() =>
                set((c) => {
                  if (n.id) c.denoise = n.id;
                  else delete c.denoise;
                })
              }
            >
              {n.label}
            </button>
          ))}
        </div>
        {waiting ? (
          <p className="status-line" role="status">
            <span className="spinner" aria-hidden="true" /> Listening for the noise…
          </p>
        ) : (
          <p className="muted small">Takes out steady sounds like fans, hiss and hum.</p>
        )}
      </Section>
      {clip.kind === "audio" && track && (
        <Section title="Under a voice">
          <Toggle label="Lower this track when others are heard" checked={!!track.duck} onChange={(duck) => patchTrack(track.id, { duck: duck || undefined })} />
          <p className="muted small">For music: it goes down while someone speaks and comes back after. Applies to the whole track.</p>
        </Section>
      )}
    </>
  );
}

export function EvenVolumeButton({ ids }: { ids: string[] }) {
  return (
    <button className="btn small" onClick={() => void evenVolume(ids)} disabled={!isDesktop()} title="Measures the sound and sets the volume so it is as loud as online videos usually are">
      {ids.length > 1 ? "Even out volume" : "Set the right volume"}
    </button>
  );
}

/* ---------------------------------------------------------------- shapes and hidden areas */

export function ShapeThumb({ style, size = 56 }: { style: ShapeStyle; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.height = size * dpr;
    const ctx = c.getContext("2d")!;
    ctx.translate(c.width / 2, c.height / 2);
    paintShape(ctx, style, (c.width * 0.86) / Math.max(style.w, style.h));
  }, [style, size]);
  return <canvas ref={ref} style={{ width: size, height: size }} aria-hidden="true" />;
}

export function ShapeTab({ clip }: { clip: Clip }) {
  const set = useClipUpdate(clip.id);
  const s = clip.shape!;
  const put = (patch: Partial<ShapeStyle>) => set((c) => void (c.shape = { ...c.shape!, ...patch }));
  const emoji = s.type === "emoji";
  return (
    <>
      <Section title={emoji ? "Sticker" : "Shape"}>
        <div className="shape-grid small" role="group" aria-label={emoji ? "Sticker" : "Shape"}>
          {emoji
            ? STICKERS.map((g) => (
                <button key={g} className="shape-btn" aria-pressed={s.glyph === g} aria-label={g} onClick={() => put({ glyph: g })}>
                  <span className="sticker">{g}</span>
                </button>
              ))
            : SHAPES.map((x) => (
                <button key={x.type} className="shape-btn" aria-pressed={s.type === x.type} aria-label={x.name} title={x.name} onClick={() => put({ type: x.type })}>
                  <ShapeThumb style={{ ...x.style, fill: x.style.fill && "#ececef", strokeColor: "#ececef" }} size={30} />
                </button>
              ))}
        </div>
      </Section>
      {!emoji && (
        <Section title="Look">
          <Toggle label="Filled" checked={!!s.fill} onChange={(on) => put(on ? { fill: s.strokeColor } : { fill: null, stroke: s.stroke || 12 })} />
          <div className="color-row">
            {s.fill && <ColorField label="Fill" value={s.fill} onChange={(fill) => put({ fill })} />}
            <ColorField label="Outline" value={s.strokeColor} onChange={(strokeColor) => put({ strokeColor, stroke: s.stroke || 8 })} />
          </div>
          <Slider label="Outline width" value={s.stroke} min={0} max={60} step={1} unit="px" onChange={(stroke) => put({ stroke })} />
          <Slider label="Width" value={s.w} min={10} max={1920} step={2} unit="px" onChange={(w) => put({ w })} />
          <Slider label="Height" value={s.h} min={4} max={1080} step={2} unit="px" onChange={(h) => put({ h })} />
        </Section>
      )}
    </>
  );
}

export function AreaTab({ clip, keyButtons }: { clip: Clip; keyButtons: { x: React.ReactNode; y: React.ReactNode; put: (prop: "x" | "y", v: number) => void; at: { x: number; y: number } } }) {
  const set = useClipUpdate(clip.id);
  const r = clip.region!;
  const put = (patch: Partial<typeof r>) => set((c) => void (c.region = { ...c.region!, ...patch }));
  return (
    <>
      <Section title="Hide an area">
        <div className="seg" role="group" aria-label="How to hide it">
          <button className="seg-btn" aria-pressed={r.mode === "blur"} onClick={() => put({ mode: "blur" })}>
            Blur
          </button>
          <button className="seg-btn" aria-pressed={r.mode === "pixelate"} onClick={() => put({ mode: "pixelate" })}>
            Pixelate
          </button>
        </div>
        <Slider label="Strength" value={r.amount} min={0} max={1} step={0.01} display={100} unit="%" reset={0.5} onChange={(amount) => put({ amount })} />
        <Toggle label="Round" checked={!!r.round} onChange={(round) => put({ round })} />
        <p className="muted small">It hides everything on the tracks below it. For faces and private details, use a high strength.</p>
      </Section>
      <Section title="Place and size">
        <Slider label="Width" value={r.w * clip.scale} min={0.02} max={1} step={0.005} display={100} unit="%" onChange={(w) => put({ w: w / clip.scale })} />
        <Slider label="Height" value={r.h * clip.scale} min={0.02} max={1} step={0.005} display={100} unit="%" onChange={(h) => put({ h: h / clip.scale })} />
        <Slider label="Position X" value={keyButtons.at.x} min={-0.5} max={0.5} step={0.001} display={100} unit="%" reset={0} onChange={(v) => keyButtons.put("x", v)} extra={keyButtons.x} />
        <Slider label="Position Y" value={keyButtons.at.y} min={-0.5} max={0.5} step={0.001} display={100} unit="%" reset={0} onChange={(v) => keyButtons.put("y", v)} extra={keyButtons.y} />
      </Section>
    </>
  );
}
