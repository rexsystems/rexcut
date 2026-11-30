import { useState } from "react";
import { useStore } from "../store";
import { pickAndImport } from "../lib/actions";
import { formatBytes, formatDuration } from "../lib/time";
import type { Media, TextStyle } from "../types";
import { FONT_STACKS } from "../engine/draw";
import { IconFilm, IconImage, IconImport, IconMusic, IconPlus, IconText, IconTrash } from "./Icons";

type Tab = "media" | "text";

const TEXT_PRESETS: { name: string; style: Partial<TextStyle> }[] = [
  { name: "Title", style: { content: "Title", size: 140, bold: true } },
  { name: "Subtitle", style: { content: "Subtitle line", size: 64, bold: false } },
  { name: "Caption", style: { content: "Caption", size: 56, bold: true, background: "rgba(0,0,0,0.6)" } },
  { name: "Outline", style: { content: "OUTLINE", size: 120, bold: true, color: "#ffd23f", stroke: 6, strokeColor: "#000000", font: "impact" } },
  { name: "Highlight", style: { content: "Highlight", size: 88, bold: true, color: "#111111", background: "#ffd23f" } },
  { name: "Typewriter", style: { content: "typewriter", size: 72, bold: false, font: "mono" } },
];

export function MediaPanel() {
  const [tab, setTab] = useState<Tab>("media");
  return (
    <section className="panel media-panel" aria-label="Library">
      <div className="tabs" role="tablist" aria-label="Library sections">
        <button role="tab" aria-selected={tab === "media"} className="tab" onClick={() => setTab("media")}>
          <IconFilm /> Media
        </button>
        <button role="tab" aria-selected={tab === "text"} className="tab" onClick={() => setTab("text")}>
          <IconText /> Text
        </button>
      </div>
      {tab === "media" ? <MediaBin /> : <TextPresets />}
    </section>
  );
}

function MediaBin() {
  const order = useStore((s) => s.mediaOrder);
  const media = useStore((s) => s.media);
  const importing = useStore((s) => s.importing);
  const ffmpegOk = useStore((s) => s.ffmpeg?.found !== false);

  return (
    <div className="panel-body" role="tabpanel">
      <button className="import-btn" onClick={pickAndImport} disabled={!ffmpegOk}>
        <IconImport />
        <span>
          <strong>Import</strong>
          <small>or drop files anywhere</small>
        </span>
      </button>

      {importing > 0 && (
        <p className="status-line" role="status">
          <span className="spinner" aria-hidden="true" /> Reading {importing} file{importing > 1 ? "s" : ""}…
        </p>
      )}

      {order.length === 0 && importing === 0 ? (
        <div className="empty">
          <p>No media yet.</p>
          <p className="muted">Video, audio and images in any format FFmpeg reads: MP4, MOV, MKV, AVI, WebM, MP3, WAV, FLAC, PNG, HEIC and more.</p>
        </div>
      ) : (
        <ul className="media-grid">
          {order.map((id) => media[id] && <MediaCard key={id} m={media[id]} />)}
        </ul>
      )}
    </div>
  );
}

function MediaCard({ m }: { m: Media }) {
  const add = useStore((s) => s.addMediaToTimeline);
  const remove = useStore((s) => s.removeMedia);
  const used = useStore((s) => s.project.tracks.some((t) => t.clips.some((c) => c.mediaId === m.id)));
  const ready = !m.missing && !!m.previewUrl;

  const thumbStyle: React.CSSProperties = {};
  if (m.kind === "image" && m.previewUrl) {
    thumbStyle.backgroundImage = `url("${m.previewUrl}")`;
    thumbStyle.backgroundSize = "cover";
  } else if (m.thumbs) {
    // Middle tile of the thumbnail strip, scaled to cover the card.
    const mid = Math.floor(m.thumbs.count / 2);
    thumbStyle.backgroundImage = `url("${m.thumbs.url}")`;
    thumbStyle.backgroundSize = `${m.thumbs.count * 100}% 100%`;
    thumbStyle.backgroundPosition = `${m.thumbs.count > 1 ? (mid / (m.thumbs.count - 1)) * 100 : 0}% 0`;
  }

  const kindIcon = m.kind === "audio" ? <IconMusic /> : m.kind === "image" ? <IconImage /> : <IconFilm />;
  const info = [m.kind === "image" ? `${m.width}×${m.height}` : formatDuration(m.duration), m.size ? formatBytes(m.size) : ""].filter(Boolean).join(" · ");

  return (
    <li className={`media-card${m.missing ? " missing" : ""}`}>
      <div
        className="media-thumb"
        style={thumbStyle}
        draggable={ready}
        onDragStart={(e) => {
          e.dataTransfer.setData("application/x-rexcut-media", m.id);
          e.dataTransfer.effectAllowed = "copy";
        }}
        onDoubleClick={() => ready && add(m.id)}
        title={ready ? "Drag to the timeline, or double-click to append" : m.path}
      >
        {!m.thumbs && m.kind !== "image" && <span className="media-kind">{kindIcon}</span>}
        {m.kind !== "image" && <span className="media-duration">{formatDuration(m.duration)}</span>}
        {m.proxy === "pending" && (
          <span className="media-badge" role="status">
            Preparing preview {m.proxyProgress ? `${Math.round(m.proxyProgress * 100)}%` : ""}
          </span>
        )}
        {m.proxy === "failed" && <span className="media-badge error">Preview failed</span>}
        {m.missing && <span className="media-badge error">File missing</span>}
        {used && <span className="media-used" title="Used on the timeline" />}
        <div className="media-actions">
          <button className="icon-btn small solid" onClick={() => add(m.id)} disabled={!ready} aria-label={`Add ${m.name} to timeline`} title="Add to timeline">
            <IconPlus />
          </button>
          <button className="icon-btn small solid" onClick={() => remove(m.id)} aria-label={`Remove ${m.name} from library`} title="Remove from library">
            <IconTrash />
          </button>
        </div>
      </div>
      <div className="media-meta">
        <span className="media-name" title={m.path}>
          {m.name}
        </span>
        <span className="muted">{m.missing ? m.path : info}</span>
      </div>
    </li>
  );
}

function TextPresets() {
  const addText = useStore((s) => s.addText);
  return (
    <div className="panel-body" role="tabpanel">
      <p className="muted small">Added at the playhead. Edit the words and style in the panel on the right.</p>
      <ul className="text-presets">
        {TEXT_PRESETS.map((p) => (
          <li key={p.name}>
            <button className="text-preset" onClick={() => addText(p.style)} aria-label={`Add ${p.name} text`}>
              <span className="text-preset-sample">
                <span
                  style={{
                    fontFamily: FONT_STACKS[p.style.font ?? "system-ui"],
                    fontWeight: p.style.bold ? 700 : 500,
                    color: p.style.color ?? "#fff",
                    background: p.style.background ?? "transparent",
                    padding: p.style.background ? "1px 6px" : undefined,
                    borderRadius: 3,
                    WebkitTextStroke: p.style.stroke ? `1px ${p.style.strokeColor === "#000000" ? "#000" : p.style.strokeColor}` : undefined,
                    paintOrder: "stroke fill",
                  }}
                >
                  {p.style.content}
                </span>
              </span>
              <span className="text-preset-name">{p.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
