import {
  MAX_KB_IGNORE_BYTES,
  parseKbIgnore,
  safetyDecisionForPath,
  type NoteFile,
  type SafetyDecision,
  type SafetyManifest
} from "@knowledge-agent/core";

export const KB_IGNORE = ".kbignore";

export function vaultDecision(path: string, ignore: (path: string) => boolean): SafetyDecision {
  const decision = safetyDecisionForPath(path);
  return decision.allowed && ignore(decision.path)
    ? { path: decision.path, allowed: false, reason: KB_IGNORE }
    : decision;
}

export function readBytes(file: File, win?: Window): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") return file.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new ((win ?? window) as typeof window).FileReader();
    reader.onloadend = () => {
      if (reader.result && typeof reader.result !== "string") resolve(reader.result);
      else reject(reader.error ?? new Error("无法读取文件。"));
    };
    reader.readAsArrayBuffer(file);
  });
}

export async function readLocalIgnore(source?: File | Promise<File>, win?: Window, checkCurrent?: () => void) {
  if (!source) return parseKbIgnore("");
  let bytes: ArrayBuffer;
  let file: File;
  try {
    file = await source;
    checkCurrent?.();
    if (file.size > MAX_KB_IGNORE_BYTES) throw new Error(".kbignore 超过 64 KiB 限制。");
    bytes = await readBytes(file, win);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new Error("无法读取 .kbignore：" + (error instanceof Error ? error.message : "未知错误"), { cause: error });
  }
  if (bytes.byteLength !== file.size) throw new Error(".kbignore 的实际字节数与文件大小不符。");
  return decodeIgnore(bytes);
}

export function decodeIgnore(bytes: ArrayBuffer | Uint8Array) {
  if (bytes.byteLength > MAX_KB_IGNORE_BYTES) throw new Error(".kbignore 超过 64 KiB 限制。");
  const text = decodeNote(bytes);
  if (text === null) throw new Error(".kbignore 必须是无 NUL 字符的 UTF-8 文本。");
  return parseKbIgnore(text);
}

export function decodeNote(bytes: ArrayBuffer | Uint8Array, keepBom = false): string | null {
  // Local drafts may be written back or downloaded. Preserve their original file signature.
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: keepBom });
  try {
    const text = decoder.decode(bytes);
    return text.includes("\0") ? null : text;
  } catch {
    return null;
  }
}

export async function readLocalNote(file: File, decision: SafetyDecision, manifest: SafetyManifest, win?: Window): Promise<NoteFile | null> {
  // Keep permission and I/O failures distinct from malformed note contents.
  const content = decodeNote(await readBytes(file, win), true);
  const { path } = decision;
  if (content === null) {
    manifest.excluded.push({ path, allowed: false, reason: "unreadable" });
    return null;
  }
  manifest.allowed.push(decision);
  return { path, content, modifiedAt: new Date(file.lastModified).toISOString() };
}
