import { ensureMarkdownPath, isMarkdownFile, normalizePath, noteTitleFromPath } from "./path";
import { scanNoteTags } from "./parserTags";
import { parseFrontmatter } from "./propertiesFrontmatter";
import type { NoteFile, ParsedLink, ParsedNote } from "./types";

const WIKILINK_RE = /(!)?\[\[([^\]\n]+)\]\]/g;
const MARKDOWN_LINK_RE = /(?<!!)\[[^\]\n]+\]\(([^)\n]+?\.md(?:#[^)]+)?)\)/g;
const HEADING_RE = /^#{1,6}\s+(.+)$/gm;

export function parseNote(file: NoteFile): ParsedNote {
  const normalizedPath = normalizePath(file.path);
  const { body, frontmatter } = parseFrontmatter(file.content);
  const { tags, outsideBlocks } = scanNoteTags(body, frontmatter);
  const title = titleFromBodyOrPath(outsideBlocks, normalizedPath);
  const headings = [...outsideBlocks.matchAll(HEADING_RE)].map((match) => match[1].trim());
  const links = [...parseWikiLinks(body), ...parseMarkdownLinks(body)];
  const excerpt = body
    .replace(HEADING_RE, "")
    .replace(WIKILINK_RE, "$2")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);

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

function titleFromBodyOrPath(body: string, path: string): string {
  const heading = /^#\s+(.+)$/m.exec(body);
  return heading?.[1].trim() || noteTitleFromPath(path);
}

function parseWikiLinks(content: string): ParsedLink[] {
  return [...content.matchAll(WIKILINK_RE)].map((match) => {
    const raw = match[2].trim();
    const [targetAndHeading, alias] = raw.split("|").map((part) => part.trim());
    const [target, heading] = targetAndHeading.split("#").map((part) => part.trim());
    return {
      type: match[1] ? "embed" : "wikilink",
      raw,
      target: normalizePath(target),
      alias: alias || undefined,
      heading: heading || undefined
    };
  });
}

function parseMarkdownLinks(content: string): ParsedLink[] {
  return [...content.matchAll(MARKDOWN_LINK_RE)].map((match) => {
    const raw = decodeURIComponent(match[1].trim());
    const [target, heading] = raw.split("#").map((part) => part.trim());
    return {
      type: "markdown",
      raw,
      target: isMarkdownFile(target) ? normalizePath(target) : ensureMarkdownPath(target),
      heading: heading || undefined
    };
  });
}
