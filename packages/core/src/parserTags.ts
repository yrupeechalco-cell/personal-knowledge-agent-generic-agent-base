import { aliasKey } from "./propertiesFrontmatter";
import type { ParsedNote } from "./types";

export const TAG_KEYS = ["tags", "tag", "keywords", "keyword", "标签", "关键词", "关键字"];

export function frontmatterTags(frontmatter: ParsedNote["frontmatter"]): string[] {
  const tags: string[] = [];
  for (const [key, value] of Object.entries(frontmatter)) {
    if (!TAG_KEYS.includes(aliasKey(key))) continue;
    if (Array.isArray(value)) tags.push(...value);
    else tags.push(...String(value).split(/[,，;；、\n]|\s+(?=#)/u));
  }
  return tags;
}

export function normalizeTagKey(tag: string): string {
  return tag.trim().replace(/^#+/, "").replace(/\s+/g, " ").toLocaleLowerCase();
}

export function uniqueTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().replace(/^#+/, "").trim();
    const key = normalizeTagKey(tag);
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
}

const QUOTE = /^ {0,3}> ?/;
const LIST = /^( {0,3}(?:[-+*]|\d{1,9}[.)]))( {1,4}(?! )| |$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CODE_SPAN = /(?<!`)(?<ticks>`+)(?!`)[\s\S]*?(?<!`)\k<ticks>(?!`)/;
const BLOCK = /<!--[\s\S]*?(?:-->|(?![\s\S]))|%%[\s\S]*?%%|<pre\b[^>]*>[\s\S]*?<\/pre>/;
const HTML_CODE = /<code\b[^>]*>[\s\S]*?<\/code>/;
const LITERAL_START = new RegExp(CODE_SPAN.source + "|<!--|%%|<(?:pre|code)\\b", "gi");
const LITERAL = new RegExp(BLOCK.source + "|" + HTML_CODE.source, "iy");

// A quote needs a fresh '>' on each line. List items continue at their content indent.
function codeLineReader() {
  const containers: string[] = [];
  let fence = "";
  return (line: string) => {
    if (line.includes("\t")) {
      let added = 0;
      line = line.replace(/\t/g, (_, i) => {
        const width = 4 - (i + added) % 4;
        added += width - 1;
        return " ".repeat(width);
      });
    }
    let depth = 0;
    for (const indent of containers) {
      if (indent === ">") {
        const quote = QUOTE.exec(line);
        if (!quote) break;
        line = line.slice(quote[0].length);
      } else {
        if (!line.startsWith(indent) && line.trimStart()) break;
        line = line.slice(indent.length);
      }
      depth++;
    }
    if (depth < containers.length) {
      containers.length = depth;
      fence = "";
    }
    // Inside a fence even a list or quote marker is literal, not another container.
    if (fence) {
      const marker = FENCE.exec(line);
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = "";
      return true;
    }
    for (;;) {
      const quote = QUOTE.exec(line);
      const prefix = quote ?? LIST.exec(line);
      if (!prefix) break;
      containers.push(quote ? ">" : " ".repeat(prefix[1].length + (prefix[2].length || 1)));
      line = line.slice(prefix[0].length);
    }
    if (line.startsWith("    ")) return true;
    const marker = FENCE.exec(line);
    if (marker && (marker[1][0] === "~" || !marker[2].includes("`"))) fence = marker[1];
    return Boolean(fence);
  };
}

function mayContainCode(body: string) {
  return body.includes("```") || body.includes("~~~") || body.includes("    ") || body.includes("\t");
}

export function visitMarkdownLines(
  body: string,
  visit: (line: string, index: number, offset: number, code: boolean) => void
) {
  const isCode = mayContainCode(body) ? codeLineReader() : undefined;
  const checkLiterals = isCode && (body.includes("<") || body.includes("%%"));
  let literalEnd = 0;
  const first = body.startsWith("\uFEFF") ? 1 : 0;
  for (let start = first, index = 0; start < body.length; index++) {
    const lf = body.indexOf("\n", start);
    const end = lf < 0 ? body.length : lf;
    const stop = body[end - 1] === "\r" ? end - 1 : end;
    const line = body.slice(start, stop);
    const code = isCode && start >= literalEnd && isCode(line);
    // A multiline comment or HTML literal owns its inner delimiters, and vice versa.
    if (checkLiterals && !code && stop > literalEnd && (line.includes("<") || line.includes("%%"))) {
      for (const marker of line.matchAll(LITERAL_START)) {
        if (marker.groups?.ticks || start + marker.index < literalEnd) continue;
        LITERAL.lastIndex = start + marker.index;
        if (LITERAL.test(body)) literalEnd = LITERAL.lastIndex;
      }
    }
    visit(line, index, start, Boolean(code));
    start = end + 1;
  }
}

// Keep original UTF-16 offsets and line numbers for preview, rename and tag edits.
export function maskMarkdownCode(body: string): string {
  if (!mayContainCode(body)) return body;
  let result = "";
  let cursor = 0;
  visitMarkdownLines(body, (line, _, start, code) => {
    if (!code) return;
    result += body.slice(cursor, start) + " ".repeat(line.length);
    cursor = start + line.length;
  });
  return cursor ? result + body.slice(cursor) : body;
}

const INLINE = /\[\[[^\]\n]*\]\]|\]\([^\n)]*\)/;
const HASHTAG = /(?<=^|[\s,，。！？、；：;（【“「])#[\p{L}\p{M}\p{N}_/-]+/u;
const TOKEN = markdownTokenPattern(INLINE, HASHTAG);

export function markdownTokenPattern(...tokens: RegExp[]): RegExp {
  const parts = [BLOCK, CODE_SPAN, HTML_CODE, ...tokens];
  return new RegExp(parts.map((part) => part.source).join("|"), "gimu");
}

function inlineTag(token: string): string {
  if (!token.startsWith("#")) return "";
  const tag = token.slice(1);
  if (!/[\p{L}_]/u.test(tag) || /^(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(tag)) return "";
  return tag;
}

export function scanNoteTags(body: string, frontmatter: ParsedNote["frontmatter"]) {
  const candidates = frontmatterTags(frontmatter);
  const prose = maskMarkdownCode(body);
  const outsideBlocks = prose.replace(TOKEN, (raw) => {
    if (BLOCK.test(raw)) return "\n";
    const tag = inlineTag(raw);
    if (tag) candidates.push(tag);
    return raw;
  });
  return { tags: uniqueTags(candidates).sort(), outsideBlocks, prose };
}

export function filterBodyTags(body: string, nextKeys: Set<string>): string {
  let result = "";
  let cursor = 0;
  for (const match of maskMarkdownCode(body).matchAll(TOKEN)) {
    const tag = inlineTag(match[0]);
    if (!tag || nextKeys.has(normalizeTagKey(tag))) continue;
    result += body.slice(cursor, match.index);
    cursor = match.index + match[0].length;
  }
  return result + body.slice(cursor);
}

export function textForTagCloud(content: string): string {
  return maskMarkdownCode(content).replace(TOKEN, (raw) => raw.startsWith("[[") ? raw : " ");
}
