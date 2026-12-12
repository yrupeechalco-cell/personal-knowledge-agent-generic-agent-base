import { isMarkdownFile, normalizePath, noteTitleFromPath } from "./path";
import { markdownTokenPattern, maskMarkdownCode, scanNoteTags } from "./parserTags";
import { parseFrontmatter } from "./propertiesFrontmatter";
import { safetyDecisionForPath } from "./safety";
import type { NoteFile, ParsedLink, ParsedNote } from "./types";

const WIKILINK_RE = /(?<embed>!)?\[\[(?<wiki>[^\]\r\n]+)\]\]/g;
const MARKDOWN_LINK_RE = /(?<!!)\[(?<label>[^\[\]\r\n]+)\]\((?<href>(?:[^()\r\n]|\([^()\r\n]*\))+)\)/;
const LINK_TOKEN = markdownTokenPattern(/\\[\\\[]/, WIKILINK_RE, MARKDOWN_LINK_RE);
const MARKDOWN_IMAGE_RE = /!\[(?<alt>[^\[\]\r\n]*)\]\((?<image>(?:[^()\r\n]|\([^()\r\n]*\))+)\)/;
const PREVIEW_TOKEN = markdownTokenPattern(/\\[\\!\[]/, WIKILINK_RE, MARKDOWN_LINK_RE, MARKDOWN_IMAGE_RE);
const INVALID_IMAGE_PART = /[\p{Cc}\p{Cs}\p{Bidi_Control}<>:"|?*#]|^\s|[.\s]$|%[\da-f]{2}/iu;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i;
const EXTERNAL = /^(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i;
const HEADING_RE = /^#{1,6}\s+(.+)$/gm;

export interface NoteLinkSpan extends ParsedLink {
  start: number;
  end: number;
  imagePath?: string;
  unresolved?: "missing-name" | "ambiguous" | "path";
}

export function parseNote(file: NoteFile): ParsedNote {
  const normalizedPath = normalizePath(file.path);
  const { body, frontmatter } = parseFrontmatter(file.content);
  const { tags, outsideBlocks, prose } = scanNoteTags(body, frontmatter);
  const title = titleFromBodyOrPath(outsideBlocks, normalizedPath);
  const headings = [...outsideBlocks.matchAll(HEADING_RE)].map((match) => match[1].trim());
  const links = scanProseLinks(prose, file.content.length - body.length);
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

// Merge in source order without mutating indexed spans or creating new note relationships.
export function notePreviewLinkSpans(note: ParsedNote): NoteLinkSpan[] {
  const links = noteLinkSpans(note);
  if (!note.content.includes("![")) return links;
  const { body } = parseFrontmatter(note.content);
  const offset = note.content.length - body.length;
  const preview: NoteLinkSpan[] = [];
  let next = 0;
  for (const match of maskMarkdownCode(body).matchAll(PREVIEW_TOKEN)) {
    const { embed, wiki, image, alt } = match.groups!;
    if (!embed && !image) continue;
    let target: string;
    try {
      target = decodeURIComponent(image ?? wiki.split("|", 1)[0]);
    } catch {
      continue;
    }
    const imagePath = localImagePath(note.path, target, Boolean(image));
    if (!imagePath) continue;

    const start = offset + match.index;
    const end = start + match[0].length;
    while (next < links.length && links[next].end <= start) preview.push(links[next++]);
    const link = links[next];
    if (embed) {
      if (link?.type === "embed" && link.start === start && link.end === end) {
        preview.push({ ...link, imagePath });
        next++;
      }
    } else if (!link || link.start >= end) {
      preview.push({
        start, end, type: "markdown", raw: target, target: normalizePath(target),
        alias: alt.trim() || undefined, imagePath
      });
    }
  }
  return preview.concat(links.slice(next));
}

function localImagePath(source: string, target: string, markdown: boolean): string | undefined {
  // normalizePath strips leading separators, including Windows rooted and UNC prefixes.
  const path = target.replace(/\\/g, "/");
  if (path.startsWith("/") || !/\.(?:png|jpe?g|webp|gif)$/i.test(path)) return;
  const relative = markdown || /^\.{1,2}\//.test(path);
  const base = relative ? source.slice(0, source.lastIndexOf("/") + 1) : "";
  const parts: string[] = [];
  for (const part of (base + path).split("/")) {
    if (part === ".") continue;
    if (part === "..") {
      if (!parts.pop()) return;
      continue;
    }
    if (!part || part.length > 255 || INVALID_IMAGE_PART.test(part) || WINDOWS_DEVICE.test(part)) return;
    if (!safetyDecisionForPath(part).allowed) return;
    parts.push(part);
  }
  return parts.join("/");
}

export function scanMarkdownLinks(body: string, offset = 0): NoteLinkSpan[] {
  return scanProseLinks(maskMarkdownCode(body), offset);
}

function scanProseLinks(body: string, offset: number): NoteLinkSpan[] {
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
