import { isMarkdownFile, safetyDecisionForPath } from "@knowledge-agent/core";
import { zipSync } from "three/examples/jsm/libs/fflate.module.js";
import type { DraftChange } from "./KnowledgeWorkspace";

type DraftEntry = { path: string; after: string };
const reserved = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;

function portable(path: string) {
  return isMarkdownFile(path) && safetyDecisionForPath(path).allowed &&
    !/[<>:"\\|?*\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(path) &&
    path.split("/").every((part) => part && !/[. ]$/.test(part) && !reserved.test(part));
}

export function draftSelection(changes: DraftChange[], excluded?: (path: string) => boolean): DraftEntry[] {
  return changes.flatMap(({ kind, path, after }) =>
    kind !== "deleted" && after !== undefined && !excluded?.(path) && portable(path) ? [{ path, after }] : []);
}

export async function archiveDrafts(entries: DraftEntry[]) {
  const encoder = new TextEncoder();
  const files: Record<string, Uint8Array> = Object.create(null);
  const names = new Set(entries.map(({ path }) => path.normalize("NFC").toLowerCase()));
  if (!entries.length || names.size !== entries.length || entries.length > 10000) throw new Error("Invalid archive entries");
  let size = 0;
  for (const { path, after } of entries) {
    if (!portable(path) || encoder.encode(path).length > 4096) throw new Error("Invalid archive path");
    const key = path.normalize("NFC").toLowerCase();
    for (let i = key.indexOf("/"); i >= 0; i = key.indexOf("/", i + 1)) {
      if (names.has(key.slice(0, i))) throw new Error("Conflicting archive paths");
    }
    files[path] = encoder.encode(after);
    size += files[path].length;
    if (size > 64 * 1024 * 1024) throw new Error("Drafts exceed archive limit");
  }
  // Store without compression: predictable memory and no long deflate on the UI thread.
  return zipSync(files, { level: 0 });
}
