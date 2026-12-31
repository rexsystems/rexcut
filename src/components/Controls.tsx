import { useId, useState, type CSSProperties, type ReactNode } from "react";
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

  const at = (v: number) => Math.min(1, Math.max(0, (v - min) / (max - min)));
  // Values that go both ways fill from their zero, so the bar shows how far they were moved and in which direction.
  const zero = min < 0 && max > 0 ? at(0) : 0;
  const fill = { "--from": Math.min(zero, at(value)), "--to": Math.max(zero, at(value)) } as CSSProperties;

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
        onBlur={end}
        onDoubleClick={() => reset !== undefined && onChange(reset)}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        style={fill}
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
