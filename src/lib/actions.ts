import { open } from "@tauri-apps/plugin-dialog";
import { MEDIA_EXTENSIONS, api, isDesktop } from "../api";
import { useStore } from "../store";
import type { Project, SavedProject } from "../types";
import { newProject } from "./timeline";

const store = () => useStore.getState();

export async function importPaths(paths: string[]) {
  const files = paths.filter((p) => {
    const ext = p.split(".").pop()?.toLowerCase() ?? "";
    return MEDIA_EXTENSIONS.includes(ext) || !p.includes(".");
  });
  if (files.length === 0) {
    if (paths.length) store().toast("error", "None of those files look like video, audio or images.");
    return;
  }
  store().set({ importing: store().importing + files.length });
  try {
    const res = await api.importMedia(files);
    store().addMedia(res.media);
    for (const e of res.errors) store().toast("error", `Could not import ${e}`);
  } catch (e) {
    store().toast("error", `Import failed: ${String(e)}`);
  } finally {
    store().set({ importing: Math.max(0, store().importing - files.length) });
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
  if (!s.filePath || !isDesktop()) return false;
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
  return () => {
    clearTimeout(timer);
    unsub();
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
    store().toast("error", `${missing.length} file(s) could not be found: ${missing.map((m) => m.path.split(/[\\/]/).pop()).join(", ")}`);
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
  const path = await open({ title: "Open project", filters: [{ name: "RexCut project", extensions: ["rexcut"] }] });
  if (!path || Array.isArray(path)) return;
  if (store().view === "editor") await saveNow();
  await openProjectPath(path);
}

export async function goHome() {
  const s = store();
  s.setPlaying(false);
  if (s.dirty) await saveNow();
  store().set({ view: "home", selection: [], exportOpen: false });
}
