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

const key = (path: string) => normalizePath(path).toLowerCase();

export function applyWrittenChanges(base: NoteFile[], changes: DraftChange[]) {
  const rows = new Map(base.map((file) => [key(file.path), file]));
  for (const change of changes) {
    if (change.kind === "deleted") rows.delete(key(change.path));
    else rows.set(key(change.path), { path: change.path, content: change.after ?? "" });
  }
  return [...rows.values()];
}

// Rebase only edits made since a disk operation started. Never replace an open
// editor with the older snapshot it just finished saving.
export function retainPendingEdits(disk: NoteFile[], before: NoteFile[], current: NoteFile[], moves: PathMove[] = []) {
  if (current === before) return disk;
  const old = new Map(before.map((file) => [key(file.path), file.content]));
  const renamed = new Map(moves.map(({ from, to }) => [key(from), to]));
  const result = new Map(disk.map((file) => [key(file.path), file]));
  for (const file of current) {
    const id = key(file.path);
    const path = renamed.get(id) ?? file.path;
    if (old.get(id) !== file.content) result.set(key(path), path === file.path ? file : { ...file, path });
    old.delete(id);
  }
  for (const id of old.keys()) result.delete(key(renamed.get(id) ?? id));
  return [...result.values()];
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function downloadDraft(change: DraftChange) {
  const name = normalizePath(change.path).split("/").pop() || "note.md";
  downloadText(change.after ?? change.before ?? "", name, "text/markdown");
}

export function downloadText(contents: string, name: string, type: string) {
  const blob = new Blob([contents], { type: type + ";charset=utf-8" });
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}
