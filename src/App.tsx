import { useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useStore } from "./store";
import { api, isDesktop, onMediaUpdate } from "./api";
import { importPaths, openProjectFile, pickAndImport, saveNow, startAutosave } from "./lib/actions";
import { TopBar } from "./components/TopBar";
import { MediaPanel } from "./components/MediaPanel";
import { Preview } from "./components/Preview";
import { Inspector } from "./components/Inspector";
import { Timeline } from "./components/Timeline";
import { ExportDialog } from "./components/ExportDialog";
import { IconClose } from "./components/Icons";
import { Home } from "./components/Home";
import { ContextMenu } from "./components/ContextMenu";

export function App() {
  const view = useStore((s) => s.view);
  const [dropping, setDropping] = useState(false);
  useDesktopIntegration(setDropping);
  useEffect(() => startAutosave(), []);

  return (
    <>
      {view === "home" ? <HomeShell /> : <Editor />}
      <Toasts />
      {dropping && view === "editor" && (
        <div className="drop-overlay" aria-hidden="true">
          <p>Drop to import</p>
        </div>
      )}
    </>
  );
}

function HomeShell() {
  return (
    <div className="home-shell">
      <FfmpegBanner />
      <Home />
    </div>
  );
}

function Editor() {
  const [timelineH, setTimelineH] = useState(() => Math.round(window.innerHeight * 0.36));
  useShortcuts();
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
        This is the RexCut interface running in a browser. Start it with <code>pnpm tauri dev</code> to import and export.
      </div>
    );
  }
  if (!ff || ff.found) return null;
  return (
    <div className="banner error" role="alert">
      FFmpeg was not found, so RexCut cannot read or export media. Install FFmpeg 6 or newer (<code>winget install ffmpeg</code>, <code>brew install ffmpeg</code>, or your Linux package manager), or set <code>REXCUT_FFMPEG_DIR</code>, then restart.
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
        if (e.payload.type === "enter" || e.payload.type === "over") setDropping(true);
        else if (e.payload.type === "leave") setDropping(false);
        else if (e.payload.type === "drop") {
          setDropping(false);
          if (useStore.getState().view === "editor") void importPaths(e.payload.paths);
        }
      }),
      getCurrentWindow().onCloseRequested(async () => {
        // Autosave normally has already written everything; flush the last edit before closing.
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
        if (!s.exportOpen) s.set({ exportOpen: true });
        return;
      }
      if (typing || s.exportOpen || s.menu) return;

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
      } else if (mod && key === "a") {
        e.preventDefault();
        s.select(s.project.tracks.flatMap((t) => t.clips.map((c) => c.id)));
      } else if (mod) {
        return;
      } else if (key === " " && !target.closest("button")) {
        e.preventDefault();
        s.setPlaying(!s.playing);
      } else if (key === "s") {
        s.splitAtPlayhead();
      } else if (key === "q") {
        s.trimToPlayhead("start");
      } else if (key === "w") {
        s.trimToPlayhead("end");
      } else if (key === "delete" || key === "backspace") {
        e.preventDefault();
        s.deleteSelected();
      } else if (key === "arrowleft" || key === "arrowright") {
        if (target.closest(".splitter")) return;
        e.preventDefault();
        s.setPlaying(false);
        const d = e.shiftKey ? 1 : 1 / s.project.fps;
        s.setTime(s.time + (key === "arrowleft" ? -d : d));
      } else if (key === "home") {
        s.setTime(0);
      } else if (key === "end") {
        s.setTime(Infinity);
      } else if (key === "escape") {
        s.select([]);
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
