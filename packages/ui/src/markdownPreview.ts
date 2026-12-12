import type { NoteLinkSpan } from "@knowledge-agent/core";

// Keep UTF-16 offsets in the original note even when a marker or CR is removed.
export interface PreviewLine {
  text: string;
  start: number;
  number: number;
  links: NoteLinkSpan[];
}

export type PreviewBlock =
  | { kind: "paragraph"; lines: PreviewLine[] }
  | { kind: "heading"; level: number; title: PreviewLine }
  | { kind: "code"; language?: string; text: string; line: number }
  | { kind: "quote"; blocks: PreviewBlock[] }
  | { kind: "list"; start?: number; items: ListItem[] }
  | TableBlock;

interface TableBlock {
  kind: "table";
  header: PreviewLine[];
  align: ("left" | "center" | "right" | undefined)[];
  rows: PreviewLine[][];
}

interface ListItem {
  content: PreviewLine;
  checked?: boolean;
  taskOffset?: number;
  children: PreviewBlock[];
}

const MAX_NESTING = 12;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const QUOTE = /^ {0,3}>[ \t]?/;
const LIST = /^( {0,3}(?:[-+*]|(\d{1,9})[.)])[ \t]+)(?:\[([ xX])\](?:[ \t]+|$))?/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+/;
const DEFINITION = /^\[\^([^\]]+)\]:[ \t]*/;

export function markdownBodyStart(content: string): number {
  const header = /^\uFEFF?---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*(?:\r?\n|$)/.exec(content);
  return header?.[0].length ?? (content.startsWith("\uFEFF") ? 1 : 0);
}

function sourceLines(content: string, links: NoteLinkSpan[], start: number): PreviewLine[] {
  const firstLine = content.slice(0, start).split("\n").length;
  let nextLink = 0;
  return content.slice(start).split("\n").map((raw, index) => {
    const text = raw.replace(/\r$/, "");
    const first = nextLink;
    while (nextLink < links.length && links[nextLink].start < start + raw.length) nextLink++;
    const line = { text, start, number: firstLine + index, links: links.slice(first, nextLink) };
    start += raw.length + 1;
    return line;
  });
}

function slice(line: PreviewLine, from: number, to = line.text.length): PreviewLine {
  return { ...line, start: line.start + from, text: line.text.slice(from, to) };
}

function closesFence(text: string, marker: string): boolean {
  const match = FENCE.exec(text);
  return !!match && match[1].startsWith(marker) && !match[2].trim();
}

export function insideCodeFence(content: string, position: number): boolean {
  let marker: string | undefined;
  for (const line of content.slice(markdownBodyStart(content), position).split(/\r?\n/)) {
    if (!marker) marker = FENCE.exec(line)?.[1];
    else if (closesFence(line, marker)) marker = undefined;
  }
  return !!marker;
}

export function parseMarkdownPreview(content: string, links: NoteLinkSpan[] = [], start = markdownBodyStart(content)) {
  const definitions = new Map<string, PreviewLine[]>();
  const blocks = parseBlocks(sourceLines(content, links, start), definitions);
  const footnotes = new Map<string, string>();
  for (const [id, parts] of definitions) {
    footnotes.set(id, parts.map((part) => part.text.trim()).join(" ").trim());
  }
  return { blocks, definitions, footnotes };
}

function parseBlocks(lines: PreviewLine[], definitions?: Map<string, PreviewLine[]>, depth = 0): PreviewBlock[] {
  const blocks: PreviewBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i++];
    if (!line.text.trim()) continue;

    const fence = FENCE.exec(line.text);
    if (fence) {
      const body: string[] = [];
      while (i < lines.length && !closesFence(lines[i].text, fence[1])) body.push(lines[i++].text);
      if (i < lines.length) i++;
      const language = fence[2].trim().split(/\s+/, 1)[0] || undefined;
      blocks.push({ kind: "code", language, text: body.join("\n"), line: line.number });
      continue;
    }

    const definition = DEFINITION.exec(line.text);
    const id = definition?.[1].trim();
    if (definitions && definition && id) {
      const parts = [slice(line, definition[0].length)];
      while (i < lines.length) {
        const next = lines[i];
        if (!next.text.trim()) {
          i++;
          continue;
        }
        const indent = /^(?: {2,}|\t)(?=\S)/.exec(next.text);
        if (!indent || FENCE.test(next.text)) break;
        parts.push(slice(next, indent[0].length));
        i++;
      }
      definitions.set(id, parts);
      continue;
    }

    const heading = HEADING.exec(line.text);
    if (heading) {
      const title = slice(line, heading[0].length);
      title.text = title.text.replace(/[ \t]+#+[ \t]*$/, "").trimEnd();
      blocks.push({ kind: "heading", level: heading[1].length, title });
      continue;
    }

    const quote = QUOTE.exec(line.text);
    if (quote && depth < MAX_NESTING) {
      const quoted = [slice(line, quote[0].length)];
      while (i < lines.length) {
        const prefix = QUOTE.exec(lines[i].text);
        if (!prefix) break;
        quoted.push(slice(lines[i++], prefix[0].length));
      }
      blocks.push({ kind: "quote", blocks: parseBlocks(quoted, undefined, depth + 1) });
      continue;
    }

    const list = readList(lines, i - 1, depth);
    if (list) {
      blocks.push(list.block);
      i = list.next;
      continue;
    }

    const table = lines[i] && tableHeader(line, lines[i]);
    if (table) {
      i++;
      while (i < lines.length) {
        const { text } = lines[i];
        if (HEADING.test(text) || FENCE.test(text) || QUOTE.test(text) || LIST.test(text) || DEFINITION.test(text)) break;
        const row = tableRow(lines[i]);
        if (!row) break;
        table.rows.push(row);
        i++;
      }
      blocks.push(table);
      continue;
    }

    const previous = blocks.at(-1);
    if (previous?.kind === "paragraph" && previous.lines.at(-1)!.number === line.number - 1) {
      previous.lines.push(line);
    } else {
      blocks.push({ kind: "paragraph", lines: [line] });
    }
  }
  return blocks;
}

function readList(lines: PreviewLine[], i: number, depth: number) {
  let marker = LIST.exec(lines[i].text);
  if (!marker) return;
  const ordered = marker[2] !== undefined;
  const start = ordered ? Number(marker[2]) : undefined;
  const items: ListItem[] = [];
  while (marker && (marker[2] !== undefined) === ordered) {
    const [full, prefix, , task] = marker;
    const content = slice(lines[i++], full.length);
    const checked = task === undefined ? undefined : task !== " ";
    const nested: PreviewLine[] = [];
    const indent = " ".repeat(prefix.length);
    while (depth < MAX_NESTING && i < lines.length) {
      const next = lines[i];
      if (next.text.startsWith(indent)) nested.push(slice(next, indent.length));
      else if (next.text.startsWith("\t")) nested.push(slice(next, 1));
      else if (!next.text.trim()) nested.push(next);
      else break;
      i++;
    }
    const children = nested.length ? parseBlocks(nested, undefined, depth + 1) : [];
    const taskOffset = task === undefined ? undefined : content.start - full.length + prefix.length + 1;
    items.push({ content, checked, taskOffset, children });
    marker = i < lines.length ? LIST.exec(lines[i].text) : null;
  }
  return { block: { kind: "list" as const, start, items }, next: i };
}

function tableHeader(line: PreviewLine, delimiter: PreviewLine): TableBlock | undefined {
  if (!/^[ \t:|-]+$/.test(delimiter.text)) return;
  const dividers = tableRow(delimiter);
  if (!dividers?.every(({ text }) => /^:?-+:?$/.test(text))) return;
  const header = tableRow(line);
  if (!header || header.length !== dividers.length) return;
  const align: TableBlock["align"] = dividers.map(({ text }) => {
    if (text.startsWith(":")) return text.endsWith(":") ? "center" : "left";
    return text.endsWith(":") ? "right" : undefined;
  });
  return { kind: "table", header, align, rows: [] };
}

// Both cell splitting and inline rendering must treat code spans as opaque.
function withCodeSpans(tokens: RegExp): RegExp {
  const code = /(?<!`)(?<ticks>`+)(?!`)(?<code>.+?)(?<!`)\k<ticks>(?!`)/;
  return new RegExp(`${code.source}|${tokens.source}`, "g");
}

export const INLINE_TOKEN = withCodeSpans(/\\\||\[\^(?<id>[^\]]+)\]|\*\*(?<strong>[^*`\n]+)\*\*|~~(?<strike>[^~`\n]+)~~/);
const CELL_TOKEN = withCodeSpans(/\\[\\|]|\[\[[^\[\]]+\]\]|\|/);

function tableRow(line: PreviewLine): PreviewLine[] | undefined {
  if (!line.text.includes("|")) return;
  const cells: PreviewLine[] = [];
  let start = 0;
  let firstLink = 0;
  let nextLink = 0;
  function addCell(end: number, endLink: number) {
    const raw = line.text.slice(start, end);
    const from = start + raw.length - raw.trimStart().length;
    const cell = slice(line, from, from + raw.trim().length);
    cell.links = line.links.slice(firstLink, endLink);
    cells.push(cell);
    firstLink = endLink;
  }
  for (const token of line.text.matchAll(CELL_TOKEN)) {
    if (token[0] !== "|") continue;
    const offset = line.start + token.index;
    while (nextLink < line.links.length && line.links[nextLink].end <= offset) nextLink++;
    if (line.links[nextLink]?.start <= offset) continue;
    addCell(token.index, nextLink);
    start = token.index + 1;
  }
  if (start === 0) return;
  addCell(line.text.length, line.links.length);
  if (!cells[0].text) cells.shift();
  if (!cells.at(-1)?.text) cells.pop();
  return cells.length ? cells : undefined;
}
