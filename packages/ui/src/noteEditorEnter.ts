import { insideCodeFence, markdownBodyStart } from "./markdownPreview";

const QUOTE = /^( {0,3}>[ \t]?)+/;
const LIST = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+)(?:\[([ xX])\]([ \t]+|$))?/;
const RULE = /^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$/;

function listItem(line: string) {
  const match = LIST.exec(line);
  if (!match || RULE.test(line.trimStart())) return;
  const [prefix, indent, marker, gap, checked, taskGap] = match;
  const next = marker.replace(/^\d+/, (digits) => String(Number(digits) + 1).padStart(digits.length, "0"));
  return {
    indent,
    body: line.slice(prefix.length),
    width: indent.length + marker.length + gap.length,
    next: indent + next + gap + (checked === undefined ? "" : "[ ]" + taskGap)
  };
}

// Reuse the fence rules on the contents of the current quote or list. An
// indented line alone is not evidence of nesting: it can be literal code.
export function editorLineContext(content: string, start: number, indent: string, quote = "") {
  const body = markdownBodyStart(content);
  if (start < body || insideCodeFence(content, start)) return;
  if (!quote && !indent) return {};

  let lines = content.slice(body, start).split(/\r?\n/);
  lines.pop();
  if (quote) {
    let first = lines.length;
    while (first && QUOTE.test(lines[first - 1])) first--;
    lines = lines.slice(first).map((line) => line.replace(QUOTE, ""));
    const quoted = lines.join("\n");
    if (insideCodeFence(quoted, quoted.length)) return;
  }

  if (!indent) return {};
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim() || line.startsWith(indent)) continue;
    const parent = listItem(line);
    if (!parent || !indent.startsWith(parent.indent)) break;
    const width = indent[parent.indent.length] === "\t" ? parent.indent.length + 1 : parent.width;
    if (indent.length < width || /^(?: {4}|\t)/.test(indent.slice(width))) break;
    const nested = [parent.body, ...lines.slice(i + 1).map((text) => text.slice(width))].join("\n");
    if (insideCodeFence(nested, nested.length)) return;
    return { parent };
  }
  if (!/^(?: {4}|\t)/.test(indent)) return {};
}

export function markdownEnter(content: string, caret: number) {
  if (caret !== content.length && content[caret] !== "\n") return;
  const start = content.lastIndexOf("\n", caret - 1) + 1;
  const line = content.slice(start, caret);
  const quoteMatch = QUOTE.exec(line);
  const quote = quoteMatch?.[0] ?? "";
  const rest = line.slice(quote.length);
  const item = listItem(rest);
  if (!item && !quote) return;
  const body = item?.body ?? rest;
  if (/^(?: {4}|\t| {0,3}(?:`{3,}|~{3,}))/.test(body) || RULE.test(rest.trimStart())) return;
  let ticks = 0;
  for (const [run] of body.matchAll(/`+/g)) {
    if (!ticks) ticks = run.length;
    else if (ticks === run.length) ticks = 0;
  }
  if (ticks) return;

  const context = editorLineContext(content, start, item?.indent ?? "", quote);
  if (!context) return;
  if (!body.trim()) {
    const outer = item ? quote + (context.parent?.next ?? "") : quote.slice(0, -quoteMatch![1].length);
    return { start, text: outer };
  }
  return { start: caret, text: "\n" + quote + (item?.next ?? "") };
}
