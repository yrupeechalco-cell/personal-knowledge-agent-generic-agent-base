import { normalizePath, type NoteFile } from "@knowledge-agent/core";
import type { DraftChange } from "./KnowledgeWorkspace";

const key = (path: string) => normalizePath(path).toLowerCase();

// The disk API is case-insensitive on Windows. Never turn a review of one
// spelling into permission to remove its case variant.
export function checkDeleteReview(changes: DraftChange[], current: NoteFile[]) {
  const reviewed = new Map<string, DraftChange>();
  for (const change of changes) {
    if (change.kind !== "deleted") continue;
    const id = key(change.path);
    if (reviewed.has(id)) return "ambiguous";
    reviewed.set(id, change);
  }
  if (!reviewed.size) return;
  const found = new Set<string>();
  let changed = false;
  for (const file of current) {
    const id = key(file.path);
    const deletion = reviewed.get(id);
    if (!deletion) continue;
    if (found.has(id)) return "ambiguous";
    found.add(id);
    if (deletion.path !== file.path || deletion.before !== file.content) changed = true;
  }
  if (changed || found.size !== reviewed.size) return "stale";
}

export function deletionSnapshot(notes: NoteFile[]): DraftChange[] {
  return notes.map(({ path, content }) => ({ path, kind: "deleted", before: content }));
}
