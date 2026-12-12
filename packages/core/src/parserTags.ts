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

// Consume literal Markdown before inspecting hashtags. Keep the original spans for edits.
const FENCE = /^(?: {0,3}> ?)* {0,3}(?<fence>`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^(?: {0,3}> ?)* {0,3}\k<fence>[`~]*[ \t]*$|(?![\s\S]))/;
const CODE_SPAN = /(?<!`)(?<ticks>`+)(?!`)[\s\S]*?(?<!`)\k<ticks>(?!`)/;
const BLOCK = /^(?: {4}|\t)[^\n]*|<!--[\s\S]*?(?:-->|(?![\s\S]))|%%[\s\S]*?%%|<pre\b[^>]*>[\s\S]*?<\/pre>/;
const HTML_CODE = /<code\b[^>]*>[\s\S]*?<\/code>/;
const INLINE = /\[\[[^\]\n]*\]\]|\]\([^\n)]*\)/;
const HASHTAG = /(?<=^|[\s,，。！？、；：;（【“「])#[\p{L}\p{M}\p{N}_/-]+/u;
const TOKEN = markdownTokenPattern(INLINE, HASHTAG);

export function markdownTokenPattern(...tokens: RegExp[]): RegExp {
  const parts = [FENCE, BLOCK, CODE_SPAN, HTML_CODE, ...tokens];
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
  const outsideBlocks = body.replace(TOKEN, (raw, fence) => {
    if (fence || BLOCK.test(raw)) return "\n";
    const tag = inlineTag(raw);
    if (tag) candidates.push(tag);
    return raw;
  });
  return { tags: uniqueTags(candidates).sort(), outsideBlocks };
}

export function filterBodyTags(body: string, nextKeys: Set<string>): string {
  return body.replace(TOKEN, (raw) => {
    const tag = inlineTag(raw);
    return tag && !nextKeys.has(normalizeTagKey(tag)) ? "" : raw;
  });
}

export function textForTagCloud(content: string): string {
  return content.replace(TOKEN, (raw) => raw.startsWith("[[") ? raw : " ");
}
