import { useStore } from "../store";
import { goHome, saveNow } from "../lib/actions";
import { projectDuration } from "../lib/timeline";
import { BrandMark } from "./Brand";
import { IconBack, IconCheck, IconExport, IconHelp, IconRedo, IconUndo } from "./Icons";
import { TitleBar } from "./TitleBar";

export function TopBar() {
  const name = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const saveState = useStore((s) => s.saveState);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const hasContent = useStore((s) => projectDuration(s.project) > 0);
  const { undo, redo, update, set } = useStore.getState();

  const status =
    saveState === "error" ? (
      <button className="save-status error" onClick={() => void saveNow()} title="Saving failed. Click to try again.">
        Not saved · retry
      </button>
    ) : saveState === "saving" || dirty ? (
      <span className="save-status" role="status">
        Saving…
      </span>
    ) : (
      <span className="save-status ok" role="status">
        <IconCheck /> Saved
      </span>
    );

  return (
    <TitleBar>
      <h1 className="sr-only">{name} in RexCut</h1>
      <button className="home-btn" onClick={goHome} title="Back to your projects">
        <IconBack />
        <BrandMark />
        <span>Projects</span>
      </button>

      <div className="topbar-group" role="toolbar" aria-label="History">
        <button className="icon-btn" onClick={undo} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl+Z)">
          <IconUndo />
        </button>
        <button className="icon-btn" onClick={redo} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)">
          <IconRedo />
        </button>
      </div>

      <div className="project-name">
        <label htmlFor="project-name" className="sr-only">
          Project name
        </label>
        <input
          id="project-name"
          value={name}
          spellCheck={false}
          maxLength={80}
          title="Rename project"
          onChange={(e) => update((p) => void (p.name = e.target.value), { history: false })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        {status}
      </div>

      <button className="icon-btn" onClick={() => set({ helpOpen: true })} aria-label="Help and keyboard shortcuts" title="Shortcuts and tour (?)">
        <IconHelp />
      </button>
      <button className="btn primary" onClick={() => set({ exportOpen: true })} disabled={!hasContent} title={hasContent ? "Export video (Ctrl+E)" : "Add something to the timeline first"}>
        <IconExport /> Export
      </button>
    </TitleBar>
  );
}
