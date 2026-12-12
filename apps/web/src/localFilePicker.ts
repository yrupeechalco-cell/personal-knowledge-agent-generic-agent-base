import { isMarkdownFile, normalizePath, safetyDecisionForPath, type NoteFile, type SafetyDecision, type SafetyManifest } from "@knowledge-agent/core";
import { isVaultImagePath, type SnapshotImages } from "./vaultImages";
import { KB_IGNORE, readLocalIgnore, readLocalNote, vaultDecision } from "./vaultText";

export function createLocalFileInput(win: Window): HTMLInputElement | null {
  const browser = win as typeof window;
  if (typeof win.document?.createElement !== "function" || typeof browser.File !== "function") return null;
  if (typeof browser.File.prototype?.arrayBuffer !== "function" && typeof browser.FileReader !== "function") return null;
  const input = win.document.createElement("input");
  if (!input || !("files" in input) || !("multiple" in input) ||
      typeof input.click !== "function" || typeof input.addEventListener !== "function") return null;
  input.type = "file";
  if (input.type !== "file") return null;
  input.multiple = true;
  if (typeof input.webkitdirectory === "boolean") input.webkitdirectory = true;
  else input.accept = ".md";
  return input;
}

function cancelledSelection() {
  return new DOMException("已取消选择本地文件。", "AbortError");
}

export async function chooseFiles(win: Window, input: HTMLInputElement): Promise<File[]> {
  const listeners = new AbortController();
  const { signal } = listeners;
  let timer: number | undefined;
  try {
    const accepted = await new Promise<boolean>((resolve) => {
      input.addEventListener("change", () => resolve(true), { signal });
      input.addEventListener("cancel", () => resolve(false), { signal });
      // Older pickers only return focus; allow the change event to arrive first.
      if (!("oncancel" in input)) {
        win.addEventListener?.("focus", () => {
          timer = win.setTimeout(() => resolve(true), 250);
        }, { once: true, signal });
      }
      input.click();
    });
    if (!accepted || !input.files?.length) throw cancelledSelection();
    return Array.from(input.files);
  } finally {
    listeners.abort();
    if (timer !== undefined) win.clearTimeout(timer);
  }
}

export function readText(win: Window, file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const reader = new (win as typeof window).FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(reader.error ?? cancelledSelection());
    };
    reader.readAsText(file);
  });
}

export async function pickLocalSnapshot(win: Window, input: HTMLInputElement) {
  const selection = await chooseFiles(win, input);
  const entries = selection.map((file) => {
    const raw = file.webkitRelativePath || file.name;
    const path = normalizePath(raw);
    if (/^[\\/]|(?:^|[\\/])[a-z]:|\0/i.test(raw) || path.split("/").at(-1) !== file.name) {
      throw new Error("所选文件包含不安全的路径。");
    }
    return { file, path };
  });
  const [first] = entries[0].path.split("/");
  const root = entries.every(({ file, path }) => file.webkitRelativePath && path.startsWith(`${first}/`)) ? first : "";
  if (root && !safetyDecisionForPath(root).allowed) throw new Error("所选文件夹已被安全规则排除。");

  const relative = (path: string) => root ? path.slice(root.length + 1) : path;
  let rules: File | undefined;
  for (const { file, path } of entries) {
    const name = relative(path).toLowerCase();
    if (name.startsWith(KB_IGNORE + "/")) throw new Error("根目录 .kbignore 必须是文件。");
    if (name !== KB_IGNORE) continue;
    if (rules) throw new Error("根目录存在重复的 .kbignore。");
    rules = file;
  }
  const ignore = await readLocalIgnore(rules, win);
  const images: SnapshotImages = { files: new Map(), rules };
  const singleRoot = Boolean(root) || entries.every(({ file }) => !file.webkitRelativePath);
  const safetyManifest: SafetyManifest = { allowed: [], excluded: [] };
  const allowed = new Map<string, { file: File; decision: SafetyDecision }>();
  for (const { file, path } of entries) {
    if (!isMarkdownFile(path)) {
      const name = relative(path);
      // Retain only unambiguous, verbatim paths from this selection, never the live input.
      if (singleRoot && path === (file.webkitRelativePath || file.name) && isVaultImagePath(name)) {
        images.files.set(name, images.files.has(name) ? null : file);
      }
      continue;
    }
    const decision = vaultDecision(relative(path), ignore);
    if (!decision.allowed) {
      safetyManifest.excluded.push(decision);
      continue;
    }
    // The workspace indexes notes by case-insensitive relative path.
    const key = decision.path.toLowerCase();
    if (allowed.has(key)) throw new Error("所选文件中存在重复的笔记路径。");
    allowed.set(key, { file, decision });
  }
  if (!allowed.size) throw new Error("没有可安全读取的 Markdown 文件。");

  const files: NoteFile[] = [];
  for (const { file, decision } of allowed.values()) {
    const note = await readLocalNote(file, decision, safetyManifest, win);
    if (note) files.push(note);
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { files, safetyManifest, sourceName: root || "本地 Markdown 文件", images };
}
