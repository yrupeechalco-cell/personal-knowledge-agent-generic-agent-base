// Textarea offsets count a CRLF as one UTF-16 code unit. Keep the BOM outside
// the editable value so selecting the entire document cannot remove it.
export function editorText(source: string): string {
  return source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

export function lineEndingAt(source: string, start: number, fallback = "\n"): string {
  const following = /\r\n?|\n/.exec(source.slice(start));
  if (following) return following[0];
  const last = Math.max(source.lastIndexOf("\n"), source.lastIndexOf("\r"));
  if (last < 0) return fallback;
  if (source[last] === "\r") return "\r";
  return source[last - 1] === "\r" ? "\r\n" : "\n";
}

function sourceOffset(source: string, offset: number): number {
  if (source.startsWith("\uFEFF")) offset++;
  for (let i = source.indexOf("\r\n"); i >= 0 && i < offset; i = source.indexOf("\r\n", i + 2)) {
    offset++;
  }
  return offset;
}

interface RemovedBreaks {
  line: number;
  endings: string[];
}

const HISTORY_LIMIT = 100;

export interface LineEndingHistory {
  undo: RemovedBreaks[];
  redo: RemovedBreaks[];
  fallback: string;
}

export function restoreEditorText(
  source: string, before: string, after: string, caret: number, inputType: string, history?: LineEndingHistory
) {
  if (source.startsWith("\uFEFF") && !before.startsWith("\uFEFF") && after.startsWith("\uFEFF")) {
    after = after.slice(1);
    caret = Math.max(0, caret - 1);
  }
  if (before === after) return { content: source, history };
  if (!history && !source.includes("\r")) {
    return { content: source.startsWith("\uFEFF") ? "\uFEFF" + after : after, history };
  }

  // Prefer the suffix after the actual caret when repeated lines make several
  // different edits look identical. Undo and replacement may move the caret.
  const tail = after.slice(caret);
  const unchanged = before.endsWith(tail) ? tail.length : 0;
  let end = before.length - unchanged;
  let nextEnd = after.length - unchanged;
  let start = 0;
  while (start < end && start < nextEnd && before[start] === after[start]) start++;
  while (end > start && nextEnd > start && before[end - 1] === after[nextEnd - 1]) {
    end--;
    nextEnd--;
  }

  const from = sourceOffset(source, start);
  const to = start === end ? from : sourceOffset(source, end);
  let replacement = after.slice(start, nextEnd);
  const removed = source.slice(from, to).match(/\r\n?|\n/g) ?? [];
  const added = replacement.match(/\n/g)?.length ?? 0;
  const undoing = inputType === "historyUndo";
  const redoing = inputType === "historyRedo";
  if (!undoing && !redoing && history?.redo.length) history = { ...history, redo: [] };
  if (removed.length || added) {
    // The browser owns undo/redo and returns only LF. Remember just the
    // separators it discarded, never text, selection, or keystrokes.
    const line = before.slice(0, start).split("\n").length;
    const fallback = lineEndingAt(source, from, history?.fallback);
    let undo = history?.undo ?? [];
    let redo = history?.redo ?? [];
    const saved = undoing ? undo.at(-1) : redoing ? redo.at(-1) : undefined;
    if (saved && saved.line === line && saved.endings.length === added) {
      let i = 0;
      replacement = replacement.replace(/\n/g, () => saved.endings[i++]);
      if (undoing) undo = undo.slice(0, -1);
      else redo = redo.slice(0, -1);
    } else {
      replacement = replacement.replace(/\n/g, fallback);
    }
    if (removed.length) {
      const record = { line, endings: removed };
      if (undoing) redo = [...redo, record].slice(-HISTORY_LIMIT);
      else undo = [...undo, record].slice(-HISTORY_LIMIT);
    }
    history = { undo, redo, fallback };
  }
  return { content: source.slice(0, from) + replacement + source.slice(to), history };
}
