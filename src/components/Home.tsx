import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type ProjectSummary } from "../api";
import { useStore } from "../store";
import { createProject, openProjectFile, openProjectPath } from "../lib/actions";
import { formatDuration } from "../lib/time";
import { Logo } from "./Brand";
import { confirmAction } from "./ConfirmDialog";
import { installUpdate } from "../lib/effects";
import { IconDuplicate, IconFolder, IconHelp, IconHistory, IconImport, IconTrash } from "./Icons";
import { TitleBar } from "./TitleBar";

export function HomeBar() {
  const version = useStore((s) => s.newVersion);
  const busy = useStore((s) => !!s.job);
  const update = async () => {
    const notes = version!.notes.replace(/[#*]/g, "").trim();
    if (await confirmAction({ title: `Update to RexCut ${version!.version}?`, body: notes ? (notes.length > 420 ? `${notes.slice(0, 420)}…` : notes) : "RexCut downloads the new version and restarts.", confirm: "Update and restart", cancel: "Later", safe: true })) await installUpdate();
  };
  return (
    <TitleBar>
      <Logo />
      <div className="home-actions">
        {version && (
          <button className="btn primary" onClick={() => void update()} disabled={busy}>
            Update to {version.version}
          </button>
        )}
        <button className="icon-btn" onClick={() => useStore.getState().set({ helpOpen: true })} aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)">
          <IconHelp />
        </button>
        <button className="btn ghost" onClick={openProjectFile}>
          <IconFolder /> Open project file
        </button>
      </div>
    </TitleBar>
  );
}

const FORMATS = [
  { label: "16:9", w: 1920, h: 1080, use: "YouTube, landscape" },
  { label: "9:16", w: 1080, h: 1920, use: "Shorts, Reels, TikTok" },
  { label: "1:1", w: 1080, h: 1080, use: "Square posts" },
  { label: "4:5", w: 1080, h: 1350, use: "Instagram feed" },
  { label: "21:9", w: 2560, h: 1080, use: "Cinematic" },
];

function ratioLabel(w: number, h: number) {
  const r = w / h;
  const known = FORMATS.find((f) => Math.abs(f.w / f.h - r) < 0.01);
  return known?.label ?? `${w}×${h}`;
}

function ago(ms: number) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(ms).toLocaleDateString();
}

type Load = { kind: "loading" } | { kind: "ready"; list: ProjectSummary[] } | { kind: "error"; message: string };

export function Home() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useStore((s) => s.toast);
  const ffmpeg = useStore((s) => s.ffmpeg);

  const refresh = useCallback(() => {
    api.listProjects().then(
      (list) => setLoad({ kind: "ready", list }),
      (e) => setLoad({ kind: "error", message: String(e) }),
    );
  }, []);

  useEffect(() => {
    refresh();
    api.projectsFolder().then(setFolder, () => {});
    window.addEventListener("rexcut:projects-changed", refresh);
    return () => window.removeEventListener("rexcut:projects-changed", refresh);
  }, [refresh]);

  const shown = useMemo(() => {
    if (load.kind !== "ready") return [];
    const q = query.trim().toLowerCase();
    return q ? load.list.filter((p) => p.name.toLowerCase().includes(q)) : load.list;
  }, [load, query]);

  const create = async (w: number, h: number) => {
    setBusy(true);
    try {
      await createProject(name, w, h);
    } catch (e) {
      toast("error", `Could not create the project: ${String(e)}`);
      setBusy(false);
    }
  };

  const remove = async (p: ProjectSummary) => {
    const ok = await confirmAction({ title: `Delete “${p.name}”?`, body: "The project and its earlier versions are removed for good. Your videos, photos and music stay where they are.", confirm: "Delete project", cancel: "Keep it" });
    if (!ok) return;
    try {
      await api.deleteProject(p.path);
      refresh();
    } catch (e) {
      toast("error", `Could not delete: ${String(e)}`);
    }
  };

  const duplicate = async (p: ProjectSummary) => {
    try {
      await api.duplicateProject(p.path);
      refresh();
    } catch (e) {
      toast("error", `Could not duplicate: ${String(e)}`);
    }
  };

  return (
    <div className="home">
      <main className="home-main">
        <section className="home-new" aria-labelledby="new-title">
          <div className="home-new-head">
            <h1 id="new-title">New project</h1>
            <div className="home-name">
              <label htmlFor="new-name">Name</label>
              <input id="new-name" placeholder="Untitled project" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} spellCheck={false} />
            </div>
          </div>
          <p className="muted">Pick the shape of your video. You can change it later in the project settings.</p>
          <ul className="format-list">
            {FORMATS.map((f) => (
              <li key={f.label} style={{ flexGrow: f.w / f.h }}>
                <button className="format" onClick={() => create(f.w, f.h)} disabled={busy || ffmpeg?.found === false} aria-label={`${f.label}, ${f.use}`}>
                  <span className="format-frame" style={{ aspectRatio: `${f.w} / ${f.h}` }}>
                    {f.label}
                  </span>
                  <span className="format-use">{f.use}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="home-quick">
            <IconImport />
            <span>
              <strong>In a hurry?</strong> Drop videos, photos or music anywhere on this screen. RexCut makes a project shaped like your first video and lines everything up on the timeline.
            </span>
          </p>
        </section>

        <section className="home-projects" aria-labelledby="projects-title">
          <div className="home-projects-head">
            <h2 id="projects-title">
              Projects {load.kind === "ready" && load.list.length > 0 && <span className="count">{load.list.length}</span>}
            </h2>
            {load.kind === "ready" && load.list.length > 6 && (
              <div className="search">
                <label htmlFor="project-search" className="sr-only">
                  Search projects
                </label>
                <input id="project-search" type="search" placeholder="Search projects" value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
            )}
          </div>

          {load.kind === "loading" && (
            <p className="status-line" role="status">
              <span className="spinner" aria-hidden="true" /> Loading projects…
            </p>
          )}
          {load.kind === "error" && (
            <div className="home-empty" role="alert">
              <p>Projects could not be loaded.</p>
              <p className="muted small">{load.message}</p>
              <button className="btn" onClick={refresh}>
                Try again
              </button>
            </div>
          )}
          {load.kind === "ready" && load.list.length === 0 && (
            <div className="home-empty">
              <p>No projects yet.</p>
              <p className="muted">Choose a format above to start your first one. Projects are saved automatically{folder ? ` in ${folder}` : ""}.</p>
            </div>
          )}
          {load.kind === "ready" && load.list.length > 0 && shown.length === 0 && <p className="muted">No project matches “{query}”.</p>}

          {shown.length > 0 && (
            <ul className="project-grid">
              {shown.map((p) => (
                <li key={p.path} className="project-card">
                  <button className="project-open" onClick={() => openProjectPath(p.path)} title={p.path}>
                    <span className="project-poster">
                      {p.thumbUrl ? <img src={p.thumbUrl} alt="" width={p.width} height={p.height} loading="lazy" /> : <span className="poster-empty">{p.clips === 0 ? "Empty" : "No preview yet"}</span>}
                      <span className="project-ratio">{ratioLabel(p.width, p.height)}</span>
                      {p.duration > 0 && <span className="project-duration">{formatDuration(p.duration)}</span>}
                    </span>
                    <span className="project-title">{p.name}</span>
                    <span className="project-meta">Edited {ago(p.modified)}</span>
                  </button>
                  <div className="project-actions">
                    <button className="icon-btn small solid" onClick={() => useStore.getState().set({ versionsOf: { path: p.path, name: p.name } })} aria-label={`Earlier versions of ${p.name}`} title="Earlier versions">
                      <IconHistory />
                    </button>
                    <button className="icon-btn small solid" onClick={() => duplicate(p)} aria-label={`Duplicate ${p.name}`} title="Duplicate">
                      <IconDuplicate />
                    </button>
                    <button className="icon-btn small solid danger" onClick={() => remove(p)} aria-label={`Delete ${p.name}`} title="Delete">
                      <IconTrash />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
      {folder && (
        <footer className="home-foot muted small">
          Projects folder: <span className="path">{folder}</span>
        </footer>
      )}
    </div>
  );
}
