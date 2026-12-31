import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { IconCheck, IconChevronDown } from "./Icons";
import { Popover } from "./Popover";

export interface Option<T extends string | number> {
  value: T;
  label: string;
  /** Quiet second half of the row: what the choice is good for. */
  note?: string;
  icon?: ReactNode;
  style?: CSSProperties;
}

interface SelectProps<T extends string | number> {
  id: string;
  value: T;
  options: Option<T>[];
  onChange: (v: T) => void;
  /** Shown when the value is not one of the options. */
  fallback?: string;
  /** Adds a filter field, for lists too long to scan. */
  searchLabel?: string;
}

/** Drop-down list. Arrows move, Enter picks, Escape closes, and typing jumps to a match. */
export function Select<T extends string | number>({ id, value, options, onChange, fallback, searchLabel }: SelectProps<T>) {
  const listId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const current = options.find((o) => o.value === value);
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;

  const show = () => {
    setQuery("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const hide = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  const pick = (o: Option<T> | undefined) => {
    if (!o) return;
    if (o.value !== value) onChange(o.value);
    hide();
  };

  useLayoutEffect(() => {
    if (open) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active, query]);

  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const { key } = e;
    // The editor has one-key shortcuts on the window; a key used here must not reach them.
    const used = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (!open) {
      if (key === "ArrowDown" || key === "ArrowUp") {
        used();
        show();
      }
      return;
    }
    const last = shown.length - 1;
    if (key === "ArrowDown") used(), setActive((i) => Math.min(last, i + 1));
    else if (key === "ArrowUp") used(), setActive((i) => Math.max(0, i - 1));
    else if (key === "PageDown") used(), setActive((i) => Math.min(last, i + 8));
    else if (key === "PageUp") used(), setActive((i) => Math.max(0, i - 8));
    else if (key === "Enter" || (key === " " && !searchLabel)) used(), pick(shown[active]);
    else if (key === "Escape") used(), hide();
    else if (key === "Tab") hide();
    else if (searchLabel) e.stopPropagation();
    else if (key === "Home") used(), setActive(0);
    else if (key === "End") used(), setActive(last);
    else if (key.length === 1) {
      used();
      const t = typed.current;
      t.text = e.timeStamp - t.at < 700 ? t.text + key.toLowerCase() : key.toLowerCase();
      t.at = e.timeStamp;
      const i = shown.findIndex((o) => o.label.toLowerCase().startsWith(t.text));
      if (i >= 0) setActive(i);
    }
  };

  const activeId = open && shown[active] ? `${listId}-${active}` : undefined;
  return (
    <>
      <button
        ref={button}
        id={id}
        type="button"
        className="select"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={searchLabel ? undefined : activeId}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onKey}
      >
        {current?.icon}
        <span className="select-value" style={current?.style}>
          {current?.label ?? fallback ?? ""}
        </span>
        <IconChevronDown />
      </button>
      {open && button.current && (
        <Popover anchor={button.current} onClose={() => setOpen(false)} className="select-pop" matchWidth>
          {searchLabel && (
            <SearchField
              label={searchLabel}
              listId={listId}
              activeId={activeId}
              value={query}
              onKeyDown={onKey}
              onChange={(v) => {
                setQuery(v);
                setActive(0);
              }}
            />
          )}
          <ul ref={list} id={listId} className="select-list" role="listbox" aria-labelledby={id}>
            {shown.map((o, i) => (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={o.value === value}
                className={`select-option${i === active ? " active" : ""}`}
                onPointerMove={() => i !== active && setActive(i)}
                onClick={() => pick(o)}
              >
                {o.icon}
                <span className="select-label" style={o.style}>
                  {o.label}
                </span>
                {o.note && <span className="select-note">{o.note}</span>}
                <span className="select-check">{o.value === value && <IconCheck />}</span>
              </li>
            ))}
          </ul>
          {shown.length === 0 && <p className="select-none">Nothing matches “{query}”.</p>}
        </Popover>
      )}
    </>
  );
}

interface SearchFieldProps {
  label: string;
  listId: string;
  activeId?: string;
  value: string;
  onChange: (v: string) => void;
  onKeyDown: (e: KeyboardEvent) => void;
}

function SearchField({ label, listId, activeId, value, onChange, onKeyDown }: SearchFieldProps) {
  const ref = useRef<HTMLInputElement>(null);
  // The panel is hidden until it is placed, and a hidden field cannot take focus.
  useEffect(() => {
    const f = requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(f);
  }, []);
  return <input ref={ref} className="select-search" aria-label={label} placeholder={label} aria-controls={listId} aria-activedescendant={activeId} spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} />;
}

/** The frame of a video format, drawn to its real proportions. */
export function RatioIcon({ w, h, size = 14 }: { w: number; h: number; size?: number }) {
  const k = size / Math.max(w, h);
  return (
    <span className="ratio-icon" style={{ width: size, height: size }} aria-hidden="true">
      <span style={{ width: Math.round(w * k), height: Math.round(h * k) }} />
    </span>
  );
}

export const FPS_OPTIONS: Option<number>[] = [
  { value: 23.976, label: "23.976 fps", note: "Film on US TV" },
  { value: 24, label: "24 fps", note: "Cinema" },
  { value: 25, label: "25 fps", note: "European TV" },
  { value: 29.97, label: "29.97 fps", note: "US TV" },
  { value: 30, label: "30 fps", note: "Web, phones" },
  { value: 50, label: "50 fps", note: "European TV, smooth" },
  { value: 60, label: "60 fps", note: "Games, sport" },
];
