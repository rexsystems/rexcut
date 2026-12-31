import { useEffect, useRef, useState } from "react";
import { api, type Backup } from "../api";
import { restoreVersion } from "../lib/effects";
import { formatDuration } from "../lib/time";
import { useStore } from "../store";
import { IconClose } from "./Icons";
import { DialogTitleBar } from "./TitleBar";

function when(ms: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86400000);
  return days === 0 ? `Today, ${time}` : days === 1 ? `Yesterday, ${time}` : `${d.toLocaleDateString()}, ${time}`;
}

/** Earlier versions of a project, kept while it was edited. */
export function VersionsDialog() {
  const of = useStore((s) => s.versionsOf);
  const ref = useRef<HTMLDialogElement>(null);
  const [list, setList] = useState<Backup[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!of) return;
    setList(null);
    ref.current?.showModal();
    void api.listBackups(of.path).then(setList, () => setList([]));
  }, [of]);

  if (!of) return null;
  const close = () => useStore.getState().set({ versionsOf: null });
  const restore = async (b: Backup) => {
    setBusy(true);
    const ok = await restoreVersion(of.path, b.saved);
    setBusy(false);
    if (ok) {
      close();
      window.dispatchEvent(new Event("rexcut:projects-changed"));
    }
  };

  return (
    <dialog
      ref={ref}
      className="dialog versions-dialog"
      aria-labelledby="versions-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="dialog-head">
        <h2 id="versions-title">Earlier versions of “{of.name}”</h2>
        <button className="icon-btn" onClick={close} aria-label="Close">
          <IconClose />
        </button>
      </header>
      <div className="dialog-body">
        {list === null ? (
          <p className="status-line" role="status">
            <span className="spinner" aria-hidden="true" /> Looking…
          </p>
        ) : list.length === 0 ? (
          <p className="muted">None yet. While you edit, RexCut keeps a version every few minutes, so you can go back after a mistake.</p>
        ) : (
          <>
            <p className="muted small">The current version is kept too, so you can always return to it.</p>
            <ul className="versions">
              {list.map((b) => (
                <li key={b.saved}>
                  <span className="version-when">{when(b.saved)}</span>
                  <span className="muted small">
                    {b.clips} clip{b.clips === 1 ? "" : "s"}, {formatDuration(b.duration)}
                  </span>
                  <button className="btn small" onClick={() => void restore(b)} disabled={busy} aria-label={`Bring back the version from ${when(b.saved)}`}>
                    Bring back
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      <DialogTitleBar />
    </dialog>
  );
}
