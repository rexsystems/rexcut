import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { findClip } from "../lib/timeline";
import { IconCopy, IconDetach, IconDuplicate, IconPaste, IconSplit, IconTrash, IconTrimEnd, IconTrimStart } from "./Icons";

interface Item {
  label: string;
  keys: string;
  icon: ReactNode;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
}

/** Right-click menu for the selected clips. Arrow keys move, Enter runs, Escape closes. */
export function ContextMenu() {
  const menu = useStore((s) => s.menu);
  const selection = useStore((s) => s.selection);
  const clipboard = useStore((s) => s.clipboard.length);
  const single = useStore((s) => (s.selection.length === 1 ? findClip(s.project, s.selection[0])?.clip : undefined));
  const media = useStore((s) => (single?.mediaId ? s.media[single.mediaId] : undefined));
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const opener = useRef<HTMLElement | null>(null);

  const close = () => {
    useStore.getState().set({ menu: null });
    if (opener.current?.isConnected) opener.current.focus();
  };

  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(menu.x, window.innerWidth - r.width - 8), y: Math.min(menu.y, window.innerHeight - r.height - 8) });
    ref.current.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const blur = () => close();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", blur);
    window.addEventListener("resize", blur);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", blur);
    };
  }, [menu]);

  if (!menu) return null;
  const s = useStore.getState();
  const has = selection.length > 0;
  const canDetach = single?.kind === "video" && !!media?.hasAudio && single.volume > 0;
  const items: (Item | "sep")[] = [
    { label: "Split at playhead", keys: "S", icon: <IconSplit />, run: s.splitAtPlayhead, disabled: !has },
    { label: "Trim start to playhead", keys: "Q", icon: <IconTrimStart />, run: () => s.trimToPlayhead("start"), disabled: !has },
    { label: "Trim end to playhead", keys: "W", icon: <IconTrimEnd />, run: () => s.trimToPlayhead("end"), disabled: !has },
    "sep",
    { label: "Copy", keys: "Ctrl+C", icon: <IconCopy />, run: s.copySelected, disabled: !has },
    { label: "Paste at playhead", keys: "Ctrl+V", icon: <IconPaste />, run: s.paste, disabled: clipboard === 0 },
    { label: "Duplicate", keys: "Ctrl+D", icon: <IconDuplicate />, run: s.duplicateSelected, disabled: !has },
    ...(single?.kind === "video" ? [{ label: "Detach audio", keys: "", icon: <IconDetach />, run: () => s.detachAudio(single.id), disabled: !canDetach } as Item] : []),
    "sep",
    { label: has && selection.length > 1 ? `Delete ${selection.length} clips` : "Delete", keys: "Del", icon: <IconTrash />, run: s.deleteSelected, disabled: !has, danger: true },
  ];

  const onKeyDown = (e: React.KeyboardEvent) => {
    const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      buttons[(i + 1) % buttons.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
    }
    e.stopPropagation();
  };

  return (
    <div ref={ref} className="ctx-menu" role="menu" aria-label="Clip actions" style={{ left: pos.x, top: pos.y }} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === "sep" ? (
          <div key={`sep${i}`} className="ctx-sep" role="separator" />
        ) : (
          <button
            key={it.label}
            role="menuitem"
            className={`ctx-item${it.danger ? " danger" : ""}`}
            disabled={it.disabled}
            onClick={() => {
              close();
              it.run();
            }}
          >
            {it.icon}
            <span className="ctx-label">{it.label}</span>
            {it.keys && <kbd>{it.keys}</kbd>}
          </button>
        ),
      )}
    </div>
  );
}
