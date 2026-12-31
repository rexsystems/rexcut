import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TOOLS, useStore } from "./store";
import { api, isDesktop, onMediaUpdate } from "./api";
import { importPaths, openProjectFile, pickAndImport, quickStart, saveNow, startAutosave } from "./lib/actions";
import { TopBar } from "./components/TopBar";
import { MediaPanel } from "./components/MediaPanel";
import { Preview } from "./components/Preview";
import { Inspector } from "./components/Inspector";
import { Timeline, laneAt, timeAtX } from "./components/Timeline";
import { Tooltips } from "./components/Tooltip";
import { ExportDialog } from "./components/ExportDialog";
import { IconClose } from "./components/Icons";
import { Home, HomeBar } from "./components/Home";
import { useWindowFrame } from "./components/TitleBar";
import { ActivityBar } from "./components/ActivityBar";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { VersionsDialog } from "./components/VersionsDialog";
import { checkForUpdate, startEffects, stopRecording } from "./lib/effects";
import { ContextMenu } from "./components/ContextMenu";
import { EditorTour, ShortcutsDialog, Welcome, maybeStartTour } from "./components/Onboarding";
import { clipEnd } from "./lib/timeline";

export function App() {
  const view = useStore((s) => s.view);
  const [dropping, setDropping] = useState(false);
  useDesktopIntegration(setDropping);
  useWindowFrame();
  useEffect(() => startAutosave(), []);
  useEffect(() => startEffects(), []);
  useEffect(() => void checkForUpdate(), []);

  return (
    <>
      {view === "home" ? <HomeShell /> : <Editor />}
      <Toasts />
      <Tooltips />
      <EditorTour />
      <ShortcutsDialog />
      <ConfirmDialog />
      <VersionsDialog />
      <ActivityBar />
      {dropping && view === "editor" && (
        <div className="drop-overlay" aria-hidden="true">
          <p>Drop to import</p>
        </div>
      )}
      {dropping && view === "home" && (
        <div className="home-drop" aria-hidden="true">
          <p>
            Drop to start a new project
            <small>The shape follows your first video, and every file lands on the timeline in order.</small>
          </p>
        </div>
      )}
    </>
  );
}

function HomeShell() {
  const importing = useStore((s) => s.importing);
  return (
    <div className="home-shell">
      <HomeBar />
      <FfmpegBanner />
      <div className="home-scroll">
        <Home />
      </div>
      <Welcome />
      {importing > 0 && (
        <div className="home-drop" role="status">
          <p>
            <span className="spinner" aria-hidden="true" /> Reading {importing} file{importing > 1 ? "s" : ""}…
            <small>Your project opens in a moment.</small>
          </p>
        </div>
      )}
    </div>
  );
}

function Editor() {
  const [timelineH, setTimelineH] = useState(() => Math.round(window.innerHeight * 0.36));
  useShortcuts();
  useEffect(() => maybeStartTour(), []);
  return (
    <div className="app" style={{ ["--timeline-h" as string]: `${timelineH}px` }}>
      <TopBar />
      <FfmpegBanner />
      <main className="workspace">
        <MediaPanel />
        <Preview />
        <Inspector />
      </main>
      <Splitter onResize={setTimelineH} />
      <Timeline />
      <ExportDialog />
      <ContextMenu />
    </div>
  );
}

function Splitter({ onResize }: { onResize: (h: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const resize = (h: number) => onResize(Math.max(160, Math.min(window.innerHeight - 320, h)));
  return (
    <div
      ref={ref}
      className="splitter"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize timeline"
      tabIndex={0}
      onKeyDown={(e) => {
        const cur = ref.current!.nextElementSibling!.getBoundingClientRect().height;
        if (e.key === "ArrowUp") resize(cur + 24);
        if (e.key === "ArrowDown") resize(cur - 24);
      }}
      onPointerDown={(e) => {
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => resize(window.innerHeight - ev.clientY);
        const up = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", up);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", up);
      }}
    />
  );
}

function FfmpegBanner() {
  const ff = useStore((s) => s.ffmpeg);
  if (!isDesktop()) {
    return (
      <div className="banner error" role="alert">
        Browser preview: try projects, text and the timeline here. Run <code>pnpm tauri dev</code> for the desktop app, which imports media and exports.
      </div>
    );
  }
  if (!ff || ff.found) return null;
  return (
    <div className="banner error" role="alert">
      FFmpeg was not found, so RexCut cannot read or export media. RexCut's installers include it. If you built RexCut yourself, run <code>pnpm ffmpeg:fetch</code> or install FFmpeg 6 or newer (<code>winget install ffmpeg</code>, <code>brew install ffmpeg</code>, or your Linux package manager), or set <code>REXCUT_FFMPEG_DIR</code>, then restart.
    </div>
  );
}

function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span>{t.text}</span>
          <button className="icon-btn small" onClick={() => dismiss(t.id)} aria-label="Dismiss">
            <IconClose />
          </button>
        </div>
      ))}
    </div>
  );
}

const isField = (t: EventTarget | null) => t instanceof HTMLElement && !!t.closest("input:not([type=range]):not([type=checkbox]):not([type=color]), textarea, [contenteditable]");

/** Behave like a desktop app: no browser right-click menu, no select-all highlighting the whole window. */
function useAppFeel() {
  useEffect(() => {
    const ctx = (e: MouseEvent) => {
      if (!isField(e.target)) e.preventDefault();
    };
    const selectAll = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && !isField(e.target)) e.preventDefault();
    };
    const dragStart = (e: DragEvent) => {
      // Only our own media cards are draggable; stop images and links from being dragged out.
      if (!(e.target instanceof HTMLElement && e.target.closest("[draggable=true]"))) e.preventDefault();
    };
    window.addEventListener("contextmenu", ctx);
    window.addEventListener("keydown", selectAll);
    window.addEventListener("dragstart", dragStart);
    return () => {
      window.removeEventListener("contextmenu", ctx);
      window.removeEventListener("keydown", selectAll);
      window.removeEventListener("dragstart", dragStart);
    };
  }, []);
}

function useDesktopIntegration(setDropping: (v: boolean) => void) {
  useAppFeel();
  useEffect(() => {
    if (!isDesktop()) return;
    const s = useStore.getState();
    api.ffmpegStatus().then((ff) => s.set({ ffmpeg: ff }), (e) => s.set({ ffmpeg: { found: false, version: "", path: "", error: String(e) } }));
    const unsubs = [
      onMediaUpdate((p) => useStore.getState().patchMedia(p)),
      getCurrentWebview().onDragDropEvent((e) => {
        const st = useStore.getState();
        const k = window.devicePixelRatio || 1;
        const pos = "position" in e.payload ? { x: e.payload.position.x / k, y: e.payload.position.y / k } : null;
        // Over the timeline, a line shows where the files will land.
        const overTimeline = !!pos && st.view === "editor" && !!document.elementFromPoint(pos.x, pos.y)?.closest(".timeline");
        if (e.payload.type === "enter" || e.payload.type === "over") {
          setDropping(!overTimeline);
          if (overTimeline && pos) {
            const lane = laneAt(pos.x, pos.y);
            const count = e.payload.type === "enter" ? e.payload.paths.length : (st.osDrop?.count ?? 1);
            st.set({ osDrop: { trackId: lane?.dataset.trackId ?? null, t: timeAtX(pos.x), count } });
          } else if (st.osDrop) st.set({ osDrop: null });
        } else if (e.payload.type === "leave") {
          setDropping(false);
          st.set({ osDrop: null });
        } else if (e.payload.type === "drop") {
          setDropping(false);
          st.set({ osDrop: null });
          const paths = e.payload.paths;
          if (st.view === "home") {
            void quickStart(paths);
            return;
          }
          // Files dropped onto the timeline land where they were dropped, in order.
          if (overTimeline && pos) {
            const lane = laneAt(pos.x, pos.y);
            void importPaths(paths, { at: { trackId: lane?.dataset.locked ? null : (lane?.dataset.trackId ?? null), start: timeAtX(pos.x) } });
          } else void importPaths(paths);
        }
      }),
      getCurrentWindow().onCloseRequested(async () => {
        // Autosave normally has already written everything; flush the last edit before closing.
        if (useStore.getState().recording) await stopRecording();
        if (useStore.getState().dirty) await saveNow();
      }),
    ];
    return () => unsubs.forEach((u) => void u.then((f) => f()));
  }, [setDropping]);

  const name = useStore((s) => s.project.name);
  const view = useStore((s) => s.view);
  useEffect(() => {
    const title = view === "home" ? "RexCut" : `${name} - RexCut`;
    document.title = title;
    if (isDesktop()) void getCurrentWindow().setTitle(title);
  }, [name, view]);
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = target.closest("input, textarea, select, [contenteditable]") && !(target as HTMLInputElement).type?.match(/range|checkbox/);
      const s = useStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === "s") {
        e.preventDefault();
        void saveNow().then((ok) => ok && s.toast("info", "Saved"));
        return;
      }
      if (mod && key === "o") {
        e.preventDefault();
        void openProjectFile();
        return;
      }
      if (mod && key === "i") {
        e.preventDefault();
        void pickAndImport();
        return;
      }
      if (mod && key === "e") {
        e.preventDefault();
        if (!s.exportOpen && s.tour === null) s.set({ exportOpen: true, helpOpen: false });
        return;
      }
      if (typing || s.exportOpen || s.menu || s.helpOpen || s.tour !== null) return;

      if (e.key === "?" || (key === "/" && e.shiftKey)) {
        e.preventDefault();
        s.set({ helpOpen: true });
        return;
      }

      const code = e.code;
      const frame = 1 / s.project.fps;
      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if (mod && key === "y") {
        e.preventDefault();
        s.redo();
      } else if (mod && key === "c") {
        e.preventDefault();
        s.copySelected();
      } else if (mod && key === "x") {
        e.preventDefault();
        s.copySelected();
        s.deleteSelected();
      } else if (mod && key === "v") {
        e.preventDefault();
        s.paste();
      } else if (mod && key === "d") {
        e.preventDefault();
        s.duplicateSelected();
      } else if (mod && key === "b") {
        e.preventDefault();
        s.splitAtPlayhead();
      } else if (mod && key === "l") {
        e.preventDefault();
        const linked = s.selection.some((id) => s.project.tracks.some((t) => t.clips.some((c) => c.id === id && c.linkId)));
        if (linked) s.unlinkSelected();
        else s.linkSelected();
      } else if (mod && key === "a") {
        e.preventDefault();
        s.select(s.project.tracks.filter((t) => !t.locked).flatMap((t) => t.clips.map((c) => c.id)));
      } else if (mod) {
        return;
      } else if (e.altKey) {
        // Alt combos: read the physical key, because Alt changes e.key on macOS.
        if (code === "KeyX") {
          e.preventDefault();
          s.clearRange();
        } else if (code === "KeyM") {
          e.preventDefault();
          s.jumpMarker(-1);
        } else if (code === "ArrowLeft" || code === "ArrowRight") {
          e.preventDefault();
          s.nudgeSelected((code === "ArrowLeft" ? -1 : 1) * frame * (e.shiftKey ? 10 : 1));
        }
      } else if (key === " " && !target.closest("[role=menu], [role=tablist], .seg, .chips")) {
        // Space is play/pause everywhere, as in every editor: a focused toolbar button must not swallow it.
        e.preventDefault();
        if (s.playing) s.setPlaying(false);
        else s.setPlaying(true);
      } else if (key === "j" || key === "k" || key === "l") {
        e.preventDefault();
        s.shuttle(key === "j" ? -1 : key === "l" ? 1 : 0);
      } else if (key === "arrowup" || key === "arrowdown") {
        if (target.closest(".splitter")) return;
        e.preventDefault();
        s.setPlaying(false);
        // Jump to the previous / next cut: any clip edge on any track, or a marker.
        const edges = [...new Set([...s.project.tracks.flatMap((t) => t.clips.flatMap((c) => [c.start, clipEnd(c)])), ...(s.project.markers ?? []).map((m) => m.t)])].sort((a, b) => a - b);
        const next = key === "arrowdown" ? edges.find((x) => x > s.time + 1e-3) : [...edges].reverse().find((x) => x < s.time - 1e-3);
        s.setTime(next ?? (key === "arrowdown" ? Infinity : 0));
      } else if (key === "s") {
        if (e.shiftKey) s.splitAll();
        else s.splitAtPlayhead();
      } else if (key === "q") {
        s.trimToPlayhead("start");
      } else if (key === "w") {
        s.trimToPlayhead("end");
      } else if (key === "f") {
        s.freezeFrame();
      } else if (key === "i") {
        s.markRange("start");
      } else if (key === "o") {
        s.markRange("end");
      } else if (key === "x") {
        s.markSelection();
      } else if (key === "m") {
        if (e.shiftKey) s.jumpMarker(1);
        else s.addMarker();
      } else if (key === "z") {
        window.dispatchEvent(new Event("rexcut:zoom-selection"));
      } else if (key === "\\") {
        window.dispatchEvent(new Event("rexcut:zoom-fit"));
      } else if (!e.shiftKey && TOOLS.some((t) => t.key.toLowerCase() === key)) {
        s.setTool(TOOLS.find((t) => t.key.toLowerCase() === key)!.id);
      } else if (key === "delete" || key === "backspace") {
        e.preventDefault();
        if (e.shiftKey) s.rippleDeleteSelected();
        else s.deleteSelected();
      } else if (key === "arrowleft" || key === "arrowright") {
        if (target.closest(".splitter")) return;
        e.preventDefault();
        s.setPlaying(false);
        const d = e.shiftKey ? 1 : frame;
        s.setTime(s.time + (key === "arrowleft" ? -d : d));
      } else if (key === "home") {
        s.setTime(s.project.range && s.time > s.project.range.start + 1e-3 ? s.project.range.start : 0);
      } else if (key === "end") {
        s.setTime(s.project.range && s.time < s.project.range.end - 1e-3 ? s.project.range.end : Infinity);
      } else if (key === "escape") {
        if (s.cropping || s.picking) s.set({ cropping: null, picking: null });
        else if (s.tool !== "select") s.setTool("select");
        else s.select([]);
      } else if (key === "=" || key === "+") {
        s.setZoom(s.zoom * 1.4);
      } else if (key === "-") {
        s.setZoom(s.zoom / 1.4);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
