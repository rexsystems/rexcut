import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useStore } from "../store";
import { BrandMark } from "./Brand";
import { IconClose, IconExport, IconFilm, IconImport, IconSplit } from "./Icons";
import { DialogTitleBar } from "./TitleBar";

/* ---------- First-run flags ---------- */

const WELCOME_KEY = "rexcut.onboarding.welcome.v1";
const TOUR_KEY = "rexcut.onboarding.tour.v1";

function getFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === "done";
  } catch {
    return true;
  }
}

function setFlag(key: string) {
  try {
    localStorage.setItem(key, "done");
  } catch {
    /* storage unavailable: onboarding simply shows again next time */
  }
}

/** Opens the editor tour the first time someone reaches the editor. */
export function maybeStartTour() {
  // Reaching the editor (for example by dropping files on the home screen) counts as having seen the welcome card.
  setFlag(WELCOME_KEY);
  if (getFlag(TOUR_KEY)) return;
  // Let the editor lay out first so the spotlight lands on real panels.
  setTimeout(() => {
    const s = useStore.getState();
    if (s.view === "editor" && s.tour === null) s.set({ tour: 0 });
  }, 450);
}

export function startTour() {
  useStore.getState().set({ tour: 0, helpOpen: false, menu: null });
}

/* ---------- Welcome card (home screen, first launch) ---------- */

export function Welcome() {
  const [open, setOpen] = useState(() => !getFlag(WELCOME_KEY));
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!open) return;
    ref.current?.showModal();
    ref.current?.querySelector<HTMLButtonElement>(".welcome-foot .btn.primary")?.focus();
  }, [open]);

  if (!open) return null;

  const finish = (skipAll: boolean) => {
    setFlag(WELCOME_KEY);
    if (skipAll) setFlag(TOUR_KEY);
    ref.current?.close();
    setOpen(false);
  };

  const steps: { icon: ReactNode; title: string; text: string }[] = [
    { icon: <IconFilm />, title: "Pick a shape", text: "16:9 for YouTube, 9:16 for Shorts, Reels and TikTok, or square." },
    { icon: <IconImport />, title: "Drop in your clips", text: "Drag videos, photos and music into the window. Or drop them right here to start instantly." },
    { icon: <IconSplit />, title: "Cut and style", text: "Trim, split with S, add text and filters. Everything saves itself." },
    { icon: <IconExport />, title: "Export", text: "MP4, WebM or ProRes, up to 4K, with your GPU when it can help." },
  ];

  return (
    <dialog
      ref={ref}
      className="dialog welcome"
      aria-labelledby="welcome-title"
      onCancel={(e) => {
        e.preventDefault();
        finish(true);
      }}
    >
      <button className="icon-btn welcome-close" onClick={() => finish(true)} aria-label="Skip the introduction">
        <IconClose />
      </button>
      <div className="welcome-hero">
        <BrandMark size={64} />
        <h2 id="welcome-title">Welcome to RexCut</h2>
        <p className="muted">A fast, free video editor. Four steps from raw clips to a finished video.</p>
      </div>
      <ol className="welcome-steps">
        {steps.map((s, i) => (
          <li key={s.title} style={{ ["--i" as string]: i }}>
            <span className="welcome-step-icon" aria-hidden="true">
              {s.icon}
            </span>
            <span className="welcome-step-text">
              <strong>{s.title}</strong>
              <span className="muted">{s.text}</span>
            </span>
          </li>
        ))}
      </ol>
      <footer className="welcome-foot">
        <button className="btn ghost" onClick={() => finish(true)}>
          Skip intro
        </button>
        <button className="btn primary" onClick={() => finish(false)}>
          Let's go
        </button>
      </footer>
      <p className="welcome-note muted small">A short tour starts when you open your first project. You can replay it any time from the ? button.</p>
      <DialogTitleBar />
    </dialog>
  );
}

/* ---------- Guided tour of the editor ---------- */

interface Stop {
  target: string;
  title: string;
  body: ReactNode;
}

const STOPS: Stop[] = [
  {
    target: ".library",
    title: "Your library",
    body: (
      <>
        Import videos, photos and music here, or just drop files anywhere in the window. <b>Text</b> and <b>Filters</b> are in the rail on the left.
      </>
    ),
  },
  {
    target: ".timeline",
    title: "The timeline",
    body: (
      <>
        Drag media down here, from the library or straight from your computer. The <b>main track</b> keeps clips back to back, so there are never gaps. Drag a clip's edges to trim it and press <kbd>S</kbd> to split. The tools on the left of its toolbar (cut, ripple, roll, slip, slide) each say what they do when you point at them, and right-click works on everything.
      </>
    ),
  },
  {
    target: ".preview",
    title: "Preview",
    body: (
      <>
        <kbd>Space</kbd> plays and pauses. Click anything in the picture to select it, drag it to move, pull a corner to resize and use the round knob to rotate.
      </>
    ),
  },
  {
    target: ".inspector",
    title: "Properties",
    body: <>Select a clip to change its size, color, speed, volume and fades. With nothing selected, this is where the project settings live.</>,
  },
  {
    target: ".topbar .btn.primary",
    title: "Export",
    body: (
      <>
        When it looks right, export it. Your project saves itself as you go, so there is no save button to forget. Press <kbd>?</kbd> any time for all shortcuts.
      </>
    ),
  },
];

const PAD = 6;
const CARD_W = 320;

export function EditorTour() {
  const step = useStore((s) => s.tour);
  const view = useStore((s) => s.view);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [cardPos, setCardPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const cardRef = useRef<HTMLDivElement>(null);

  const stop = step !== null ? STOPS[step] : undefined;

  const close = () => {
    setFlag(TOUR_KEY);
    useStore.getState().set({ tour: null });
  };
  const go = (n: number) => {
    if (n >= STOPS.length) close();
    else useStore.getState().set({ tour: Math.max(0, n) });
  };

  useLayoutEffect(() => {
    if (!stop) return;
    const measure = () => {
      const el = document.querySelector(stop.target);
      setRect(el ? el.getBoundingClientRect() : null);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [stop]);

  // Put the card beside the highlighted area, on whichever side has room.
  useLayoutEffect(() => {
    if (!stop || !cardRef.current) return;
    const card = cardRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 16;
    if (!rect) {
      setCardPos({ left: (vw - card.width) / 2, top: (vh - card.height) / 2 });
      return;
    }
    const clampX = (x: number) => Math.min(vw - card.width - 12, Math.max(12, x));
    const clampY = (y: number) => Math.min(vh - card.height - 12, Math.max(12, y));
    let left: number;
    let top: number;
    if (rect.right + gap + card.width < vw) {
      left = rect.right + gap;
      top = clampY(rect.top + rect.height / 2 - card.height / 2);
    } else if (rect.left - gap - card.width > 0) {
      left = rect.left - gap - card.width;
      top = clampY(rect.top + rect.height / 2 - card.height / 2);
    } else if (rect.top - gap - card.height > 0) {
      left = clampX(rect.left + rect.width / 2 - card.width / 2);
      top = rect.top - gap - card.height;
    } else if (rect.bottom + gap + card.height < vh) {
      left = clampX(rect.left + rect.width / 2 - card.width / 2);
      top = rect.bottom + gap;
    } else {
      left = clampX(rect.left + rect.width / 2 - card.width / 2);
      top = clampY(rect.top + rect.height / 2 - card.height / 2);
    }
    setCardPos({ left, top });
  }, [rect, stop]);

  useEffect(() => {
    if (!stop) return;
    cardRef.current?.querySelector<HTMLButtonElement>(".btn.primary")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "ArrowRight") go((step ?? 0) + 1);
      else if (e.key === "ArrowLeft") go((step ?? 0) - 1);
      else return;
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [stop, step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!stop || view !== "editor" || step === null) return null;
  const last = step === STOPS.length - 1;

  return (
    <div className="tour" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body">
      <div className="tour-catch" onPointerDown={(e) => e.preventDefault()} />
      {rect ? (
        <div className="tour-spot" style={{ left: rect.left - PAD, top: rect.top - PAD, width: rect.width + PAD * 2, height: rect.height + PAD * 2 }} aria-hidden="true" />
      ) : (
        <div className="tour-dim" aria-hidden="true" />
      )}
      <DialogTitleBar />
      <div ref={cardRef} className="tour-card" style={{ left: cardPos.left, top: cardPos.top, width: CARD_W }}>
        <div className="tour-head">
          <span className="tour-count">
            {step + 1} / {STOPS.length}
          </span>
          <button className="link-btn" onClick={close}>
            Skip tour
          </button>
        </div>
        <h2 id="tour-title">{stop.title}</h2>
        <p id="tour-body">{stop.body}</p>
        <div className="tour-foot">
          <span className="tour-dots" aria-hidden="true">
            {STOPS.map((_, i) => (
              <span key={i} className={i === step ? "on" : ""} />
            ))}
          </span>
          {step > 0 && (
            <button className="btn ghost small" onClick={() => go(step - 1)}>
              Back
            </button>
          )}
          <button className="btn primary small" onClick={() => go(step + 1)}>
            {last ? "Start editing" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- Keyboard shortcuts sheet ---------- */

export const SHORTCUTS: { group: string; items: [string, string][] }[] = [
  {
    group: "Playback",
    items: [
      ["Space", "Play / pause"],
      ["J / K / L", "Play backwards / stop / play forwards (press again to go faster)"],
      ["← / →", "One frame back / forward"],
      ["Shift + ← / →", "One second back / forward"],
      ["↑ / ↓", "Previous / next cut or marker"],
      ["Home / End", "Jump to start / end (or the in–out range)"],
    ],
  },
  {
    group: "Tools",
    items: [
      ["V", "Select: move, trim, box-select"],
      ["C", "Razor: click a clip to cut it (Shift: all tracks)"],
      ["B", "Ripple trim: no gaps left behind"],
      ["N", "Roll: move a cut between two clips"],
      ["Y", "Slip: show another part of the footage"],
      ["U", "Slide: move a clip between its neighbours"],
      ["Esc", "Back to Select, then clear the selection"],
    ],
  },
  {
    group: "Editing",
    items: [
      ["S or Ctrl+B", "Split at the playhead (Shift+S: every track)"],
      ["Q / W", "Trim start / end to the playhead"],
      ["F", "Freeze the frame under the playhead"],
      ["Ctrl+C / X / V", "Copy, cut, paste at the playhead"],
      ["Ctrl+D", "Duplicate"],
      ["Delete", "Delete the selection"],
      ["Shift+Delete", "Ripple delete: close the gap too"],
      ["Alt + ← / →", "Nudge one frame (Shift: ten frames)"],
      ["Ctrl+L", "Link / unlink clips"],
      ["Ctrl+A", "Select everything"],
      ["Ctrl+Z / Ctrl+Shift+Z", "Undo / redo"],
      ["Alt + drag", "Copy clips while dragging"],
      ["Ctrl + drag", "Drag without snapping"],
      ["Right-click", "Menu for clips, tracks, markers, the ruler"],
    ],
  },
  {
    group: "Markers and range",
    items: [
      ["M", "Add a marker"],
      ["Shift+M / Alt+M", "Next / previous marker"],
      ["I / O", "Set in / out point"],
      ["X", "In and out around the selection"],
      ["Alt+X", "Clear in and out"],
      ["Shift + drag ruler", "Mark a range"],
    ],
  },
  {
    group: "Preview",
    items: [
      ["Click", "Select what is under the pointer"],
      ["Drag", "Move (snaps to the centre, Alt to stop snapping)"],
      ["Corner / knob", "Resize / rotate (Shift: free angle)"],
      ["Double-click text", "Edit the words"],
    ],
  },
  {
    group: "Project and view",
    items: [
      ["Ctrl+I", "Import media"],
      ["Ctrl+E", "Export"],
      ["Ctrl+S", "Save now (it saves itself anyway)"],
      ["Ctrl + wheel, + / -", "Zoom the timeline"],
      ["\\ / Z", "Fit the whole edit / zoom to the selection"],
      ["Alt + wheel", "Scroll the timeline sideways"],
      ["?", "This list"],
    ],
  },
];

export function ShortcutsDialog() {
  const open = useStore((s) => s.helpOpen);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return;
    ref.current?.showModal();
    ref.current?.querySelector<HTMLButtonElement>(".dialog-foot .btn.primary")?.focus({ preventScroll: true });
  }, [open]);
  const close = () => useStore.getState().set({ helpOpen: false });
  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="dialog shortcuts-dialog"
      aria-labelledby="help-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="dialog-head">
        <h2 id="help-title">Keyboard shortcuts</h2>
        <button className="icon-btn" onClick={close} aria-label="Close">
          <IconClose />
        </button>
      </header>
      <div className="dialog-body">
        <div className="shortcut-groups">
          {SHORTCUTS.map((g) => (
            <section key={g.group}>
              <h3>{g.group}</h3>
              <dl className="shortcuts">
                {g.items.map(([k, v]) => (
                  <div key={k} className="shortcut-row">
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
        <footer className="dialog-foot">
          {useStore.getState().view === "editor" && (
            <button className="btn ghost" onClick={startTour}>
              Replay the tour
            </button>
          )}
          <button className="btn primary" onClick={close}>
            Done
          </button>
        </footer>
      </div>
      <DialogTitleBar />
    </dialog>
  );
}
