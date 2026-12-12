import { isMarkdownFile, normalizePath, safetyDecisionForPath, type NoteFile, type SafetyManifest } from "@knowledge-agent/core";

export function createLocalFileInput(win: Window): HTMLInputElement | null {
  const browser = win as typeof window;
  if (typeof win.document?.createElement !== "function" || typeof browser.File !== "function") return null;
  if (typeof browser.File.prototype?.text !== "function" && typeof browser.FileReader !== "function") return null;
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

  const safetyManifest: SafetyManifest = { allowed: [], excluded: [] };
  const allowed = new Map<string, { file: File; path: string }>();
  for (const { file, path } of entries) {
    if (!isMarkdownFile(path)) continue;
    const decision = safetyDecisionForPath(root ? path.slice(root.length + 1) : path);
    if (!decision.allowed) {
      safetyManifest.excluded.push(decision);
      continue;
    }
    // The workspace indexes notes by case-insensitive relative path.
    const key = decision.path.toLowerCase();
    if (allowed.has(key)) throw new Error("所选文件中存在重复的笔记路径。");
    allowed.set(key, { file, path: decision.path });
    safetyManifest.allowed.push(decision);
  }
  if (!allowed.size) throw new Error("没有可安全读取的 Markdown 文件。");

  const files: NoteFile[] = [];
  for (const { file, path } of allowed.values()) {
    files.push({ path, content: await readText(win, file), modifiedAt: new Date(file.lastModified).toISOString() });
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { files, safetyManifest, sourceName: root || "本地 Markdown 文件" };
}
