import { open } from "@tauri-apps/plugin-dialog";
import { MEDIA_EXTENSIONS, api, isDesktop } from "../api";
import { useStore } from "../store";
import type { Media, Project, SavedProject } from "../types";
import { ASPECT_PRESETS, newProject } from "./timeline";

const store = () => useStore.getState();

function mediaFiles(paths: string[]) {
  return paths.filter((p) => {
    const ext = p.split(".").pop()?.toLowerCase() ?? "";
    return MEDIA_EXTENSIONS.includes(ext) || !p.includes(".");
  });
}

/**
 * Imports files into the library. With `toTimeline`, they are also placed on the timeline in order;
 * with `at`, they are placed one after another from that time, on that track when they fit it.
 */
export async function importPaths(paths: string[], opts?: { toTimeline?: boolean; at?: { trackId: string | null; start: number } }): Promise<Media[]> {
  const files = mediaFiles(paths);
  if (files.length === 0) {
    if (paths.length) store().toast("error", "None of those files look like video, audio or images.");
    return [];
  }
  store().set({ importing: store().importing + files.length });
  try {
    const res = await api.importMedia(files);
    store().addMedia(res.media);
    for (const e of res.errors) store().toast("error", `Could not import ${e}`);
    if (opts?.at) store().placeMedia(res.media.map((m) => m.id), opts.at);
    else if (opts?.toTimeline) store().appendMedia(res.media.map((m) => m.id));
    else if (res.media.length) store().toast("info", res.media.length === 1 ? `Imported ${res.media[0].name}` : `Imported ${res.media.length} files`);
    return res.media;
  } catch (e) {
    store().toast("error", `Import failed: ${String(e)}`);
    return [];
  } finally {
    store().set({ importing: Math.max(0, store().importing - files.length) });
  }
}

/** The preset whose shape is closest to the picture, so a phone video starts as 9:16. */
export function presetFor(width: number, height: number) {
  if (!width || !height) return ASPECT_PRESETS[0];
  const r = Math.log(width / height);
  return ASPECT_PRESETS.reduce((best, a) => (Math.abs(Math.log(a.w / a.h) - r) < Math.abs(Math.log(best.w / best.h) - r) ? a : best));
}

/** Files dropped on the home screen: a new project shaped like the first video, with everything on the timeline. */
export async function quickStart(paths: string[]) {
  const files = mediaFiles(paths);
  if (files.length === 0) {
    store().toast("error", "None of those files look like video, audio or images.");
    return;
  }
  if (!isDesktop()) return store().toast("error", "Importing needs the RexCut desktop app.");
  store().set({ importing: files.length });
  try {
    const res = await api.importMedia(files);
    for (const e of res.errors) store().toast("error", `Could not import ${e}`);
    if (res.media.length === 0) return;
    const first = res.media.find((m) => m.kind === "video") ?? res.media.find((m) => m.kind === "image") ?? res.media[0];
    const shape = presetFor(first.width, first.height);
    const name = first.name.replace(/\.[^.]+$/, "");
    await createProject(name, shape.w, shape.h);
    store().addMedia(res.media);
    store().appendMedia(res.media.map((m) => m.id));
    store().set({ selection: [] });
  } catch (e) {
    store().toast("error", `Could not start the project: ${String(e)}`);
  } finally {
    store().set({ importing: 0 });
  }
}

/** Points every clip that used a missing file at a file the user picks instead. */
export async function relinkMedia(oldId: string) {
  if (!isDesktop()) return;
  const old = store().media[oldId];
  const picked = await open({
    multiple: false,
    title: old ? `Find ${old.name}` : "Find the file",
    filters: [
      { name: "Media", extensions: MEDIA_EXTENSIONS },
      { name: "All files", extensions: ["*"] },
    ],
  });
  if (!picked || Array.isArray(picked)) return;
  try {
    const res = await api.importMedia([picked]);
    const m = res.media[0];
    if (!m) {
      store().toast("error", `Could not read that file${res.errors[0] ? `: ${res.errors[0]}` : ""}`);
      return;
    }
    store().addMedia([m]);
    if (m.id !== oldId) {
      store().update((p) => {
        for (const t of p.tracks) for (const c of t.clips) if (c.mediaId === oldId) c.mediaId = m.id;
      });
      const media = { ...store().media };
      delete media[oldId];
      // Keep the library order: the new file takes the old one's place.
      const order = store()
        .mediaOrder.map((id) => (id === oldId ? m.id : id))
        .filter((id, i, a) => a.indexOf(id) === i);
      store().set({ media, mediaOrder: order });
    }
    store().toast("info", `Relinked to ${m.name}`);
  } catch (e) {
    store().toast("error", `Could not relink: ${String(e)}`);
  }
}

export async function pickAndImport() {
  if (!isDesktop()) return store().toast("error", "Importing needs the RexCut desktop app.");
  const picked = await open({
    multiple: true,
    title: "Import media",
    filters: [
      { name: "Media", extensions: MEDIA_EXTENSIONS },
      { name: "All files", extensions: ["*"] },
    ],
  });
  if (!picked) return;
  await importPaths(Array.isArray(picked) ? picked : [picked]);
}

function serialize(): string {
  const s = store();
  const data: SavedProject = {
    format: "rexcut",
    version: 1,
    project: s.project,
    // Every imported file, not only the used ones, so the media library survives a reload.
    media: s.mediaOrder.map((id) => s.media[id]).filter((m) => m && !m.missing).map((m) => ({ id: m.id, path: m.path })),
  };
  return JSON.stringify(data);
}

/** Small JPEG of the current preview frame for the project card on the home screen. */
function poster(): string | null {
  const src = document.querySelector<HTMLCanvasElement>(".preview-frame canvas");
  if (!src || src.width < 2) return null;
  const w = 480;
  const h = Math.round((src.height / src.width) * w);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  try {
    c.getContext("2d")!.drawImage(src, 0, 0, w, h);
    return c.toDataURL("image/jpeg", 0.8);
  } catch {
    return null;
  }
}

let saving: Promise<boolean> | null = null;

export async function saveNow(): Promise<boolean> {
  const s = store();
  if (!s.filePath) return false;
  if (saving) await saving;
  const path = store().filePath!;
  const projectAtSave = store().project;
  store().set({ saveState: "saving" });
  saving = api
    .saveProject(path, serialize(), poster())
    .then(() => {
      // Edits made while writing keep the project dirty so the next autosave picks them up.
      store().set({ saveState: "saved", dirty: store().project !== projectAtSave });
      return true;
    })
    .catch((e) => {
      store().set({ saveState: "error" });
      store().toast("error", `Could not save: ${String(e)}`);
      return false;
    })
    .finally(() => (saving = null));
  return saving;
}

/** Saves 1.2 s after the last change while the editor is open. */
export function startAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsub = useStore.subscribe((s, prev) => {
    if (s.view !== "editor" || !s.dirty) return;
    if (s.project === prev.project && s.mediaOrder === prev.mediaOrder && s.dirty === prev.dirty) return;
    clearTimeout(timer);
    timer = setTimeout(() => void saveNow(), 1200);
  });
  // Leaving the page (browser preview) flushes the last edit instead of waiting for the timer.
  const flush = () => {
    if (store().dirty && store().view === "editor") void saveNow();
  };
  window.addEventListener("pagehide", flush);
  return () => {
    clearTimeout(timer);
    unsub();
    window.removeEventListener("pagehide", flush);
  };
}

async function loadMedia(paths: { id: string; path: string }[]) {
  if (paths.length === 0) return;
  const res = await api.importMedia(paths.map((m) => m.path));
  store().addMedia(res.media);
  const found = new Set(res.media.map((m) => m.id));
  const missing = paths.filter((m) => !found.has(m.id));
  if (missing.length) {
    const media = { ...store().media };
    for (const m of missing) {
      media[m.id] = { id: m.id, path: m.path, name: m.path.split(/[\\/]/).pop() ?? m.path, kind: "video", duration: 0, width: 0, height: 0, fps: 30, hasAudio: false, size: 0, proxy: "none", missing: true };
    }
    store().set({ media, mediaOrder: [...store().mediaOrder, ...missing.map((m) => m.id)] });
    store().toast("error", `${missing.length} file(s) could not be found: ${missing.map((m) => m.path.split(/[\\/]/).pop()).join(", ")}. Use Find file… in the library to point to them.`);
  }
}

export async function createProject(name: string, width: number, height: number) {
  const project: Project = { ...newProject(), name: name.trim() || "Untitled project", width, height };
  const path = await api.newProjectPath(project.name);
  store().set({ media: {}, mediaOrder: [] });
  store().loadProject(project, path);
  store().set({ view: "editor", dirty: true });
  await saveNow();
}

export async function openProjectPath(path: string) {
  try {
    const data = JSON.parse(await api.loadProject(path)) as SavedProject;
    if (data.format !== "rexcut" || !data.project?.tracks) throw new Error("this is not a RexCut project");
    store().set({ media: {}, mediaOrder: [] });
    store().loadProject(data.project, path);
    store().set({ view: "editor" });
    await loadMedia(data.media ?? []);
  } catch (e) {
    store().toast("error", `Could not open project: ${String(e)}`);
  }
}

export async function openProjectFile() {
  if (!isDesktop()) return store().toast("error", "Opening project files needs the RexCut desktop app.");
  const path = await open({ title: "Open project", filters: [{ name: "RexCut project", extensions: ["rexcut"] }] });
  if (!path || Array.isArray(path)) return;
  if (store().view === "editor") await saveNow();
  await openProjectPath(path);
}

export async function goHome() {
  const s = store();
  s.setPlaying(false);
  // Always save on the way out so the project card gets a fresh poster frame.
  await saveNow();
  store().set({ view: "home", selection: [], exportOpen: false });
}
