import { useEffect, useRef, useState } from "react";

interface Tip {
  text: string;
  x: number;
  y: number;
  below: boolean;
}

const DELAY = 450;

/**
 * One tooltip for the whole app. Any element with `data-tip` (or a plain `title`, which is
 * turned into one so the browser's slow grey box never shows) gets a styled tip after a short
 * hover. The first line is the name, the rest explain it.
 */
export function Tooltips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const timer = useRef(0);
  const current = useRef<HTMLElement | null>(null);
  const warm = useRef(0);

  useEffect(() => {
    const hide = () => {
      clearTimeout(timer.current);
      if (current.current) warm.current = performance.now();
      current.current = null;
      setTip(null);
    };
    const show = (el: HTMLElement) => {
      const text = el.dataset.tip;
      if (!text || !el.isConnected || document.body.classList.contains("drag-active")) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 90;
      setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below });
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const t = e.target as Element | null;
      const el = t?.closest?.<HTMLElement>("[data-tip], [title]") ?? null;
      if (el === current.current) return;
      hide();
      if (!el) return;
      if (el.hasAttribute("title")) {
        const title = el.getAttribute("title");
        el.removeAttribute("title");
        // React puts a changed title back; the newest one always wins.
        if (title) el.dataset.tip = title;
      }
      if (!el.dataset.tip) return;
      current.current = el;
      // Moving from one tip straight to the next shows it at once, like a menu bar.
      const quick = performance.now() - warm.current < 600;
      timer.current = window.setTimeout(() => show(el), quick ? 40 : DELAY);
    };
    window.addEventListener("pointerover", over);
    window.addEventListener("pointerdown", hide, true);
    window.addEventListener("wheel", hide, { passive: true });
    window.addEventListener("keydown", hide);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("pointerover", over);
      window.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("wheel", hide);
      window.removeEventListener("keydown", hide);
      window.removeEventListener("blur", hide);
      clearTimeout(timer.current);
    };
  }, []);

  const ref = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || !tip) return;
    const r = el.getBoundingClientRect();
    const pad = 8;
    setShift(r.left < pad ? pad - r.left : r.right > window.innerWidth - pad ? window.innerWidth - pad - r.right : 0);
  }, [tip]);

  if (!tip) return null;
  const [head, ...rest] = tip.text.split("\n");
  return (
    <div ref={ref} className={`app-tip${tip.below ? " below" : ""}`} style={{ left: tip.x + shift, top: tip.y }} role="tooltip">
      <strong>{head}</strong>
      {rest.length > 0 && <span>{rest.join("\n")}</span>}
    </div>
  );
}
