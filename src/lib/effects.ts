/** Clip tools that need the desktop side: reversing, noise, loudness, LUTs, subtitles, voice-over, versions and updates. */
import { open, save } from "@tauri-apps/plugin-dialog";
import { api, isDesktop, onRecordLevel, onReverseProgress, onUpdateProgress } from "../api";
import { useStore } from "../store";
import type { Clip, DenoiseLevel, Media } from "../types";
import { importPaths, openProjectPath, saveNow } from "./actions";
import { parseCube, type UserLut } from "./look";
import { parseSubtitles, toSrt } from "./srt";
import { DEFAULT_TEXT, clipEnd, findClip, maxDuration } from "./timeline";

const store = () => useStore.getState();
const reason = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^Error: /, "");
const fail = (what: string) => (e: unknown) => store().toast("error", `${what}: ${reason(e)}`);

/* ---------------------------------------------------------------- reverse */

/** Plays a clip backwards, or turns a reversed one back. */
export async function reverseClip(id: string) {
  const s = store();
  const clip = findClip(s.project, id)?.clip;
  const m = clip?.mediaId ? s.media[clip.mediaId] : undefined;
  if (!clip || !m || clip.kind !== "video" || clip.freeze) return s.toast("info", "Only video clips can play backwards.");
  const span = clip.duration * clip.speed;
  const original = clip.reversed ? s.media[clip.reversed.mediaId] : undefined;
  if (clip.reversed && original && !original.missing) {
    const { inPoint, mediaId } = clip.reversed;
    s.update((p) => {
      const c = findClip(p, id)?.clip;
      if (!c) return;
      c.mediaId = mediaId;
      c.inPoint = Math.max(0, inPoint + m.duration - (clip.inPoint + span));
      if (c.ramp) c.ramp.reverse();
      delete c.reversed;
    });
    return;
  }
  if (s.job) return s.toast("info", "Another clip is still being worked on.");
  s.set({ job: { label: `Reversing ${m.name}`, progress: 0, cancel: () => void api.cancelReverse() } });
  const un = await onReverseProgress((progress) => {
    const job = store().job;
    if (job) store().set({ job: { ...job, progress } });
  });
  try {
    const start = clip.inPoint;
    const path = await api.reverseClip(m.path, start, span);
    const { media, errors } = await api.importMedia([path]);
    if (!media[0]) throw new Error(errors[0] ?? "the new file could not be read");
    store().addMedia(media);
    store().update((p) => {
      const c = findClip(p, id)?.clip;
      if (!c) return;
      // The clip may have been trimmed while its footage was being turned around.
      const covered = c.mediaId === clip.mediaId && c.inPoint >= start - 0.05 && c.inPoint + c.duration * c.speed <= start + span + 0.05;
      const from = covered ? Math.max(0, start + media[0].duration - (c.inPoint + c.duration * c.speed)) : 0;
      c.mediaId = media[0].id;
      c.inPoint = from;
      c.reversed = { mediaId: m.id, inPoint: start };
      if (c.ramp) c.ramp.reverse();
      c.duration = Math.min(c.duration, maxDuration(c, media[0]));
    });
  } catch (e) {
    if (!reason(e).includes("cancelled")) fail("Could not reverse the clip")(e);
  } finally {
    un();
    store().set({ job: null });
  }
}

/* ---------------------------------------------------------------- noise and loudness */

const cleaning = new Map<string, Promise<void>>();
const refused = new Set<string>();

function clean(m: Media, level: DenoiseLevel): Promise<void> {
  const key = `${m.id}|${level}`;
  let job = cleaning.get(key);
  if (!job) {
    job = api
      .denoiseAudio(m.path, level)
      .then((file) => {
        const cur = store().media[m.id];
        if (cur) store().patchMedia({ id: m.id, clean: { ...cur.clean, [level]: file } });
      })
      .catch((e) => {
        refused.add(key);
        fail(`Could not clean the sound of ${m.name}`)(e);
      })
      .finally(() => cleaning.delete(key));
    cleaning.set(key, job);
  }
  return job;
}

/** Everything the clips on the timeline still wait for: cleaned sound and LUT files. */
function pending(): Promise<unknown>[] {
  const s = store();
  const jobs: Promise<unknown>[] = [];
  for (const t of s.project.tracks)
    for (const c of t.clips) {
      const m = c.mediaId ? s.media[c.mediaId] : undefined;
      if (c.denoise && m?.hasAudio && !m.missing && !m.clean?.[c.denoise] && !refused.has(`${m.id}|${c.denoise}`)) jobs.push(clean(m, c.denoise));
      if (c.lut && !s.luts[c.lut.id] && !refused.has(c.lut.id)) jobs.push(loadLut(c.lut.id, c.lut.name));
    }
  return jobs;
}

/** Waits until the export would sound and look like the preview. */
export const effectsReady = () => Promise.all(pending());

/** Prepares what clips need as soon as they ask for it, also after opening a project. */
export function startEffects(): () => void {
  if (!isDesktop()) return () => {};
  return useStore.subscribe((s, prev) => {
    if (s.project !== prev.project || s.mediaOrder !== prev.mediaOrder) void pending();
  });
}

/** The level YouTube and most players turn videos to is -14; a little below leaves room for music. */
const TARGET_LUFS = -16;

/** Sets the volume of each clip so they all sound equally loud. */
export async function evenVolume(ids: string[]) {
  const s = store();
  const clips = ids
    .map((id) => findClip(s.project, id)?.clip)
    .filter((c): c is Clip => !!c && (c.kind === "video" || c.kind === "audio") && !c.freeze)
    .map((c) => ({ c, m: s.media[c.mediaId ?? ""] }))
    .filter(({ m }) => m?.hasAudio && !m.missing);
  if (!clips.length) return s.toast("info", "Select clips that have sound.");
  const volumes = new Map<string, number>();
  let silent = 0;
  await Promise.all(
    clips.map(async ({ c, m }) => {
      try {
        const l = await api.measureLoudness(m.path, c.inPoint, c.duration * c.speed);
        const db = Math.min(TARGET_LUFS - l.lufs, -1 - l.peak);
        volumes.set(c.id, Math.min(4, Math.max(0.05, 10 ** (db / 20))));
      } catch {
        silent++;
      }
    }),
  );
  if (volumes.size)
    store().update((p) => {
      for (const t of p.tracks) for (const c of t.clips) if (volumes.has(c.id)) c.volume = +volumes.get(c.id)!.toFixed(2);
    });
  if (!volumes.size) return store().toast("info", "There is no sound to measure in this part.");
  const [only] = volumes.values();
  store().toast("info", (volumes.size === 1 ? `Volume set to ${Math.round(only * 100)}%` : `${volumes.size} clips now sound equally loud`) + (silent ? `, ${silent} silent` : ""));
}

/* ---------------------------------------------------------------- LUTs */

function loadLut(id: string, name: string): Promise<void> {
  let job = cleaning.get(id);
  if (!job) {
    job = api
      .readLut(id)
      .then((text) => keepLut(id, parseCube(text)))
      .catch((e) => {
        refused.add(id);
        fail(`The LUT “${name}” could not be loaded`)(e);
      })
      .finally(() => cleaning.delete(id));
    cleaning.set(id, job);
  }
  return job;
}

const keepLut = (id: string, lut: UserLut) => store().set({ luts: { ...store().luts, [id]: lut } });

export async function refreshLuts() {
  if (isDesktop()) store().set({ lutFiles: await api.listLuts().catch(() => []) });
}

/** Adds a .cube file to the library and returns it. */
export async function addLut() {
  const path = await open({ title: "Add a LUT", filters: [{ name: "3D LUT", extensions: ["cube"] }] });
  if (!path || Array.isArray(path)) return null;
  try {
    // Read before it is kept, so a file that is no use never gets into the library.
    const lut = parseCube(await api.readTextFile(path));
    const file = await api.addLut(path);
    refused.delete(file.id);
    keepLut(file.id, lut);
    await refreshLuts();
    return file;
  } catch (e) {
    fail("This LUT cannot be used")(e);
    return null;
  }
}

/* ---------------------------------------------------------------- subtitles */

export async function importSubtitles() {
  const path = await open({ title: "Import subtitles", filters: [{ name: "Subtitles", extensions: ["srt", "vtt"] }] });
  if (!path || Array.isArray(path)) return;
  try {
    const cues = parseSubtitles(await api.readTextFile(path));
    if (!cues.length) return store().toast("error", "No subtitles were found in this file.");
    store().setCaptions(cues.map((c) => ({ ...c, words: [] })), { ...DEFAULT_TEXT, size: 60, stroke: 4 }, 0.36);
    store().toast("info", `Added ${cues.length} subtitles on their own track`);
  } catch (e) {
    fail("Could not open the subtitles")(e);
  }
}

export async function exportSubtitles() {
  const { project } = store();
  // Captions when there are any; otherwise every title counts.
  const captions = project.tracks.filter((t) => t.captions && t.clips.length);
  const cues = (captions.length ? captions : project.tracks.filter((t) => t.kind === "text" && !t.hidden)).flatMap((t) => t.clips).map((c) => ({ start: c.start, end: clipEnd(c), text: c.text?.content ?? "" }));
  const written = cues.filter((c) => c.text.trim());
  if (!written.length) return store().toast("info", "There is no text on the timeline to export.");
  const path = await save({ title: "Export subtitles", defaultPath: `${project.name.replace(/[\\/:*?"<>|]/g, "_")}.srt`, filters: [{ name: "SubRip", extensions: ["srt"] }] });
  if (!path) return;
  await api.writeSubtitles(path.toLowerCase().endsWith(".srt") ? path : `${path}.srt`, toSrt(written)).then(() => store().toast("info", `Saved ${written.length} subtitles`), fail("Could not save the subtitles"));
}

/* ---------------------------------------------------------------- voice-over */

let stopLevels: (() => void) | null = null;

/** Records from the microphone while the timeline plays from the playhead. */
export async function startRecording() {
  const s = store();
  if (s.recording) return;
  const from = s.time;
  s.set({ recording: { from, since: 0, level: 0 } });
  try {
    stopLevels = await onRecordLevel((level) => {
      const r = store().recording;
      if (r) store().set({ recording: { ...r, level } });
    });
    await api.startRecording();
    store().set({ recording: { from, since: performance.now(), level: 0 } });
    store().setPlaying(true);
  } catch (e) {
    stopLevels?.();
    store().set({ recording: null });
    fail("Could not record")(e);
  }
}

/** Stops and puts the recording on an audio track where it was started. */
export async function stopRecording() {
  const r = store().recording;
  if (!r?.since) return;
  store().setPlaying(false);
  stopLevels?.();
  store().set({ recording: null });
  try {
    const path = await api.stopRecording();
    await importPaths([path], { at: { trackId: null, start: r.from } });
  } catch (e) {
    fail("The recording was not kept")(e);
  }
}

/* ---------------------------------------------------------------- earlier versions */

/** Puts an earlier version of a project back, reopening it when it is the one on screen. */
export async function restoreVersion(path: string, saved: number): Promise<boolean> {
  const here = store().view === "editor" && store().filePath === path;
  try {
    if (here) await saveNow();
    await api.restoreBackup(path, saved);
    if (here) await openProjectPath(path);
    store().toast("info", "The earlier version is back. The one it replaced is in the list too.");
    return true;
  } catch (e) {
    fail("Could not bring this version back")(e);
    return false;
  }
}

/* ---------------------------------------------------------------- updates */

/** Looks for a new version quietly: being offline is not worth a message. */
export async function checkForUpdate() {
  const update = await api.checkUpdate().catch(() => null);
  if (update) store().set({ newVersion: update });
}

export async function installUpdate() {
  if (store().job) return;
  const update = store().newVersion;
  if (!update) return;
  if (store().dirty) await saveNow();
  store().set({ job: { label: `Downloading RexCut ${update.version}`, progress: 0 } });
  const un = await onUpdateProgress((progress) => store().set({ job: { label: `Downloading RexCut ${update.version}`, progress } }));
  try {
    await api.installUpdate();
  } catch (e) {
    // Copies put in place by a package manager cannot replace themselves.
    store().toast("error", `The update could not install itself (${reason(e)}). The download page is open in your browser.`);
    void api.openDownloadPage().catch(() => {});
  } finally {
    un();
    store().set({ job: null });
  }
}
