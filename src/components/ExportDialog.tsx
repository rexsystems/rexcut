import { useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { useStore } from "../store";
import { api, onExportProgress, type ExportProgress } from "../api";
import { CODECS, buildExportRequest, type Codec, type Quality } from "../engine/export";
import { projectDuration } from "../lib/timeline";
import { cropProject } from "../lib/edit";
import { formatDuration } from "../lib/time";
import { Toggle } from "./Controls";
import { IconCheck, IconClose, IconFolder } from "./Icons";

type Phase = { kind: "setup" } | { kind: "running"; p: ExportProgress } | { kind: "done"; path: string; seconds: number } | { kind: "error"; message: string };

const RESOLUTIONS = [
  { id: "project", label: "Project size" },
  { id: "2160", label: "4K (2160p)" },
  { id: "1440", label: "1440p" },
  { id: "1080", label: "1080p" },
  { id: "720", label: "720p" },
  { id: "480", label: "480p" },
];

/** Scales the project so its short side matches `short`, keeping both sides even for the encoders. */
function outputSize(w: number, h: number, res: string): [number, number] {
  if (res === "project") return [w & ~1, h & ~1];
  const short = +res;
  const k = short / Math.min(w, h);
  return [Math.round((w * k) / 2) * 2, Math.round((h * k) / 2) * 2];
}

export function ExportDialog() {
  const open = useStore((s) => s.exportOpen);
  if (!open) return null;
  return <ExportDialogInner />;
}

function ExportDialogInner() {
  const project = useStore((s) => s.project);
  const media = useStore((s) => s.media);
  const set = useStore((s) => s.set);
  const [res, setRes] = useState("project");
  const [fps, setFps] = useState(project.fps);
  const [codec, setCodec] = useState<Codec>("h264");
  const [quality, setQuality] = useState<Quality>("high");
  const [hardware, setHardware] = useState(false);
  const [onlyRange, setOnlyRange] = useState(() => !!project.range);
  const [hw, setHw] = useState<string[] | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "setup" });
  const dialogRef = useRef<HTMLDialogElement>(null);
  const started = useRef(0);

  const [w, h] = outputSize(project.width, project.height, res);
  const range = project.range;
  const useRange = onlyRange && !!range;
  const duration = useRange ? range!.end - range!.start : projectDuration(project);
  const codecInfo = CODECS.find((c) => c.id === codec)!;
  const hwForCodec = (hw ?? []).filter((e) => e.startsWith(codec === "hevc" ? "hevc_" : codec === "av1" ? "av1_" : "h264_"));
  const hwPossible = codec !== "vp9" && codec !== "prores" && hwForCodec.length > 0;
  const pendingProxies = Object.values(media).filter((m) => m.missing).length;

  useEffect(() => {
    dialogRef.current?.showModal();
    api.detectHardware().then((r) => setHw(r.encoders), () => setHw([]));
    const un = onExportProgress((p) => setPhase((ph) => (ph.kind === "running" ? { kind: "running", p } : ph)));
    return () => void un.then((f) => f());
  }, []);

  const close = () => {
    if (phase.kind === "running") return;
    set({ exportOpen: false });
  };

  const start = async () => {
    const safe = project.name.replace(/[\\/:*?"<>|]/g, "_").trim() || "export";
    const output = await save({ title: "Export video", defaultPath: `${safe}.${codecInfo.ext}`, filters: [{ name: codecInfo.label, extensions: [codecInfo.ext] }] });
    if (!output) return;
    setPhase({ kind: "running", p: { progress: 0, speed: 0 } });
    started.current = performance.now();
    try {
      const req = await buildExportRequest(useRange ? cropProject(project, range!.start, range!.end) : project, media, { output, width: w, height: h, fps, codec, quality, hardware: hardware && hwPossible, audioBitrate: 192 });
      await api.exportVideo(req);
      setPhase({ kind: "done", path: output, seconds: (performance.now() - started.current) / 1000 });
    } catch (e) {
      const msg = String(e);
      setPhase(msg.includes("cancelled") ? { kind: "setup" } : { kind: "error", message: msg });
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="dialog"
      aria-labelledby="export-title"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header className="dialog-head">
        <h2 id="export-title">Export</h2>
        <button className="icon-btn" onClick={close} disabled={phase.kind === "running"} aria-label="Close export">
          <IconClose />
        </button>
      </header>

      {phase.kind === "setup" && (
        <div className="dialog-body">
          <div className="export-summary">
            <span className="big">
              {w} × {h}
            </span>
            <span className="muted">
              {formatDuration(duration)} · {fps} fps · {codecInfo.label} · .{codecInfo.ext}
            </span>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="ex-res">Resolution</label>
              <select id="ex-res" value={res} onChange={(e) => setRes(e.target.value)}>
                {RESOLUTIONS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                    {r.id === "project" ? ` (${project.width}×${project.height})` : ""}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ex-fps">Frame rate</label>
              <select id="ex-fps" value={fps} onChange={(e) => setFps(+e.target.value)}>
                {[23.976, 24, 25, 29.97, 30, 50, 60].map((f) => (
                  <option key={f} value={f}>
                    {f} fps
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ex-codec">Format</label>
              <select id="ex-codec" value={codec} onChange={(e) => setCodec(e.target.value as Codec)}>
                {CODECS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label} (.{c.ext})
                  </option>
                ))}
              </select>
              <small className="muted">{codecInfo.note}</small>
            </div>
            <div className="field">
              <span className="label" id="ex-q-label">
                Quality
              </span>
              <div className="seg" role="group" aria-labelledby="ex-q-label">
                {(["high", "medium", "low"] as Quality[]).map((q) => (
                  <button key={q} className="seg-btn" aria-pressed={quality === q} onClick={() => setQuality(q)}>
                    {q[0].toUpperCase() + q.slice(1)}
                  </button>
                ))}
              </div>
              <small className="muted">{quality === "high" ? "Best picture, bigger file" : quality === "medium" ? "Good balance" : "Small file for quick sharing"}</small>
            </div>
          </div>

          {range && (
            <div className="hw-row">
              <Toggle label="Export only the in–out range" checked={onlyRange} onChange={setOnlyRange} />
              <small className="muted">{formatDuration(range.end - range.start)} marked on the timeline. Turn this off to export everything.</small>
            </div>
          )}
          <div className="hw-row">
            <Toggle label="Use GPU encoder" checked={hardware && hwPossible} onChange={setHardware} />
            <small className="muted">
              {hw === null ? "Checking your GPU…" : hwPossible ? `Available: ${hwForCodec.join(", ")}` : codec === "vp9" || codec === "prores" ? "Not available for this format" : "No working GPU encoder found; the CPU encoder will be used"}
            </small>
          </div>
          {pendingProxies > 0 && <p className="warn">{pendingProxies} file(s) are missing. Their clips will be skipped or fail the export.</p>}

          <footer className="dialog-foot">
            <button className="btn ghost" onClick={close}>
              Cancel
            </button>
            <button className="btn primary" onClick={start} disabled={duration === 0}>
              Choose location and export
            </button>
          </footer>
        </div>
      )}

      {phase.kind === "running" && (
        <div className="dialog-body">
          <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(phase.p.progress * 100)} aria-label="Export progress">
            <div className="progress-bar" style={{ width: `${phase.p.progress * 100}%` }} />
          </div>
          <p className="progress-text">
            <strong>{Math.round(phase.p.progress * 100)}%</strong>
            <span className="muted">
              {phase.p.speed > 0 ? `${phase.p.speed.toFixed(1)}× real time` : "Starting FFmpeg…"}
              {phase.p.etaSeconds != null && ` · about ${formatDuration(phase.p.etaSeconds)} left`}
            </span>
          </p>
          <footer className="dialog-foot">
            <button className="btn ghost" onClick={() => void api.cancelExport()}>
              Cancel export
            </button>
          </footer>
        </div>
      )}

      {phase.kind === "done" && (
        <div className="dialog-body">
          <p className="done-title">
            <span className="done-check" aria-hidden="true">
              <IconCheck />
            </span>
            Export finished in {formatDuration(phase.seconds)}
          </p>
          <p className="muted path">{phase.path}</p>
          <footer className="dialog-foot">
            <button className="btn ghost" onClick={() => setPhase({ kind: "setup" })}>
              Export again
            </button>
            <button
              className="btn"
              onClick={() => api.revealPath(phase.path).catch((e) => useStore.getState().toast("error", String(e)))}
            >
              <IconFolder /> Show in folder
            </button>
            <button className="btn primary" onClick={close}>
              Back to editing
            </button>
          </footer>
        </div>
      )}

      {phase.kind === "error" && (
        <div className="dialog-body">
          <p className="error-title">The export failed</p>
          <pre className="error-box">{phase.message}</pre>
          <footer className="dialog-foot">
            <button className="btn ghost" onClick={close}>
              Close
            </button>
            <button className="btn primary" onClick={() => setPhase({ kind: "setup" })}>
              Change settings
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}
