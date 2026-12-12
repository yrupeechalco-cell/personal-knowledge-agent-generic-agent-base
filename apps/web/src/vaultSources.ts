import {
  isMarkdownFile,
  normalizePath,
  safetyDecisionForPath,
  type NoteFile,
  type SafetyManifest
} from "@knowledge-agent/core";
import { readStoredCanvas, type KnowledgeCanvasDocument } from "@knowledge-agent/ui";
import { createEmptyVault, type KnowledgeWorkspaceAdapter, type LoadedVault } from "@knowledge-agent/workspace";
import type { BrowserFileSystemDirectoryHandle, BrowserFileSystemFileHandle, DirectoryPickerWindow } from "./browserTypes";
import { githubRepositorySlug, loadPublicGitHubVault } from "./githubVaultSource";
import { createLocalFileInput, pickLocalSnapshot } from "./localFilePicker";
import { getDirectoryImage, isVaultImagePath, readImageBytes, type SnapshotImages } from "./vaultImages";
import { KB_IGNORE, readLocalIgnore, readLocalNote, vaultDecision } from "./vaultText";

const CANVAS_DIRECTORY = ".knowledge-agent";
const CANVAS_FILE = "canvas.json";

type LocalVault = { directory: BrowserFileSystemDirectoryHandle } | { directory: null; images: SnapshotImages };
type Entry = BrowserFileSystemDirectoryHandle | BrowserFileSystemFileHandle;

export function isDirectoryPickerSupported(win: Window = window): boolean {
  return typeof (win as DirectoryPickerWindow).showDirectoryPicker === "function";
}

export function createWebVaultAdapter(win: Window = window, fetchImpl?: typeof fetch) {
  const session = createVaultSession();

  function setRepository(repository: string | null) {
    const url = new URL(win.location.href);
    if (repository) url.searchParams.set("repo", githubRepositorySlug(repository));
    else url.searchParams.delete("repo");
    win.history.replaceState(null, "", url);
  }

  return {
    canOpenVault: isDirectoryPickerSupported(win) || Boolean(createLocalFileInput(win)),
    async loadInitialVault() {
      const repository = new URLSearchParams(win.location.search).get("repo");
      return repository ? session.loadGitHubVault(repository, fetchImpl) : session.loadEmptyVault();
    },
    openVault: () => session.loadBrowserDirectoryVault(win, () => setRepository(null)),
    openPublicGitHubRepo: (repository: string) =>
      session.loadGitHubVault(repository, fetchImpl, () => setRepository(repository)),
    readVaultImage: (path: string) => session.readVaultImage(path, win),
    loadCanvasDocument: session.loadBrowserCanvasDocument,
    saveCanvasDocument: session.saveBrowserCanvasDocument
  } satisfies KnowledgeWorkspaceAdapter;
}

function createVaultSession() {
  let activeLocal: LocalVault | null = null;
  let canvas = { contents: null as string | null };
  let request = 0;

  let pendingGitHub: AbortController | undefined;
  function startSelection() {
    pendingGitHub?.abort();
    pendingGitHub = undefined;
    return ++request;
  }

  function clearBrowserDirectoryVault() {
    startSelection();
    activeLocal = null;
    canvas = { contents: null };
  }

  function commit(id: number, local: LocalVault | null, updateUrl?: () => void) {
    if (id !== request) throw new DOMException("已切换到其他知识库。", "AbortError");
    // A failed history update must leave the previous local selection intact.
    updateUrl?.();
    activeLocal = local;
    canvas = { contents: null };
  }

  async function loadBrowserDirectoryVault(win: Window = window, updateUrl?: () => void): Promise<LoadedVault> {
    const id = startSelection();
    const pickerWindow = win as DirectoryPickerWindow;
    if (typeof pickerWindow.showDirectoryPicker !== "function") {
      const input = createLocalFileInput(win);
      if (input) {
        const { images, ...snapshot } = await pickLocalSnapshot(win, input);
        const vault = { ...snapshot, sourceKind: "browser-directory", snapshotOnly: true } as const;
        commit(id, { directory: null, images }, updateUrl);
        return vault;
      }
      const reason = "当前浏览器不支持文件夹选择器。请使用最新版 Chrome 或 Edge。";
      if (activeLocal) throw new Error(reason);
      return createEmptyVault(reason);
    }

    const root = await pickerWindow.showDirectoryPicker({ mode: "readwrite" });
    const { files, safetyManifest } = await scanDirectory(root);
    const vault: LoadedVault = { files, sourceName: root.name, sourceKind: "browser-directory", safetyManifest };
    commit(id, { directory: root }, updateUrl);
    return vault;
  }

  async function loadGitHubVault(repository: string, fetchImpl?: typeof fetch, updateUrl?: () => void) {
    const id = startSelection();
    const controller = new AbortController();
    pendingGitHub = controller;
    try {
      const vault = await loadPublicGitHubVault(repository, fetchImpl, controller.signal);
      commit(id, null, updateUrl);
      return vault;
    } finally {
      if (pendingGitHub === controller) pendingGitHub = undefined;
    }
  }

  return {
    clearBrowserDirectoryVault,
    loadEmptyVault() {
      clearBrowserDirectoryVault();
      return createEmptyVault();
    },
    loadBrowserDirectoryVault,
    loadGitHubVault,
    async readVaultImage(path: string, win: Window) {
      const local = activeLocal;
      if (!local) throw new Error("请先打开本地知识库。");
      if (!isVaultImagePath(path)) throw new Error("图片路径不安全或格式不支持。");
      const checkCurrent = () => {
        if (activeLocal !== local) throw new DOMException("已切换到其他知识库。", "AbortError");
      };

      const ignore = local.directory
        ? await readDirectoryIgnore(local.directory, { win, checkCurrent })
        : await readLocalIgnore(local.images.rules, win, checkCurrent);
      checkCurrent();
      if (ignore(path)) throw new Error("图片已被 .kbignore 排除。");
      const image = local.directory
        ? await getDirectoryImage(local.directory, path, checkCurrent)
        : local.images.files.get(path);
      checkCurrent();
      if (!image || image.name !== path.split("/").at(-1)) throw new Error("未找到匹配的本地图片。");
      const bytes = await readImageBytes(image, win);
      checkCurrent();
      return bytes;
    },
    async loadBrowserCanvasDocument() {
      const root = activeLocal?.directory;
      const current = canvas;
      if (!root) return null;
      const contents = await readCanvas(root);
      const loaded = contents === null ? null : readStoredCanvas(JSON.parse(contents), root.name);
      current.contents = contents;
      return loaded;
    },
    async saveBrowserCanvasDocument(document: KnowledgeCanvasDocument) {
      const current = canvas;
      current.contents = await writeCanvas(activeLocal?.directory ?? null, document, current.contents);
    }
  };
}

export const {
  clearBrowserDirectoryVault,
  loadEmptyVault,
  loadBrowserDirectoryVault,
  loadBrowserCanvasDocument,
  saveBrowserCanvasDocument
} = createVaultSession();

async function readCanvas(root: BrowserFileSystemDirectoryHandle): Promise<string | null> {
  try {
    const metadataDirectory = await root.getDirectoryHandle(CANVAS_DIRECTORY);
    const fileHandle = await metadataDirectory.getFileHandle(CANVAS_FILE);
    const file = await fileHandle.getFile();
    if (file.size > 5 * 1024 * 1024) throw new Error("画布文件超过 5 MiB 限制。");
    return await file.text();
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}

async function writeCanvas(root: BrowserFileSystemDirectoryHandle | null, document: KnowledgeCanvasDocument, expected: string | null) {
  if (!root) {
    throw new Error("请先打开一个可写的本地知识库文件夹。");
  }
  const content = JSON.stringify(document, null, 2);
  if (new Blob([content]).size > 5 * 1024 * 1024) throw new Error("画布文件超过 5 MiB 限制。");
  const existing = await readCanvas(root);
  if (existing !== expected && !(expected === null && existing === "")) {
    throw new Error("磁盘上的画布已变更，未覆盖原文件。");
  }
  const metadataDirectory = await root.getDirectoryHandle(CANVAS_DIRECTORY, { create: true });
  const fileHandle = await metadataDirectory.getFileHandle(CANVAS_FILE, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(content);
    const latest = await readCanvas(root);
    if (latest !== (existing ?? "")) throw new Error("磁盘上的画布已变更，未覆盖原文件。");
    await writable.close();
    return content;
  } catch (error) {
    await writable.abort?.().catch(() => {});
    throw error;
  }
}

export function filterSafeMarkdownFiles(files: NoteFile[]): NoteFile[] {
  return files
    .filter((file) => isMarkdownFile(file.path))
    .filter((file) => safetyDecisionForPath(file.path).allowed)
    .map((file) => ({ ...file, path: normalizePath(file.path) }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

export async function readMarkdownFilesFromDirectory(root: BrowserFileSystemDirectoryHandle): Promise<NoteFile[]> {
  return (await scanDirectory(root)).files;
}

async function readDirectoryIgnore(
  root: BrowserFileSystemDirectoryHandle,
  { entries, win, checkCurrent }: { entries?: Entry[]; win?: Window; checkCurrent?: () => void }
) {
  if (!safetyDecisionForPath(root.name).allowed) throw new Error("所选文件夹已被安全规则排除。");
  let rule: BrowserFileSystemFileHandle | undefined;
  for await (const entry of root.values()) {
    checkCurrent?.();
    entries?.push(entry);
    if (entry.name.toLowerCase() !== KB_IGNORE) continue;
    if (rule || entry.kind !== "file") throw new Error("无效的根目录 .kbignore 文件。");
    rule = entry;
  }
  checkCurrent?.();
  return readLocalIgnore(rule?.getFile(), win, checkCurrent);
}

async function scanDirectory(root: BrowserFileSystemDirectoryHandle) {
  const files: NoteFile[] = [];
  const safetyManifest: SafetyManifest = { allowed: [], excluded: [] };
  const entries: Entry[] = [];
  const ignore = await readDirectoryIgnore(root, { entries });

  async function walkDirectory(items: Entry[] | AsyncIterable<Entry>, prefix: string) {
    for await (const entry of items) {
      if (entry.kind === "file" && !isMarkdownFile(entry.name)) continue;
      const decision = vaultDecision(prefix ? `${prefix}/${entry.name}` : entry.name, ignore);
      if (!decision.allowed) {
        safetyManifest.excluded.push(decision);
        continue;
      }
      if (entry.kind === "directory") {
        await walkDirectory(entry.values(), decision.path);
        continue;
      }
      const note = await readLocalNote(await entry.getFile(), decision, safetyManifest);
      if (note) files.push(note);
    }
  }

  await walkDirectory(entries, "");
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { files, safetyManifest };
}

function isMissingFileError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === "NotFoundError"
    : error instanceof Error && /not found|notfound/i.test(error.message);
}
