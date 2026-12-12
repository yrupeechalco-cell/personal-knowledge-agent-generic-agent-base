import { buildVaultIndex, getNote } from "./indexer";
import { noteLinkSpans, type NoteLinkSpan } from "./parser";
import { isMarkdownFile, normalizePath, pathStem } from "./path";
import type { NoteFile } from "./types";

interface Replacement {
  index: number;
  target: string;
  start: number;
  end: number;
  text: string;
}

function relativePath(source: string, target: string): string {
  const from = source.split("/").slice(0, -1);
  const to = target.split("/");
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared].toLowerCase() === to[shared].toLowerCase()) {
    shared++;
  }
  return "../".repeat(from.length - shared) + to.slice(shared).join("/");
}

// Markdown raw is decoded. Work in the original token to retain escapes, fragments and spacing.
function pathSpan(content: string, link: NoteLinkSpan) {
  const token = content.slice(link.start, link.end);
  const markdown = link.type === "markdown";
  const offset = token.indexOf(markdown ? "](" : "[[") + 2;
  const inside = token.slice(offset, markdown ? -1 : -2);
  const path = inside.split(markdown ? /#/ : /[#|]/, 1)[0].trim();
  const start = link.start + offset + inside.indexOf(path);
  return { path, start, end: start + path.length };
}

function markdownPath(link: NoteLinkSpan, rawPath: string, source: string, target: string): string {
  const root = /^(?:[/\\]|%2f|%5c)/i.exec(rawPath)?.[0] ?? "";
  let path = root ? target : relativePath(source, target);
  if (!root && link.target.startsWith("./") && !path.startsWith("../")) path = "./" + path;

  // A referrer move often changes only the prefix. Retain the original spelling at either end.
  const original = normalizePath(rawPath.slice(root.length)).split("/");
  const decoded = link.target.split("/");
  return root + path.split("/").map((part, i, parts) => {
    const old = part === decoded[i] ? i : decoded.length - parts.length + i;
    if (original.length === decoded.length && part === decoded[old]) return original[old];
    return encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29");
  }).join("/");
}

function wikiPath(link: NoteLinkSpan, source: string, target: string, ambiguous: Set<string>): string | undefined {
  let path = target;
  if (/^[/\\]/.test(link.raw)) {
    path = "/" + target;
  } else if (/^\.{1,2}\//.test(link.target)) {
    path = relativePath(source, target);
    if (!path.startsWith("../")) path = "./" + path;
  } else {
    const sibling = source.slice(0, source.lastIndexOf("/") + 1).toLowerCase() ===
      target.slice(0, target.lastIndexOf("/") + 1).toLowerCase();
    if (!link.target.includes("/") && (sibling || !ambiguous.has(pathStem(target)))) {
      path = target.slice(target.lastIndexOf("/") + 1);
    } else if (!target.includes("/")) {
      path = "/" + target;
    }
  }
  if (/[#|\]\r\n]/.test(path)) return undefined;
  const short = path.slice(0, -3);
  return isMarkdownFile(link.target) || isMarkdownFile(short) || short.trim() !== short ? path : short;
}

function duplicates(files: NoteFile[], key: (path: string) => string): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const file of files) {
    const value = key(file.path);
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated;
}

// Match the most specific original path once, even for nested folders and cycles.
function movedPath(path: string, moves: Map<string, string>): string {
  const normalized = normalizePath(path);
  for (let end = normalized.length; end > 0; end = normalized.lastIndexOf("/", end - 1)) {
    const to = moves.get(normalized.slice(0, end).toLowerCase());
    if (to !== undefined) return normalizePath(to + normalized.slice(end));
  }
  return path;
}

function replacePaths(content: string, replacements: Replacement[]): string {
  let result = "";
  let cursor = 0;
  for (const { start, end, text } of replacements) {
    result += content.slice(cursor, start) + text;
    cursor = end;
  }
  return result + content.slice(cursor);
}

export function planLinkedMove(files: NoteFile[], moves: { from: string; to: string }[]) {
  const rules = new Map(moves.map(({ from, to }) => [normalizePath(from).replace(/\/$/, "").toLowerCase(), to]));
  const destinations = new Map<string, string>();
  const moved = files.map(file => {
    const path = movedPath(file.path, rules);
    if (path !== file.path) destinations.set(normalizePath(file.path), path);
    return { ...file, path };
  });
  const edits: { path: string; before: string; after: string }[] = [];
  if (!destinations.size) return { files: moved, edits, unresolved: 0 };

  const original = buildVaultIndex(files);
  const relocated = buildVaultIndex(moved, { previous: original });
  const ambiguous = duplicates(relocated.notes, pathStem);
  const collisions = duplicates(relocated.notes, path => path.toLowerCase());

  // Compare identities, not just missing links: a move can shadow an unrelated short name.
  const pending = new Map<number, Replacement[]>();
  let unresolved = 0;
  for (const [i, file] of moved.entries()) {
    const note = getNote(original, files[i].path);
    if (!note?.links.length) continue;
    const current = getNote(relocated, file.path);
    if (!current || collisions.has(current.path.toLowerCase())) {
      unresolved += note.links.filter(link => link.resolvedPath).length;
      continue;
    }
    const replacements: Replacement[] = [];
    for (const [index, link] of noteLinkSpans(note).entries()) {
      if (!link.resolvedPath) continue;
      const target = destinations.get(link.resolvedPath) ?? link.resolvedPath;
      if (collisions.has(target.toLowerCase())) {
        unresolved++;
        continue;
      }
      if (current.links[index]?.resolvedPath === target) continue;
      const { path, start, end } = pathSpan(file.content, link);
      const text = getNote(relocated, target) && (link.type === "markdown"
        ? markdownPath(link, path, current.path, target)
        : wikiPath(link, current.path, target, ambiguous));
      if (!text) {
        unresolved++;
        continue;
      }

      replacements.push({ index, target, start, end, text });
    }
    if (replacements.length) {
      pending.set(i, replacements);
      file.content = replacePaths(file.content, replacements);
    }
  }

  // Reparse all candidates in one snapshot, accepting only destinations proven by the index.
  const checked = pending.size ? buildVaultIndex(moved, { previous: relocated }) : relocated;
  for (const [i, replacements] of pending) {
    const file = moved[i];
    const before = files[i].content;
    const links = getNote(checked, file.path)?.links;
    const originalLinks = getNote(original, files[i].path)!.links;
    const safe = links?.length === originalLinks.length ? replacements.filter(({ index, target }) => {
      const link = links[index];
      const old = originalLinks[index];
      return link.resolvedPath === target && link.type === old.type && link.alias === old.alias && link.heading === old.heading;
    }) : [];
    if (safe.length !== replacements.length) {
      unresolved += replacements.length - safe.length;
      file.content = replacePaths(before, safe);
    }
    if (file.content !== before) edits.push({ path: file.path, before, after: file.content });
  }
  return { files: moved, edits, unresolved };
}
