import { useEffect, type PointerEvent, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isDesktop } from "../api";
import { useStore } from "../store";

const isMac = /Macintosh|Mac OS X/.test(navigator.userAgent);
/** macOS keeps its own traffic lights over our bar; Windows and Linux windows have no system frame. */
const ownControls = isDesktop() && !isMac;

/** Tracks what the system frame used to show: maximized or not, and whether the window has focus. */
export function useWindowFrame() {
  useEffect(() => {
    if (!isDesktop()) return;
    const root = document.documentElement;
    root.dataset.frame = isMac ? "mac" : "custom";
    const win = getCurrentWindow();
    const readMaximized = () =>
      void win.isMaximized().then((maximized) => {
        root.toggleAttribute("data-maximized", maximized);
        useStore.getState().set({ maximized });
      });
    readMaximized();
    const unsubs = [win.onResized(readMaximized), win.onFocusChanged((e) => root.toggleAttribute("data-inactive", !e.payload))];
    return () => unsubs.forEach((u) => void u.then((f) => f()));
  }, []);
}

/** Dragging swallows the click that would normally take focus out of a text field. */
const leaveField = (e: PointerEvent<HTMLElement>) => {
  if (!(e.target as Element).closest("button, input, label")) (document.activeElement as HTMLElement | null)?.blur();
};

/** The app's header and the window's title bar in one: drag it to move, double-click to maximize. */
export function TitleBar({ children }: { children: ReactNode }) {
  return (
    <header className="topbar" data-tauri-drag-region="deep" onPointerDown={leaveField}>
      {children}
      <WindowControls />
    </header>
  );
}

/** Modal dialogs make the title bar inert. This keeps the window movable and closable on top of one. */
export function DialogTitleBar() {
  if (!isDesktop()) return null;
  return (
    <div className="dialog-titlebar" data-tauri-drag-region="deep">
      <WindowControls />
    </div>
  );
}

function WindowControls() {
  const maximized = useStore((s) => s.maximized);
  if (!ownControls) return null;
  const win = getCurrentWindow();
  return (
    <div className="window-controls" role="group" aria-label="Window">
      <button onClick={() => void win.minimize()} aria-label="Minimize" title="Minimize">
        <Glyph d="M1 6.5h10" />
      </button>
      <button onClick={() => void win.toggleMaximize()} aria-label={maximized ? "Restore" : "Maximize"} title={maximized ? "Restore" : "Maximize"}>
        <Glyph d={maximized ? "M1.5 4h6.5v6.5h-6.5zM4 4v-2.5h6.5v6.5h-2.5" : "M1.5 1.5h9v9h-9z"} />
      </button>
      <button className="close" onClick={() => void win.close()} aria-label="Close RexCut" title="Close">
        <Glyph d="m1.5 1.5 9 9M10.5 1.5l-9 9" />
      </button>
    </div>
  );
}

const Glyph = ({ d }: { d: string }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true" focusable="false">
    <path d={d} />
  </svg>
);
