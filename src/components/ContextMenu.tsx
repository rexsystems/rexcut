import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { findClip } from "../lib/timeline";
import { CLIP_COLORS, MARKER_COLORS } from "../lib/edit";
import {
  IconChevronDown,
  IconChevronUp,
  IconClose,
  IconCopy,
  IconDetach,
  IconDuplicate,
  IconEye,
  IconEyeOff,
  IconFilm,
  IconGap,
  IconHeadphones,
  IconLink,
  IconLock,
  IconMarker,
  IconMusic,
  IconMute,
  IconPaste,
  IconPlus,
  IconPointer,
  IconRange,
  IconSplit,
  IconText,
  IconTrash,
  IconTrimEnd,
  IconTrimStart,
  IconUnlink,
  IconUnlock,
  IconVolume, IconDuck, IconReverse, IconSnow } from "./Icons";
import { reverseClip } from "../lib/effects";

interface Item {
  label: string;
  keys: string;
  icon: ReactNode;
  run: () => void;
  disabled?: boolean;
  danger?: boolean;
}

interface Row {
  row: string;
  buttons: { label: string; tip: string; swatch?: string; on: boolean; run: () => void; disabled?: boolean }[];
}

/** Right-click menus for clips, empty track space, track headers, markers and the ruler. Arrow keys move, Enter runs, Escape closes. */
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
  const kind = menu.kind ?? "clips";
  const at = menu.t ?? s.time;
  const track = menu.trackId ? s.project.tracks.find((t) => t.id === menu.trackId) : undefined;
  const marker = menu.markerId ? s.project.markers?.find((m) => m.id === menu.markerId) : undefined;
  const canDetach = single?.kind === "video" && !single.freeze && !!media?.hasAudio && single.volume > 0;
  const linked = selection.some((id) => findClip(s.project, id)?.clip.linkId);
  const rangeItems: (Item | "sep")[] = [
    { label: "Set in point here", keys: "I", icon: <IconRange />, run: () => s.markRange("start", at) },
    { label: "Set out point here", keys: "O", icon: <IconRange />, run: () => s.markRange("end", at) },
    { label: "Clear in and out", keys: "Alt+X", icon: <IconClose />, run: s.clearRange, disabled: !s.project.range },
  ];
  let items: (Item | Row | "sep")[] = [];
  let title = "Clip actions";

  if (kind === "clips") {
    const speeds = [0.25, 0.5, 1, 1.5, 2, 4];
    items = [
      { label: "Split at playhead", keys: "S", icon: <IconSplit />, run: s.splitAtPlayhead, disabled: !has },
      ...(single?.kind === "video" && !single.freeze
        ? ([
            { label: "Freeze frame at playhead", keys: "F", icon: <IconSnow />, run: s.freezeFrame },
            { label: single.reversed ? "Play forwards again" : "Reverse", keys: "", icon: <IconReverse />, run: () => void reverseClip(single.id), disabled: !!s.job },
          ] as Item[])
        : []),
      { label: "Trim start to playhead", keys: "Q", icon: <IconTrimStart />, run: () => s.trimToPlayhead("start"), disabled: !has },
      { label: "Trim end to playhead", keys: "W", icon: <IconTrimEnd />, run: () => s.trimToPlayhead("end"), disabled: !has },
      "sep",
      { label: "Copy", keys: "Ctrl+C", icon: <IconCopy />, run: s.copySelected, disabled: !has },
      { label: "Paste at playhead", keys: "Ctrl+V", icon: <IconPaste />, run: s.paste, disabled: clipboard === 0 },
      { label: "Duplicate", keys: "Ctrl+D", icon: <IconDuplicate />, run: s.duplicateSelected, disabled: !has },
      ...(single?.kind === "video" ? [{ label: "Detach audio", keys: "", icon: <IconDetach />, run: () => s.detachAudio(single.id), disabled: !canDetach } as Item] : []),
      linked
        ? { label: "Unlink", keys: "Ctrl+L", icon: <IconUnlink />, run: s.unlinkSelected }
        : { label: "Link together", keys: "Ctrl+L", icon: <IconLink />, run: s.linkSelected, disabled: selection.length < 2 },
      "sep",
      {
        row: "Speed",
        buttons: speeds.map((v) => ({
          label: `${v}×`,
          tip: v === 1 ? "Normal speed" : v < 1 ? `Slow motion, ${v}×` : `Fast, ${v}×`,
          on: !!single && Math.abs(single.speed - v) < 1e-3,
          run: () => s.setSpeed(selection, v),
          disabled: !selection.some((id) => ["video", "audio"].includes(findClip(s.project, id)?.clip.kind ?? "")),
        })),
      },
      {
        row: "Colour",
        buttons: [
          { label: "", swatch: "none", tip: "No colour", on: !!single && !single.color, run: () => s.setClipColor(selection, undefined) },
          ...CLIP_COLORS.map((c) => ({ label: "", swatch: c, tip: "Colour label", on: single?.color === c, run: () => s.setClipColor(selection, c) })),
        ],
      },
      "sep",
      { label: "Mark in and out around this", keys: "X", icon: <IconRange />, run: s.markSelection, disabled: !has },
      { label: "Select everything after", keys: "", icon: <IconPointer />, run: () => s.selectAfter(at) },
      "sep",
      { label: "Ripple delete", keys: "Shift+Del", icon: <IconGap />, run: s.rippleDeleteSelected, disabled: !has, danger: true },
      { label: has && selection.length > 1 ? `Delete ${selection.length} clips` : "Delete", keys: "Del", icon: <IconTrash />, run: s.deleteSelected, disabled: !has, danger: true },
    ];
  } else if (kind === "lane" && track) {
    title = "Track space actions";
    items = [
      { label: "Paste here", keys: "", icon: <IconPaste />, run: () => (s.setTime(at), s.paste()), disabled: clipboard === 0 },
      { label: "Close this gap", keys: "Dbl-click", icon: <IconGap />, run: () => s.closeGapAt(track.id, at) || s.toast("info", "There's no gap here to close."), disabled: !!track.locked },
      { label: "Close all gaps on this track", keys: "", icon: <IconGap />, run: () => s.closeAllGaps(track.id), disabled: !!track.locked },
      "sep",
      { label: "Select everything after, this track", keys: "", icon: <IconPointer />, run: () => s.selectAfter(at, track.id) },
      { label: "Select everything after, all tracks", keys: "", icon: <IconPointer />, run: () => s.selectAfter(at) },
      "sep",
      { label: "Add marker here", keys: "M", icon: <IconMarker />, run: () => s.addMarker(at) },
      ...rangeItems,
    ];
  } else if (kind === "track" && track) {
    title = "Track actions";
    const idx = s.project.tracks.indexOf(track);
    items = [
      { label: "Rename", keys: "Dbl-click", icon: <IconText />, run: () => s.set({ renaming: { kind: "track", id: track.id } }) },
      { label: track.locked ? "Unlock" : "Lock", keys: "", icon: track.locked ? <IconUnlock /> : <IconLock />, run: () => s.patchTrack(track.id, { locked: !track.locked }) },
      ...(track.kind !== "text" ? [{ label: track.muted ? "Unmute" : "Mute", keys: "", icon: track.muted ? <IconVolume /> : <IconMute />, run: () => s.patchTrack(track.id, { muted: !track.muted }) } as Item] : []),
      ...(track.kind === "audio" ? [{ label: track.solo ? "Stop solo" : "Solo", keys: "", icon: <IconHeadphones />, run: () => s.patchTrack(track.id, { solo: !track.solo }) } as Item, { label: track.duck ? "Stop lowering under other sound" : "Lower under other sound", keys: "", icon: <IconDuck />, run: () => s.patchTrack(track.id, { duck: track.duck ? undefined : true }) } as Item] : []),
      ...(track.kind !== "audio" ? [{ label: track.hidden ? "Show" : "Hide", keys: "", icon: track.hidden ? <IconEye /> : <IconEyeOff />, run: () => s.patchTrack(track.id, { hidden: !track.hidden }) } as Item] : []),
      "sep",
      { label: "Move up", keys: "", icon: <IconChevronUp />, run: () => s.moveTrack(track.id, idx - 1), disabled: idx === 0 },
      { label: "Move down", keys: "", icon: <IconChevronDown />, run: () => s.moveTrack(track.id, idx + 2), disabled: idx === s.project.tracks.length - 1 },
      { label: `Add ${track.kind === "visual" ? "video" : track.kind} track above`, keys: "", icon: <IconPlus />, run: () => s.addTrack(track.kind, idx) },
      { label: "Close all gaps", keys: "", icon: <IconGap />, run: () => s.closeAllGaps(track.id), disabled: !!track.locked },
      "sep",
      { label: track.clips.length ? `Delete track and its ${track.clips.length} clip${track.clips.length === 1 ? "" : "s"}` : "Delete track", keys: "", icon: <IconTrash />, run: () => s.deleteTrack(track.id), disabled: !!track.main, danger: true },
    ];
  } else if (kind === "marker" && marker) {
    title = "Marker actions";
    items = [
      { label: "Go to marker", keys: "", icon: <IconMarker />, run: () => s.setTime(marker.t) },
      { label: "Rename", keys: "Dbl-click", icon: <IconText />, run: () => s.set({ renaming: { kind: "marker", id: marker.id } }) },
      { row: "Colour", buttons: MARKER_COLORS.map((c) => ({ label: "", swatch: c, tip: "Marker colour", on: marker.color === c, run: () => s.patchMarker(marker.id, { color: c }) })) },
      "sep",
      { label: "Delete marker", keys: "", icon: <IconTrash />, run: () => s.removeMarker(marker.id), danger: true },
      { label: `Delete all ${s.project.markers?.length ?? 0} markers`, keys: "", icon: <IconTrash />, run: s.clearMarkers, danger: true },
    ];
  } else if (kind === "ruler") {
    title = "Ruler actions";
    items = [{ label: "Add marker here", keys: "M", icon: <IconMarker />, run: () => s.addMarker(at) }, "sep", ...rangeItems];
  } else if (kind === "addTrack") {
    title = "Add a track";
    items = [
      { label: "Video track", keys: "", icon: <IconFilm />, run: () => s.addTrack("visual") },
      { label: "Text track", keys: "", icon: <IconText />, run: () => s.addTrack("text") },
      { label: "Audio track", keys: "", icon: <IconMusic />, run: () => s.addTrack("audio") },
    ];
  }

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
    <div ref={ref} className="ctx-menu" role="menu" aria-label={title} style={{ left: pos.x, top: pos.y }} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === "sep" ? (
          <div key={`sep${i}`} className="ctx-sep" role="separator" />
        ) : "row" in it ? (
          <div key={it.row} className="ctx-row" role="group" aria-label={it.row}>
            <span className="ctx-row-label">{it.row}</span>
            <span className="ctx-row-buttons">
              {it.buttons.map((b, j) => (
                <button
                  key={j}
                  role="menuitemradio"
                  aria-checked={b.on}
                  aria-label={b.swatch ? `${b.tip}${b.swatch === "none" ? "" : ` ${j}`}` : b.label}
                  data-tip={b.tip}
                  className={b.swatch ? `ctx-swatch${b.swatch === "none" ? " none" : ""}` : "ctx-chip"}
                  style={b.swatch && b.swatch !== "none" ? { background: b.swatch } : undefined}
                  disabled={b.disabled}
                  onClick={() => {
                    close();
                    b.run();
                  }}
                >
                  {b.label}
                </button>
              ))}
            </span>
          </div>
        ) : (
          <button
            key={`${it.label}${i}`}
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
