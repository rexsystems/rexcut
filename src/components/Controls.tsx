import { useId, useState, type ReactNode } from "react";
import { useStore } from "../store";

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** Value shown and typed by the user = value * display (e.g. 100 for percentages). */
  display?: number;
  unit?: string;
  reset?: number;
  onChange: (v: number) => void;
  /** Extra control at the end of the label row, such as a keyframe button. */
  extra?: ReactNode;
  /** Largest value that may be typed in the field, when it can go past the end of the slider. */
  inputMax?: number;
}

/** Range slider plus a numeric field. A full drag counts as one undo step. */
export function Slider({ label, value, min, max, step, display = 1, unit = "", reset, onChange, extra, inputMax }: SliderProps) {
  const id = useId();
  const { begin, end } = useStore.getState();
  const shown = +(value * display).toFixed(step * display < 1 ? 2 : 0);
  const [text, setText] = useState<string | null>(null);

  const commitText = () => {
    if (text === null) return;
    const typed = text.trim().replace(",", ".");
    // Seconds can also be typed as m:ss or h:mm:ss.
    const v =
      unit === "s" && typed.includes(":")
        ? typed.split(":").reduce((acc, part) => acc * 60 + (parseFloat(part) || 0), 0)
        : parseFloat(typed);
    if (Number.isFinite(v)) onChange(Math.min(inputMax ?? max, Math.max(min, v / display)));
    setText(null);
  };

  return (
    <div className="field slider">
      <div className="field-head">
        <label htmlFor={id}>{label}</label>
        <span className="field-value">
          <input
            aria-label={`${label} value`}
            className="num"
            inputMode="decimal"
            value={text ?? String(shown)}
            onChange={(e) => setText(e.target.value)}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") setText(null);
            }}
          />
          {unit && <span className="unit">{unit}</span>}
          {reset !== undefined && Math.abs(value - reset) > 1e-6 && (
            <button className="link-btn" onClick={() => onChange(reset)} aria-label={`Reset ${label}`}>
              Reset
            </button>
          )}
          {extra}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={begin}
        onPointerUp={end}
        onKeyDown={begin}
        onKeyUp={end}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={{ ["--fill" as string]: `${Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100))}%` }}
      />
    </div>
  );
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true" />
      {label}
    </label>
  );
}

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const { begin, end } = useStore.getState();
  return (
    <div className="field color-field">
      <label htmlFor={id}>{label}</label>
      <input id={id} type="color" value={toHex(value)} onFocus={begin} onBlur={end} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function toHex(c: string): string {
  if (/^#[0-9a-f]{6}$/i.test(c)) return c;
  const m = c.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (m) return "#" + [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, "0")).join("");
  return "#000000";
}
