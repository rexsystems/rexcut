import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface PopoverProps {
  anchor: HTMLElement;
  onClose: () => void;
  className?: string;
  /** At least as wide as the control that opened it. */
  matchWidth?: boolean;
  children: ReactNode;
}

const GAP = 4;
const EDGE = 8;

/** A floating panel attached to a control: below it when there is room, above it otherwise. */
export function Popover({ anchor, onClose, className = "", matchWidth, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect();
    const el = ref.current!;
    const h = el.scrollHeight + 2;
    const below = window.innerHeight - a.bottom - GAP - EDGE;
    const above = a.top - GAP - EDGE;
    const up = h > below && above > below;
    const maxHeight = Math.min(up ? above : below, 380);
    setPos({
      left: Math.max(EDGE, Math.min(a.left, window.innerWidth - el.offsetWidth - EDGE)),
      top: up ? a.top - GAP - Math.min(h, maxHeight) : a.bottom + GAP,
      maxHeight,
    });
  }, [anchor]);

  useEffect(() => {
    const inside = (e: Event) => e.target instanceof Node && (ref.current?.contains(e.target) || anchor.contains(e.target));
    const away = (e: Event) => {
      if (!inside(e)) close.current();
    };
    const gone = () => close.current();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", gone);
    window.addEventListener("blur", gone);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("blur", gone);
    };
  }, [anchor]);

  return createPortal(
    <div ref={ref} className={`popover ${className}`} style={{ left: pos?.left ?? 0, top: pos?.top ?? 0, maxHeight: pos?.maxHeight, minWidth: matchWidth ? anchor.offsetWidth : undefined, visibility: pos ? undefined : "hidden" }}>
      {children}
    </div>,
    // Everything outside an open modal dialog is inert, so the panel has to live inside it.
    anchor.closest("dialog") ?? document.body,
  );
}
