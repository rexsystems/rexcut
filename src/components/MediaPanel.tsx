import { useState, type CSSProperties, type ReactNode } from "react";
import { isDesktop } from "../api";
import { useStore } from "../store";
import { MEDIA_MIME, setMediaDrag } from "../lib/dnd";
import { pickAndImport, relinkMedia } from "../lib/actions";
import { formatBytes, formatDuration } from "../lib/time";
import { FILTERS, activeFilter, cssFilter } from "../lib/filters";
import { TRANSITION_DEFAULT, TRANSITIONS, findClip } from "../lib/timeline";
import type { Media, TextStyle, TransitionKind } from "../types";
import { FONT_STACKS } from "../engine/draw";
import { startRecording } from "../lib/effects";
import { CaptionsPanel } from "./CaptionsPanel";
import { ElementsPanel } from "./ElementsPanel";
import { IconCaptions, IconElements, IconFilm, IconFilter, IconImage, IconImport, IconMic, IconMusic, IconPlus, IconText, IconTransition, IconTrash } from "./Icons";

type Category = "media" | "audio" | "text" | "elements" | "captions" | "transitions" | "filters";

const CATEGORIES: { id: Category; label: string; icon: ReactNode }[] = [
  { id: "media", label: "Media", icon: <IconFilm /> },
  { id: "audio", label: "Audio", icon: <IconMusic /> },
  { id: "text", label: "Text", icon: <IconText /> },
  { id: "elements", label: "Elements", icon: <IconElements /> },
  { id: "captions", label: "Captions", icon: <IconCaptions /> },
  { id: "transitions", label: "Transitions", icon: <IconTransition /> },
  { id: "filters", label: "Filters", icon: <IconFilter /> },
];

const TEXT_PRESETS: { name: string; style: Partial<TextStyle> }[] = [
  { name: "Title", style: { content: "Title", size: 140, bold: true } },
  { name: "Subtitle", style: { content: "Subtitle line", size: 64, bold: false } },
  { name: "Caption", style: { content: "Caption", size: 56, bold: true, background: "rgba(0,0,0,0.6)" } },
  { name: "Outline", style: { content: "OUTLINE", size: 120, bold: true, color: "#ffd23f", stroke: 6, strokeColor: "#000000", font: "impact" } },
  { name: "Highlight", style: { content: "Highlight", size: 88, bold: true, color: "#111111", background: "#ffd23f" } },
  { name: "Typewriter", style: { content: "typewriter", size: 72, bold: false, font: "mono" } },
  { name: "Serif quote", style: { content: "A quiet line", size: 84, bold: false, italic: true, font: "serif" } },
  { name: "Ember label", style: { content: "NEW EPISODE", size: 60, bold: true, color: "#1c0b04", background: "#ff6b3d", font: "condensed" } },
];

export function MediaPanel() {
  const [cat, setCat] = useState<Category>("media");
  return (
    <section className="panel library" aria-label="Library">
      <div className="rail" role="tablist" aria-label="Library sections" aria-orientation="vertical">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            role="tab"
            id={`lib-tab-${c.id}`}
            aria-controls={`lib-panel-${c.id}`}
            aria-selected={cat === c.id}
            tabIndex={cat === c.id ? 0 : -1}
            className="rail-btn"
            onClick={() => setCat(c.id)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const i = CATEGORIES.findIndex((x) => x.id === cat);
              const next = CATEGORIES[(i + (e.key === "ArrowDown" ? 1 : CATEGORIES.length - 1)) % CATEGORIES.length];
              setCat(next.id);
              document.getElementById(`lib-tab-${next.id}`)?.focus();
            }}
          >
            {c.icon}
            <span>{c.label}</span>
          </button>
        ))}
      </div>
      <div className="library-body" role="tabpanel" id={`lib-panel-${cat}`} aria-labelledby={`lib-tab-${cat}`}>
        {cat === "media" && <MediaBin />}
        {cat === "audio" && <AudioBin />}
        {cat === "text" && <TextPresets />}
        {cat === "elements" && <ElementsPanel />}
        {cat === "captions" && <CaptionsPanel />}
        {cat === "transitions" && <Transitions />}
        {cat === "filters" && <Filters />}
      </div>
    </section>
  );
}

function PanelHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="lib-head">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

function ImportButton({ label }: { label: string }) {
  const ffmpegOk = useStore((s) => s.ffmpeg?.found !== false);
  const importing = useStore((s) => s.importing);
  return (
    <>
      <button className="import-btn" onClick={pickAndImport} disabled={!ffmpegOk}>
        <IconImport />
        <span>
          <strong>{label}</strong>
          <small>or drop files anywhere in the window</small>
        </span>
      </button>
      {importing > 0 && (
        <p className="status-line" role="status">
          <span className="spinner" aria-hidden="true" /> Reading {importing} file{importing > 1 ? "s" : ""}…
        </p>
      )}
    </>
  );
}

type MediaFilter = "all" | "video" | "image";

function MediaBin() {
  const order = useStore((s) => s.mediaOrder);
  const media = useStore((s) => s.media);
  const importing = useStore((s) => s.importing);
  const [kind, setKind] = useState<MediaFilter>("all");
  const visual = order.map((id) => media[id]).filter((m): m is Media => !!m && m.kind !== "audio");
  const shown = kind === "all" ? visual : visual.filter((m) => m.kind === kind);
  const counts = { all: visual.length, video: visual.filter((m) => m.kind === "video").length, image: visual.filter((m) => m.kind === "image").length };

  return (
    <div className="lib-scroll">
      <PanelHead title="Media" />
      <ImportButton label="Import media" />
      {visual.length > 0 && (
        <div className="chips" role="group" aria-label="Show">
          {(["all", "video", "image"] as const).map((k) => (
            <button key={k} className="chip" aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "all" ? "All" : k === "video" ? "Videos" : "Photos"} <span className="chip-count">{counts[k]}</span>
            </button>
          ))}
        </div>
      )}
      {visual.length === 0 && importing === 0 ? (
        <div className="empty">
          <p>No videos or photos yet.</p>
          <p className="muted">MP4, MOV, MKV, AVI, WebM, PNG, JPG, HEIC and anything else FFmpeg reads.</p>
        </div>
      ) : shown.length === 0 ? (
        <p className="muted empty">Nothing of this type in the library.</p>
      ) : (
        <ul className="media-grid">
          {shown.map((m) => (
            <MediaCard key={m.id} m={m} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Background for a small poster of a media file: the photo itself or the middle tile of the thumbnail strip. */
export function posterStyle(m: Media | undefined): CSSProperties {
  const st: CSSProperties = {};
  if (!m) return st;
  if (m.kind === "image" && m.previewUrl) {
    st.backgroundImage = `url("${m.previewUrl}")`;
    st.backgroundSize = "cover";
  } else if (m.thumbs) {
    const mid = Math.floor(m.thumbs.count / 2);
    st.backgroundImage = `url("${m.thumbs.url}")`;
    st.backgroundSize = `${m.thumbs.count * 100}% 100%`;
    st.backgroundPosition = `${m.thumbs.count > 1 ? (mid / (m.thumbs.count - 1)) * 100 : 0}% 0`;
  }
  return st;
}

function useMediaCard(m: Media) {
  const add = useStore((s) => s.addMediaToTimeline);
  const remove = useStore((s) => s.removeMedia);
  const used = useStore((s) => s.project.tracks.some((t) => t.clips.some((c) => c.mediaId === m.id)));
  const ready = !m.missing && !!m.previewUrl;
  const dragProps = {
    draggable: ready,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData(MEDIA_MIME, m.id);
      e.dataTransfer.effectAllowed = "copy";
      // The timeline reads this while dragging to draw a ghost the length of the clip.
      setMediaDrag(m.id);
    },
    onDragEnd: () => setMediaDrag(null),
  };
  return { add, remove, used, ready, dragProps };
}

function MediaStatus({ m }: { m: Media }) {
  if (m.missing) return <span className="media-badge error">File missing</span>;
  if (m.proxy === "failed") return <span className="media-badge error">Preview failed</span>;
  if (m.proxy === "pending")
    return (
      <span className="media-badge" role="status">
        Preparing preview {m.proxyProgress ? `${Math.round(m.proxyProgress * 100)}%` : ""}
      </span>
    );
  return null;
}

function MediaCard({ m }: { m: Media }) {
  const { add, remove, used, ready, dragProps } = useMediaCard(m);
  const info = [m.width ? `${m.width}×${m.height}` : "", m.size ? formatBytes(m.size) : ""].filter(Boolean).join(" · ");

  return (
    <li className={`media-card${m.missing ? " missing" : ""}`}>
      <div className="media-thumb" style={posterStyle(m)} {...dragProps} onDoubleClick={() => ready && add(m.id)} title={ready ? "Drag to the timeline, or double-click to add at the end" : m.path}>
        {!m.thumbs && !(m.kind === "image" && m.previewUrl) && <span className="media-kind">{m.kind === "image" ? <IconImage /> : <IconFilm />}</span>}
        {m.kind !== "image" && <span className="media-duration">{formatDuration(m.duration)}</span>}
        <MediaStatus m={m} />
        {used && <span className="media-used">On timeline</span>}
        {m.missing && (
          <button className="btn small relink" onClick={() => void relinkMedia(m.id)} title={`Was at ${m.path}`}>
            Find file…
          </button>
        )}
        <div className="media-actions">
          <button className="icon-btn small solid" onClick={() => add(m.id)} disabled={!ready} aria-label={`Add ${m.name} to timeline`} title="Add to timeline">
            <IconPlus />
          </button>
          <button className="icon-btn small solid danger" onClick={() => remove(m.id)} aria-label={`Remove ${m.name} from library`} title="Remove from library">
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

function AudioBin() {
  const order = useStore((s) => s.mediaOrder);
  const media = useStore((s) => s.media);
  const importing = useStore((s) => s.importing);
  const list = order.map((id) => media[id]).filter((m): m is Media => !!m && m.kind === "audio");
  return (
    <div className="lib-scroll">
      <PanelHead title="Audio" />
      <ImportButton label="Import music or sound" />
      <VoiceButton />
      {list.length === 0 && importing === 0 ? (
        <div className="empty">
          <p>No audio yet.</p>
          <p className="muted">MP3, WAV, FLAC, AAC, OGG, M4A. To use the sound of a video separately, right-click its clip and choose Detach audio.</p>
        </div>
      ) : (
        <ul className="audio-list">
          {list.map((m) => (
            <AudioRow key={m.id} m={m} />
          ))}
        </ul>
      )}
    </div>
  );
}

function VoiceButton() {
  const busy = useStore((s) => !!s.recording);
  return (
    <button className="btn voice-btn" onClick={() => void startRecording()} disabled={busy || !isDesktop()} title="Records your microphone while the timeline plays from the playhead. Wear headphones, so the video is not recorded too.">
      <IconMic /> Record a voice-over
    </button>
  );
}

function AudioRow({ m }: { m: Media }) {
  const { add, remove, used, ready, dragProps } = useMediaCard(m);
  return (
    <li className={`audio-row${m.missing ? " missing" : ""}`} {...dragProps} onDoubleClick={() => ready && add(m.id)} title={ready ? "Drag to the timeline, or double-click to add at the playhead" : m.path}>
      <span className="audio-icon" aria-hidden="true">
        <IconMusic />
      </span>
      <span className="audio-text">
        <span className="media-name">{m.name}</span>
        <span className="muted small">
          {m.missing ? "File missing" : formatDuration(m.duration)}
          {used && " · on timeline"}
        </span>
      </span>
      {m.missing && (
        <button className="btn small" onClick={() => void relinkMedia(m.id)} title={`Was at ${m.path}`}>
          Find file…
        </button>
      )}
      <button className="icon-btn small" onClick={() => add(m.id)} disabled={!ready} aria-label={`Add ${m.name} to timeline`} title="Add at the playhead">
        <IconPlus />
      </button>
      <button className="icon-btn small danger" onClick={() => remove(m.id)} aria-label={`Remove ${m.name} from library`} title="Remove from library">
        <IconTrash />
      </button>
    </li>
  );
}

function sampleStyle(st: Partial<TextStyle>): CSSProperties {
  return {
    fontFamily: FONT_STACKS[st.font ?? "system-ui"],
    fontWeight: st.bold ? 700 : 500,
    fontStyle: st.italic ? "italic" : undefined,
    color: st.color ?? "#fff",
    background: st.background ?? "transparent",
    padding: st.background ? "1px 6px" : undefined,
    borderRadius: 3,
    WebkitTextStroke: st.stroke ? `1px ${st.strokeColor}` : undefined,
    paintOrder: "stroke fill",
  };
}

function TextPresets() {
  const addText = useStore((s) => s.addText);
  const mine = useStore((s) => s.textPresets);
  const remove = useStore((s) => s.deleteTextPreset);
  return (
    <div className="lib-scroll">
      <PanelHead title="Text" />
      <p className="muted small lib-hint">Click a style to add it at the playhead. Change the words on the right.</p>

      <h3 className="lib-sub">My styles</h3>
      {mine.length === 0 ? (
        <p className="muted small lib-hint my-styles-empty">
          Style a text the way you like, then press <b>Save style</b> in its Text tab. Your styles show up here in every project.
        </p>
      ) : (
        <ul className="text-presets">
          {mine.map((p) => (
            <li key={p.id} className="my-style">
              <button className="text-preset" onClick={() => addText({ ...p.style, content: p.sample })} aria-label={`Add ${p.name} text`} title={`Add “${p.name}” at the playhead`}>
                <span className="text-preset-sample">
                  <span style={sampleStyle(p.style)}>{p.sample.split("\n")[0].slice(0, 18) || "Aa"}</span>
                </span>
                <span className="text-preset-name">{p.name}</span>
              </button>
              <button className="icon-btn small solid danger my-style-del" onClick={() => remove(p.id)} aria-label={`Delete style ${p.name}`} title="Delete this style">
                <IconTrash />
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3 className="lib-sub">Built in</h3>
      <ul className="text-presets">
        {TEXT_PRESETS.map((p) => (
          <li key={p.name}>
            <button className="text-preset" onClick={() => addText(p.style)} aria-label={`Add ${p.name} text`}>
              <span className="text-preset-sample">
                <span style={sampleStyle(p.style)}>{p.style.content}</span>
              </span>
              <span className="text-preset-name">{p.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Transitions() {
  const project = useStore((s) => s.project);
  const selection = useStore((s) => s.selection);
  const setTransition = useStore((s) => s.setTransition);
  const atPlayhead = useStore((s) => s.transitionAtPlayhead);
  const allCuts = useStore((s) => s.transitionAllCuts);
  const [note, setNote] = useState("");
  const main = project.tracks.find((t) => t.main);
  const cuts = Math.max(0, (main?.clips.length ?? 0) - 1);
  // A selected main-track clip after a cut takes the transition; otherwise the cut nearest the playhead does.
  const target = selection.length === 1 && main ? main.clips.findIndex((c, i) => i > 0 && c.id === selection[0]) : -1;
  const current = target > 0 ? main!.clips[target].transition?.kind : undefined;

  const apply = (kind: TransitionKind) => {
    const tr = { kind, duration: TRANSITION_DEFAULT };
    if (target > 0) setTransition(main!.clips[target].id, { ...tr, duration: main!.clips[target].transition?.duration ?? tr.duration });
    else if (!atPlayhead(tr)) return setNote("Put at least two clips on the main track first.");
    setNote("");
    window.dispatchEvent(new Event("rexcut:edit-transition"));
  };

  return (
    <div className="lib-scroll">
      <PanelHead title="Transitions" />
      <p className="muted small lib-hint">
        {cuts === 0 ? "Transitions go between two clips on the main track." : target > 0 ? "Applies to the cut before the selected clip." : "Applies to the cut nearest the playhead. Select a clip to choose the cut before it."}
      </p>
      <ul className="filter-grid">
        {TRANSITIONS.map((t) => (
          <li key={t.kind}>
            <button className="filter-card" aria-pressed={current === t.kind} disabled={cuts === 0} onClick={() => apply(t.kind)}>
              <span className={`transition-thumb tt-${t.kind}`} aria-hidden="true">
                <span />
              </span>
              <span className="filter-name">{t.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {note && <p className="muted small lib-hint">{note}</p>}
      {cuts > 0 && (
        <button className="btn small" onClick={() => allCuts(null)}>
          Remove all transitions
        </button>
      )}
    </div>
  );
}

function Filters() {
  const selection = useStore((s) => s.selection);
  const project = useStore((s) => s.project);
  const targets = selection.map((id) => findClip(project, id)?.clip).filter((c) => c && (c.kind === "video" || c.kind === "image"));
  const first = targets[0];
  const media = useStore((s) => (first?.mediaId ? s.media[first.mediaId] : undefined));
  const update = useStore((s) => s.update);
  const current = first ? activeFilter(first) : undefined;
  const ids = new Set(targets.map((c) => c!.id));
  const sample = posterStyle(media);
  const hasPoster = !!sample.backgroundImage;

  return (
    <div className="lib-scroll">
      <PanelHead title="Filters" />
      <p className="muted small lib-hint">
        {targets.length === 0 ? "Select a video or photo clip on the timeline, then pick a filter." : targets.length === 1 ? "Applies to the selected clip. Fine-tune it under Color on the right." : `Applies to the ${targets.length} selected clips.`}
      </p>
      <ul className="filter-grid">
        {FILTERS.map((f) => (
          <li key={f.id}>
            <button
              className="filter-card"
              aria-pressed={current?.id === f.id}
              disabled={targets.length === 0}
              onClick={() =>
                update((p) => {
                  for (const t of p.tracks)
                    for (const c of t.clips)
                      if (ids.has(c.id)) {
                        c.brightness = f.brightness;
                        c.contrast = f.contrast;
                        c.saturation = f.saturation;
                      }
                })
              }
            >
              <span className={`filter-thumb${hasPoster ? "" : " sample"}`} style={{ ...sample, filter: cssFilter(f) }} aria-hidden="true" />
              <span className="filter-name">{f.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
