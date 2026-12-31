import { useEffect, useState } from "react";
import { useStore } from "../store";
import { api, isDesktop, onCaptionProgress, type CaptionModel, type CaptionModelId, type CaptionProgress } from "../api";
import { audioClips } from "../engine/export";
import { exportSubtitles, importSubtitles } from "../lib/effects";
import { projectDuration } from "../lib/timeline";
import type { TextAnim, TextStyle } from "../types";
import { Toggle } from "./Controls";
import { Select } from "./Select";
import { TextAnimFields } from "./TextAnimFields";

const LANGUAGES: [string, string][] = [
  ["auto", "Detect automatically"],
  ["en", "English"],
  ["ro", "Romanian"],
  ["es", "Spanish"],
  ["fr", "French"],
  ["de", "German"],
  ["it", "Italian"],
  ["pt", "Portuguese"],
  ["nl", "Dutch"],
  ["pl", "Polish"],
  ["uk", "Ukrainian"],
  ["ru", "Russian"],
  ["tr", "Turkish"],
  ["ar", "Arabic"],
  ["hi", "Hindi"],
  ["ja", "Japanese"],
  ["ko", "Korean"],
  ["zh", "Chinese"],
];

const ACCURACY: { id: CaptionModelId; label: string; note: string }[] = [
  { id: "tiny", label: "Fast", note: "Quickest, fine for clear speech" },
  { id: "base", label: "Balanced", note: "Good for most videos" },
  { id: "small", label: "Accurate", note: "Best for accents and noisy audio, slower" },
];

const LENGTHS = [
  { id: "word", label: "One word", maxWords: 1, maxSeconds: 1.2 },
  { id: "short", label: "Short lines", maxWords: 4, maxSeconds: 2.5 },
  { id: "long", label: "Sentences", maxWords: 9, maxSeconds: 4.5 },
] as const;

export const CAPTION_STYLES: { id: string; name: string; style: Partial<TextStyle> }[] = [
  { id: "clean", name: "Clean", style: { size: 72, bold: true, italic: false, font: "system-ui", color: "#ffffff", stroke: 5, strokeColor: "#000000", background: null, align: "center" } },
  { id: "boxed", name: "Boxed", style: { size: 64, bold: true, italic: false, font: "system-ui", color: "#ffffff", stroke: 0, strokeColor: "#000000", background: "rgba(0,0,0,0.62)", align: "center" } },
  { id: "punch", name: "Punch", style: { size: 92, bold: true, italic: false, font: "impact", color: "#ffd23f", stroke: 7, strokeColor: "#000000", background: null, align: "center" } },
  { id: "soft", name: "Soft", style: { size: 60, bold: false, italic: false, font: "rounded", color: "#ffffff", stroke: 3, strokeColor: "#1b1b1f", background: null, align: "center" } },
];

/** Vertical places for captions, as the clip's y offset from the canvas centre. */
const PLACES = [
  { id: "top", label: "Top", y: -0.36 },
  { id: "middle", label: "Middle", y: 0 },
  { id: "lower", label: "Lower", y: 0.2 },
  { id: "bottom", label: "Bottom", y: 0.36 },
] as const;

type Phase = { kind: "idle" } | { kind: "consent"; model: CaptionModel } | { kind: "working"; p: CaptionProgress } | { kind: "error"; message: string };

export function CaptionsPanel() {
  const project = useStore((s) => s.project);
  const media = useStore((s) => s.media);
  const captionCount = useStore((s) => s.project.tracks.filter((t) => t.captions).reduce((n, t) => n + t.clips.length, 0));
  const textPresets = useStore((s) => s.textPresets);
  const { setCaptions, restyleCaptions, removeCaptions, toast } = useStore.getState();

  const portrait = project.height > project.width;
  const [models, setModels] = useState<CaptionModel[]>([]);
  const [language, setLanguage] = useState("auto");
  const [translate, setTranslate] = useState(false);
  const [accuracy, setAccuracy] = useState<CaptionModelId>("base");
  const [length, setLength] = useState<(typeof LENGTHS)[number]["id"]>(portrait ? "short" : "long");
  const [styleId, setStyleId] = useState("clean");
  const [place, setPlace] = useState<(typeof PLACES)[number]["id"]>(portrait ? "lower" : "bottom");
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  // Captions highlight each word as it is spoken unless you choose otherwise.
  const [anim, setAnim] = useState<TextAnim | undefined>({ words: "highlight", pop: true });

  useEffect(() => {
    api.captionModels().then(setModels, () => setModels([]));
    const un = onCaptionProgress((p) => setPhase((ph) => (ph.kind === "working" ? { kind: "working", p } : ph)));
    return () => void un.then((f) => f());
  }, []);

  const styles = [...CAPTION_STYLES, ...textPresets.map((p) => ({ id: p.id, name: p.name, style: p.style as Partial<TextStyle> }))];
  const style = styles.find((s) => s.id === styleId)?.style ?? CAPTION_STYLES[0].style;
  const y = PLACES.find((p) => p.id === place)!.y;
  const audio = audioClips(project, media);
  const model = models.find((m) => m.id === accuracy);

  const transcribe = async () => {
    const len = LENGTHS.find((l) => l.id === length)!;
    setPhase({ kind: "working", p: { phase: "transcribe", progress: 0 } });
    const lines = await api.transcribeCaptions({ audio, duration: projectDuration(project), model: accuracy, language, translate, maxWords: len.maxWords, maxSeconds: len.maxSeconds });
    if (lines.length === 0) {
      setPhase({ kind: "error", message: "No speech was found in the timeline's sound." });
      return;
    }
    setCaptions(lines, { ...style, anim }, y);
    setPhase({ kind: "idle" });
    toast("info", `Added ${lines.length} captions on their own track. Click one to change its words.`);
  };

  const run = async (download: boolean) => {
    try {
      if (download) {
        setPhase({ kind: "working", p: { phase: "download", progress: 0 } });
        await api.downloadCaptionModel(accuracy);
        setModels(await api.captionModels());
      }
      await transcribe();
    } catch (e) {
      const message = String(e);
      setPhase(message.includes("cancelled") ? { kind: "idle" } : { kind: "error", message });
    }
  };

  const start = () => {
    if (!model) return;
    if (!model.downloaded) setPhase({ kind: "consent", model });
    else void run(false);
  };

  if (!isDesktop()) {
    return (
      <div className="lib-scroll">
        <div className="lib-head">
          <h2>Captions</h2>
        </div>
        <p className="muted">Auto captions need the RexCut desktop app.</p>
      </div>
    );
  }

  return (
    <div className="lib-scroll captions-panel">
      <div className="lib-head">
        <h2>Captions</h2>
      </div>
      <p className="muted small lib-hint">RexCut listens to your timeline and writes timed captions. It all runs on this computer.</p>

      {phase.kind === "consent" ? (
        <div className="consent-card" role="group" aria-label="Download the speech model">
          <p>
            <b>One-time download</b>
          </p>
          <p className="small">
            To make captions offline, RexCut needs a speech model ({phase.model.sizeMb} MB) from Hugging Face. It is saved on this computer and your audio never leaves it.
          </p>
          <div className="consent-actions">
            <button className="btn small primary" onClick={() => void run(true)}>
              Download and make captions
            </button>
            <button className="btn small ghost" onClick={() => setPhase({ kind: "idle" })}>
              Not now
            </button>
          </div>
        </div>
      ) : phase.kind === "working" ? (
        <div className="caption-progress" role="status">
          <p className="small">{phase.p.phase === "download" ? "Downloading the speech model…" : "Listening and writing captions…"}</p>
          <div className="progress" aria-hidden="true">
            <div className="progress-bar" style={{ width: `${Math.round(phase.p.progress * 100)}%` }} />
          </div>
          <div className="consent-actions">
            <span className="small muted">{Math.round(phase.p.progress * 100)}%</span>
            <button className="btn small ghost" onClick={() => void api.cancelCaptions()}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="field">
            <label htmlFor="cap-lang">Spoken language</label>
            <Select id="cap-lang" value={language} options={LANGUAGES.map(([value, label]) => ({ value, label }))} searchLabel="Find a language" onChange={setLanguage} />
          </div>
          <Toggle label="Write the captions in English" checked={translate} onChange={setTranslate} />

          <h3 className="lib-sub">Accuracy</h3>
          <div className="chips" role="group" aria-label="Accuracy">
            {ACCURACY.map((a) => {
              const m = models.find((x) => x.id === a.id);
              return (
                <button key={a.id} className="chip" aria-pressed={accuracy === a.id} onClick={() => setAccuracy(a.id)} title={`${a.note}${m && !m.downloaded ? ` · ${m.sizeMb} MB download` : ""}`}>
                  {a.label}
                </button>
              );
            })}
          </div>

          <h3 className="lib-sub">Line length</h3>
          <div className="chips" role="group" aria-label="Line length">
            {LENGTHS.map((l) => (
              <button key={l.id} className="chip" aria-pressed={length === l.id} onClick={() => setLength(l.id)}>
                {l.label}
              </button>
            ))}
          </div>

          <StyleAndPlace styles={styles} styleId={styleId} place={place} onStyle={setStyleId} onPlace={setPlace} />
          <TextAnimFields value={anim} onChange={setAnim} heading={(h) => <h3 className="lib-sub">{h}</h3>} />

          {phase.kind === "error" && (
            <p className="warn" role="alert">
              {phase.message}
            </p>
          )}
          <button className="btn primary make-captions" onClick={start} disabled={!model || audio.length === 0}>
            {captionCount > 0 ? "Make captions again" : "Make captions"}
          </button>
          {audio.length === 0 && <p className="muted small">Add a video or audio clip with sound first.</p>}
          {captionCount > 0 && <p className="muted small">Making them again replaces the {captionCount} captions on the timeline.</p>}
        </>
      )}

      {phase.kind !== "working" && (
        <section className="caption-edit">
          <h3 className="lib-sub">Subtitle files</h3>
          <div className="multi-actions caption-files">
            <button className="btn small" onClick={() => void importSubtitles()} disabled={!isDesktop()} title="Add subtitles from an .srt or .vtt file">
              Import .srt
            </button>
            <button className="btn small" onClick={() => void exportSubtitles()} disabled={!isDesktop()} title="Save the captions for YouTube and other players">
              Export .srt
            </button>
          </div>
        </section>
      )}

      {captionCount > 0 && phase.kind !== "working" && (
        <section className="caption-edit">
          <h3 className="lib-sub">Change all {captionCount} captions</h3>
          <StyleAndPlace
            styles={styles}
            styleId={styleId}
            place={place}
            onStyle={(id) => {
              setStyleId(id);
              restyleCaptions({ style: styles.find((s) => s.id === id)?.style });
            }}
            onPlace={(id) => {
              setPlace(id);
              restyleCaptions({ y: PLACES.find((p) => p.id === id)!.y });
            }}
          />
          <TextAnimFields
            value={anim}
            heading={(h) => <h3 className="lib-sub">{h}</h3>}
            onChange={(a) => {
              setAnim(a);
              restyleCaptions({ style: { anim: a } });
            }}
          />
          <button className="btn small ghost" onClick={removeCaptions}>
            Remove captions
          </button>
        </section>
      )}
    </div>
  );
}

function StyleAndPlace({ styles, styleId, place, onStyle, onPlace }: { styles: { id: string; name: string }[]; styleId: string; place: string; onStyle: (id: string) => void; onPlace: (id: (typeof PLACES)[number]["id"]) => void }) {
  return (
    <>
      <h3 className="lib-sub">Look</h3>
      <div className="chips" role="group" aria-label="Caption look">
        {styles.map((s) => (
          <button key={s.id} className="chip" aria-pressed={styleId === s.id} onClick={() => onStyle(s.id)}>
            {s.name}
          </button>
        ))}
      </div>
      <h3 className="lib-sub">Place</h3>
      <div className="chips" role="group" aria-label="Caption place">
        {PLACES.map((p) => (
          <button key={p.id} className="chip" aria-pressed={place === p.id} onClick={() => onPlace(p.id)}>
            {p.label}
          </button>
        ))}
      </div>
    </>
  );
}
