import { safetyDecisionForPath } from "@knowledge-agent/core";
import type { BrowserFileSystemDirectoryHandle } from "./browserTypes";
import { readBytes } from "./vaultText";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

export interface SnapshotImages {
  files: Map<string, File | null>;
  rules?: File;
}

// Input is already vault-relative. Never normalize, URL-decode or search by basename.
export function isVaultImagePath(path: string): boolean {
  return typeof path === "string" && /\.(?:png|jpe?g|gif|webp)$/i.test(path)
    && path.split("/").every((part) => part.length > 0 && part === part.trim()
      && !part.startsWith(".") && !part.endsWith(".") && !DEVICE_NAME.test(part)
      && !/[\\:*?"<>|#\x00-\x1f\x7f]|%[0-9a-f]{2}/i.test(part))
    && safetyDecisionForPath(path).allowed;
}

export async function getDirectoryImage(root: BrowserFileSystemDirectoryHandle, path: string, checkCurrent: () => void) {
  const parts = path.split("/");
  const name = parts.pop()!;
  let directory = root;
  for (const part of parts) {
    directory = await directory.getDirectoryHandle(part);
    checkCurrent();
    if (directory.kind !== "directory" || directory.name !== part) throw new Error("图片目录不匹配。");
  }
  const handle = await directory.getFileHandle(name);
  checkCurrent();
  if (handle.kind !== "file" || handle.name !== name) throw new Error("图片文件不匹配。");
  return handle.getFile();
}

export async function readImageBytes(file: File, win: Window): Promise<Uint8Array> {
  const size = file.size;
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_IMAGE_BYTES) throw new Error("图片大小无效或超过 8 MiB 限制。");
  const bytes = await readBytes(file, win);
  if (bytes.byteLength !== size) throw new Error("图片的实际字节数与文件大小不符。");
  return new Uint8Array(bytes);
}
