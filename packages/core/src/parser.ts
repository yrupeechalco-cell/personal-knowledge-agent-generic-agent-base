import { isMarkdownFile, normalizePath, noteTitleFromPath } from "./path";
import { markdownTokenPattern, scanNoteTags } from "./parserTags";
import { parseFrontmatter } from "./propertiesFrontmatter";
import type { NoteFile, ParsedLink, ParsedNote } from "./types";

const WIKILINK_RE = /(?<embed>!)?\[\[(?<wiki>[^\]\r\n]+)\]\]/g;
const MARKDOWN_LINK_RE = /(?<!!)\[(?<label>[^\[\]\r\n]+)\]\((?<href>(?:[^()\r\n]|\([^()\r\n]*\))+)\)/;
const LINK_TOKEN = markdownTokenPattern(/\\[\\\[]/, WIKILINK_RE, MARKDOWN_LINK_RE);
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i;
const HEADING_RE = /^#{1,6}\s+(.+)$/gm;

export interface NoteLinkSpan extends ParsedLink {
  start: number;
  end: number;
  unresolved?: "missing-name" | "ambiguous" | "path";
}

export function parseNote(file: NoteFile): ParsedNote {
  const normalizedPath = normalizePath(file.path);
  const { body, frontmatter } = parseFrontmatter(file.content);
  const { tags, outsideBlocks } = scanNoteTags(body, frontmatter);
  const title = titleFromBodyOrPath(outsideBlocks, normalizedPath);
  const headings = [...outsideBlocks.matchAll(HEADING_RE)].map((match) => match[1].trim());
  const links = scanMarkdownLinks(body, file.content.length - body.length);
  const excerpt = firstProseLine(outsideBlocks);

  return {
    ...file,
    path: normalizedPath,
    title,
    frontmatter,
    tags,
    links,
    headings,
    excerpt
  };
}

function firstProseLine(body: string): string {
  for (const [raw] of body.matchAll(/[^\n\r]+/g)) {
    const line = raw.trim();
    if (/^(?:#{1,6}\s|!\[|\[\^.+\]:|\||(?:[-*_]\s*){3,}$)/.test(line)) continue;
    const text = line
      .replace(/^(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?)?/, "")
      .replace(WIKILINK_RE, (_, embed, wiki: string) => {
        const [target, alias] = wiki.split("|");
        return embed ? "" : alias || target.split("#")[0];
      })
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*~\x60]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text) return text.slice(0, 180);
  }
  return "";
}

function titleFromBodyOrPath(body: string, path: string): string {
  const heading = /^#\s+(.+)$/m.exec(body);
  return heading?.[1].trim() || noteTitleFromPath(path);
}

// Positions refer to the original content, including any frontmatter and CRLFs.
export function noteLinkSpans(note: ParsedNote): NoteLinkSpan[] {
  if (note.links.every((link): link is NoteLinkSpan => "start" in link && "end" in link)) return note.links;
  const { body } = parseFrontmatter(note.content);
  return scanMarkdownLinks(body, note.content.length - body.length);
}

export function scanMarkdownLinks(body: string, offset = 0): NoteLinkSpan[] {
  const links: NoteLinkSpan[] = [];
  for (const match of body.matchAll(LINK_TOKEN)) {
    const { wiki, embed, href, label } = match.groups!;
    if (!wiki && !href) continue;
    const raw = (wiki ?? href).trim();
    const [destination, alias] = wiki ? raw.split("|", 2) : [raw, label];
    const hash = destination.indexOf("#");
    const path = (hash < 0 ? destination : destination.slice(0, hash)).trim();
    const fragment = hash < 0 ? "" : destination.slice(hash + 1).trim();
    const target = wiki ? path : decodeLinkPart(path);
    const heading = wiki ? fragment : decodeLinkPart(fragment);
    if (EXTERNAL.test(target) || (!target && !heading)) continue;
    if (href && target && !isMarkdownFile(target)) continue;

    const start = offset + match.index;
    links.push({
      start,
      end: start + match[0].length,
      type: wiki ? (embed ? "embed" : "wikilink") : "markdown",
      raw: wiki ? raw : target + (hash < 0 ? "" : "#" + heading),
      target: normalizePath(target),
      alias: alias?.trim() || undefined,
      heading: heading || undefined
    });
  }
  return links;
}

function decodeLinkPart(value: string): string {
  // Decode each run separately: a literal '%' must not invalidate unrelated escapes.
  return value.replace(/(?:%[\da-f]{2})+/gi, (bytes) => {
    try {
      return decodeURIComponent(bytes);
    } catch {
      return bytes;
    }
  });
}
