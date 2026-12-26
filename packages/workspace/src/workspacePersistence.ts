import { normalizePath, type NoteFile } from "@knowledge-agent/core";
import { useRef, useState, type SetStateAction } from "react";
import type { DraftChange, PathMove } from "./KnowledgeWorkspace";

// Native callbacks and back-to-back Agent operations can run between React renders.
export function useLiveValue<T>(initial: T) {
  const [value, render] = useState(initial);
  const ref = useRef(initial);
  function set(next: SetStateAction<T>) {
    ref.current = typeof next === "function" ? (next as (previous: T) => T)(ref.current) : next;
    render(ref.current);
  }
  return [value, set, ref] as const;
}

// Match buildDraftChanges: a case variant can be a separate note, not an alias.
function byPath(files: NoteFile[]) {
  return new Map(files.map((file) => [normalizePath(file.path), file]));
}

export function applyWrittenChanges(base: NoteFile[], changes: DraftChange[]) {
  const rows = byPath(base);
  for (const change of changes) {
    const path = normalizePath(change.path);
    if (change.kind === "deleted") rows.delete(path);
    else rows.set(path, { path: change.path, content: change.after ?? "" });
  }
  return [...rows.values()];
}

function putAt(rows: Map<string, NoteFile>, path: string, file: NoteFile | undefined) {
  if (!file) rows.delete(path);
  else rows.set(path, path === file.path ? file : { ...file, path });
}

function draftDestinations(moves: PathMove[], original: Map<string, NoteFile>, local: Map<string, NoteFile>) {
  const targets = new Map(moves.map(({ from, to }) => [normalizePath(from), normalizePath(to)]));
  const sources = new Map([...targets].map(([from, to]) => [to, from]));
  // A new draft at C needs its own create-only guard. For A -> B -> C keep
  // the whole chain at its original paths so no two drafts land on B.
  for (const target of sources.keys()) {
    if (original.has(target) || !local.has(target)) continue;
    let from = sources.get(target);
    while (from !== undefined && targets.delete(from)) from = sources.get(from);
  }
  return targets;
}

// Replay only edits made since the operation started. The returned base is the
// write precondition for each draft, not necessarily a copy of the latest disk.
export function reconcileDiskSnapshot(
  disk: NoteFile[], before: NoteFile[], current: NoteFile[], moves: PathMove[] = [],
  paused?: ReadonlyMap<string, string | undefined>
) {
  const conflicts: string[] = [];
  if (current === before && !paused?.size) return { files: disk, base: disk, conflicts };

  const original = byPath(before);
  const local = byPath(current);
  const renamed = draftDestinations(moves, original, local);
  const base = byPath(disk);
  const files = new Map(base);
  for (const id of new Set([...original.keys(), ...local.keys()])) {
    const old = original.get(id);
    const draft = local.get(id);
    // Undo may have brought a paused draft back to its opening text. It still
    // differs from disk; a second watcher event must not discard that copy.
    if (draft?.content === old?.content && !paused?.has(id)) continue;

    const path = renamed.get(id) ?? id;
    const external = base.get(path);
    if (draft?.content === external?.content) continue;

    putAt(files, path, draft);
    if (external?.content !== old?.content) {
      // Preserve expectedContent (or absence for createOnly), even for a
      // deletion or a link rewrite performed as part of the move.
      putAt(base, path, old);
      conflicts.push(path);
    }
  }
  return { files: [...files.values()], base: conflicts.length ? [...base.values()] : disk, conflicts };
}

export function retainPendingEdits(disk: NoteFile[], before: NoteFile[], current: NoteFile[], moves: PathMove[] = []) {
  return reconcileDiskSnapshot(disk, before, current, moves).files;
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function downloadDraft(change: DraftChange) {
  const name = normalizePath(change.path).split("/").pop() || "note.md";
  downloadText(change.after ?? change.before ?? "", name, "text/markdown");
}

export function downloadText(contents: string, name: string, type: string) {
  downloadBlob(new Blob([contents], { type: type + ";charset=utf-8" }), name);
}

export function downloadBlob(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}
