import { useEffect, useState } from "react";
import { stopRecording } from "../lib/effects";
import { formatDuration } from "../lib/time";
import { useStore } from "../store";
import { IconStop } from "./Icons";

/** What is going on right now: a recording, or work with its progress. Sits above the toasts. */
export function ActivityBar() {
  const recording = useStore((s) => s.recording);
  const job = useStore((s) => s.job);
  if (recording) return <Recording since={recording.since} level={recording.level} />;
  if (!job) return null;
  return (
    <div className="activity" role="status">
      <span className="activity-label">{job.label}</span>
      <span className="activity-value">{Math.round(job.progress * 100)}%</span>
      <div className="progress" role="progressbar" aria-label={job.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
        <div className="progress-bar" style={{ width: `${job.progress * 100}%` }} />
      </div>
      {job.cancel && (
        <button className="btn small ghost" onClick={job.cancel}>
          Cancel
        </button>
      )}
    </div>
  );
}

function Recording({ since, level }: { since: number; level: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, []);
  // -48 dB to 0 dB across the bar.
  const shown = Math.min(1, Math.max(0, 1 + (20 * Math.log10(Math.max(1e-5, level))) / 48));
  return (
    <div className="activity recording" role="status" aria-label="Recording voice-over">
      <span className="rec-dot" aria-hidden="true" />
      <span className="activity-label">{since ? "Recording" : "Starting the microphone…"}</span>
      <span className="activity-value">{formatDuration(since ? (performance.now() - since) / 1000 : 0)}</span>
      <div className="progress" aria-hidden="true">
        <div className={`progress-bar${level > 0.95 ? " hot" : ""}`} style={{ width: `${shown * 100}%` }} />
      </div>
      <button className="btn small primary" onClick={() => void stopRecording()} disabled={!since}>
        <IconStop /> Stop
      </button>
    </div>
  );
}
