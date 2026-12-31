import { useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { hexToHsv, hsvToHex, parseHex, projectColors, toHex, type Hsv } from "../lib/color";
import { useStore } from "../store";
import { Popover } from "./Popover";

const BASICS = ["#ffffff", "#000000", "#ff6b3d", "#ffd23f", "#3ddc97", "#3fb6ff", "#8c7cf0", "#ff6370"];

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const hex = toHex(value);
  const hide = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  return (
    <div className="field color-field">
      <label htmlFor={id}>{label}</label>
      <button ref={button} id={id} type="button" className="color-btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="color-chip" style={{ background: hex }} aria-hidden="true" />
        <span className="color-hex">{hex.slice(1).toUpperCase()}</span>
      </button>
      {open && button.current && (
        <Popover anchor={button.current} onClose={() => setOpen(false)} className="color-pop">
          <Picker label={label} hex={hex} onChange={onChange} onDone={hide} />
        </Popover>
      )}
    </div>
  );
}

function Picker({ label, hex, onChange, onDone }: { label: string; hex: string; onChange: (v: string) => void; onDone: () => void }) {
  const { begin, end } = useStore.getState();
  // Read once: the row would otherwise fill up with every shade passed on the way.
  const [used] = useState(() => projectColors(useStore.getState().project));
  const [hsv, setHsv] = useState(() => hexToHsv(hex));
  const [text, setText] = useState<string | null>(null);
  // Greys have no hue, so the one last chosen is kept here until a different color comes in.
  const now = hsvToHex(hsv) === hex ? hsv : hexToHsv(hex);

  const put = (next: Hsv) => {
    setHsv(next);
    setText(null);
    onChange(hsvToHex(next));
  };
  const pick = (c: string) => put(hexToHsv(c));

  const fromPointer = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    put({ h: now.h, s: clamp01((e.clientX - r.left) / r.width), v: 1 - clamp01((e.clientY - r.top) / r.height) });
  };
  const padKey = (e: KeyboardEvent) => {
    const d = e.shiftKey ? 0.1 : 0.01;
    const step = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] }[e.key];
    if (!step) return;
    e.preventDefault();
    begin();
    put({ h: now.h, s: clamp01(now.s + step[0]), v: clamp01(now.v + step[1]) });
  };
  const commit = () => {
    const c = text === null ? null : parseHex(text);
    if (c) pick(c);
    setText(null);
  };

  const swatches = (title: string, list: string[]) => (
    <div className="color-swatches" role="group" aria-label={title}>
      <span className="color-swatches-title">{title}</span>
      {list.map((c) => (
        <button key={c} type="button" className="color-swatch" style={{ background: c }} aria-label={c.toUpperCase()} aria-pressed={c === hex} onClick={() => pick(c)} />
      ))}
    </div>
  );

  return (
    <div
      className="picker"
      role="dialog"
      aria-label={`${label} color`}
      onKeyDown={(e) => {
        // One-key editor shortcuts must not fire while a color is being chosen. Undo still works.
        if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onDone();
        }
      }}
    >
      <div
        className="picker-pad"
        style={{ backgroundColor: `hsl(${now.h} 100% 50%)` }}
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(now.s * 100)}
        aria-valuetext={`Saturation ${Math.round(now.s * 100)}%, brightness ${Math.round(now.v * 100)}%`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          begin();
          fromPointer(e);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && fromPointer(e)}
        onLostPointerCapture={end}
        onKeyDown={padKey}
        onKeyUp={end}
        onBlur={end}
      >
        <span className="picker-dot" style={{ left: `${now.s * 100}%`, top: `${(1 - now.v) * 100}%`, background: hex }} />
      </div>
      <input
        className="picker-hue"
        type="range"
        min={0}
        max={360}
        step={1}
        aria-label="Hue"
        value={now.h}
        onPointerDown={begin}
        onPointerUp={end}
        onKeyDown={(e) => e.key.startsWith("Arrow") && begin()}
        onKeyUp={end}
        onBlur={end}
        onChange={(e) => put({ ...now, h: +e.target.value })}
      />
      <label className="picker-hex">
        Hex
        <input
          value={text ?? hex.slice(1).toUpperCase()}
          spellCheck={false}
          maxLength={7}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && commit()}
        />
      </label>
      {swatches("In this project", used)}
      {swatches("Basics", BASICS)}
    </div>
  );
}
