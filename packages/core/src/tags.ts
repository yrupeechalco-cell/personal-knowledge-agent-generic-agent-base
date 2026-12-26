import {
  filterBodyTags, markdownTokenPattern, maskMarkdownCode, normalizeTagKey, TAG_KEYS, textForTagCloud, uniqueTags
} from "./parserTags";
import { parseFrontmatter } from "./propertiesFrontmatter";
import type { ParsedNote } from "./types";

export { normalizeTagKey };

export type TagGranularity = 1 | 2 | 3 | 4 | 5;
export type KnowledgeTagKind = "concept" | "method" | "entity" | "evidence";

export interface TagCloudItem {
  name: string;
  kind: KnowledgeTagKind;
  weight: number;
  occurrences: number;
  existing: boolean;
}

export interface TagCandidate {
  name: string;
  kind: KnowledgeTagKind;
  source: "title" | "body";
  excerpt: string;
}

const TARGET_COUNTS: Record<TagGranularity, number> = { 1: 5, 2: 9, 3: 14, 4: 22, 5: 32 };
const STOP_WORDS = new Set([
  "一个", "一种", "一些", "这个", "那个", "这些", "那些", "可以", "可能", "需要", "进行", "通过", "以及", "其中", "因为", "所以",
  "如果", "但是", "然后", "已经", "没有", "不是", "什么", "怎么", "如何", "我们", "你们", "他们", "自己", "内容", "资料", "文档",
  "问题", "结果", "部分", "相关", "主要", "当前", "使用", "方法", "本文", "文章", "笔记", "标题", "标签", "介绍", "说明", "示例",
  "例如", "以下", "以上", "包括", "关于", "对于", "其他", "这里", "这样", "这种", "还有", "总结", "摘要",
  "the", "and", "for", "with", "from", "that", "this", "into", "are", "was", "is", "be", "been", "were", "to", "in", "on",
  "at", "of", "as", "or", "an", "by", "it", "its", "we", "you", "they", "their", "our", "these", "those", "there", "not",
  "can", "will", "would", "could", "should", "has", "have", "had", "but", "which", "what", "when", "how", "about", "also",
  "use", "used", "using", "content", "contents", "document", "documents", "note", "notes", "tag", "tags", "method", "methods",
  "problem", "problems", "result", "results", "example", "examples", "introduction", "summary"
]);

interface TagScore {
  name: string;
  score: number;
  occurrences: number;
  existing: boolean;
}

let wordSegmenter: Intl.Segmenter | undefined;

export function tagTargetCount(granularity: TagGranularity, contentLength = 0): number {
  const target = TARGET_COUNTS[granularity];
  if (contentLength < 240) return Math.min(target, 7);
  if (contentLength < 900) return Math.min(target, 14);
  return target;
}

export function buildNoteTagCloud(note: ParsedNote, granularity: TagGranularity): TagCloudItem[] {
  const scores = new Map<string, TagScore>();
  for (const tag of note.tags) addScore(scores, tag, 7.5, true);
  const available = Math.max(0, tagTargetCount(granularity, note.content.length) - scores.size);
  for (const term of extractTerms(note.title)) addScore(scores, term, 4.6);
  for (const heading of note.headings) {
    for (const term of extractTerms(heading)) addScore(scores, term, 2.8);
  }
  for (const term of extractTerms(parseFrontmatter(note.content).body)) addScore(scores, term, 1);

  // Reserve slots, not rank: the cloud stays ordered and weighted by the original scores.
  const ranked: TagScore[] = [];
  for (const item of scores.values()) {
    if (item.existing || item.occurrences >= 2) ranked.push(item);
  }
  ranked.sort((a, b) => b.score - a.score || b.occurrences - a.occurrences || a.name.localeCompare(b.name, "zh-CN"));
  let selected = 0;
  const visible = ranked.filter((item) => item.existing || selected++ < available);
  const maxScore = visible[0]?.score ?? 1;
  const minScore = visible.at(-1)?.score ?? maxScore;
  const spread = Math.max(0.01, maxScore - minScore);

  return visible.map((item) => ({
    name: item.name,
    kind: classifyKnowledgeTag(item.name),
    weight: round(0.24 + ((item.score - minScore) / spread) * 0.76),
    occurrences: item.occurrences,
    existing: item.existing
  }));
}

export function suggestLocalTags(note: ParsedNote, granularity: TagGranularity): string[] {
  return buildNoteTagCloud(note, granularity).map((item) => item.name);
}

export function setNoteTags(content: string, tags: string[]): string {
  const nextTags = uniqueTags(tags);
  const nextKeys = new Set(nextTags.map(normalizeTagKey));
  const { body, update } = parseFrontmatter(content);
  const nextBody = filterBodyTags(body, nextKeys);
  return update([{ key: "tags", aliases: TAG_KEYS, value: nextTags.length ? nextTags : null }], nextBody);
}

export function classifyKnowledgeTag(tag: string): KnowledgeTagKind {
  if (/方法|算法|流程|模型|框架|策略|法则|定理|公式|method|algorithm|workflow|model/i.test(tag)) return "method";
  if (/数据|证据|实验|论文|文献|案例|样本|报告|结论|evidence|data|paper|study/i.test(tag)) return "evidence";
  if (/人|公司|组织|国家|城市|设备|产品|系统|平台|软件|agent|app|github/i.test(tag)) return "entity";
  return "concept";
}

function tagSource(content: string): string {
  return textForTagCloud(content)
    .replace(/!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, "\n$2\n$1\n")
    .replace(/https?:\/\/\S+/g, "\n");
}

export function supportedTagCandidates(note: ParsedNote, candidates: string[]): string[] {
  return Array.from(matchingTags(note, candidates), (item) => item.name);
}

export function reviewTagCandidates(note: ParsedNote, candidates: string[], granularity: TagGranularity): TagCandidate[] {
  const existing = new Set(note.tags.map(normalizeTagKey));
  const available = tagTargetCount(granularity, note.content.length) - existing.size;
  if (available <= 0) return [];
  const additions = uniqueTags(candidates).filter((tag) => !existing.has(normalizeTagKey(tag)));
  const result: TagCandidate[] = [];
  for (const item of matchingTags(note, additions)) {
    result.push(item);
    if (result.length === available) break;
  }
  return result;
}

// Keep removed literals and separate link fields from becoming evidence for a phrase.
const LITERALS = markdownTokenPattern();
function evidenceText(content: string): string {
  return tagSource(maskMarkdownCode(content).replace(LITERALS, "\n")).replace(/[ \t]+/g, " ");
}

function* matchingTags(note: ParsedNote, candidates: string[]): Iterable<TagCandidate> {
  if (!candidates.length) return;
  const title = evidenceText(note.title);
  const text = title + "\n" + evidenceText(parseFrontmatter(note.content).body);
  const source = text.toLowerCase();
  for (const name of candidates) {
    const key = normalizeTagKey(name);
    if (STOP_WORDS.has(key) || !/\p{L}/u.test(key)) continue;
    const index = labelIndex(source, key);
    if (index < 0) continue;
    const start = Math.max(index - 40, text.lastIndexOf("\n", index) + 1);
    const excerpt = text.slice(start, index + key.length + 40).split(/[\r\n]/, 1)[0].trim();
    yield { name, kind: classifyKnowledgeTag(name), source: index < title.length ? "title" : "body", excerpt };
  }
}

// Latin words need boundaries, but a Chinese label can be embedded in a continuous sentence.
function labelIndex(source: string, key: string): number {
  const word = /[\p{Script=Latin}\p{N}]/u;
  const checkStart = word.test(key.charAt(0));
  const checkEnd = word.test(key.charAt(key.length - 1));
  for (let i = source.indexOf(key); i >= 0; i = source.indexOf(key, i + 1)) {
    if (checkStart && word.test(source.charAt(i - 1))) continue;
    if (checkEnd && word.test(source.charAt(i + key.length))) continue;
    return i;
  }
  return -1;
}

function* extractTerms(content: string): Iterable<string> {
  const clean = tagSource(content).replace(/[#*_`>()[\]{}:：;；,.，。!?！？“”'\"/\\|+=-]/g, " ");
  if (typeof Intl === "undefined" || typeof Intl.Segmenter !== "function") {
    for (const [term] of clean.matchAll(/\p{Script=Han}+|[\p{Script=Latin}\p{N}]+/gu)) {
      if (isUsefulTerm(term)) yield term;
    }
    return;
  }
  wordSegmenter ??= new Intl.Segmenter("zh-CN", { granularity: "word" });
  for (const { segment, isWordLike } of wordSegmenter.segment(clean)) {
    if (isWordLike && isUsefulTerm(segment)) yield segment;
  }
}

function isUsefulTerm(term: string): boolean {
  const key = normalizeTagKey(term);
  if (STOP_WORDS.has(key) || /^\d+(?:\.\d+)?$/.test(key)) return false;
  if (/^[a-z]$/i.test(key)) return false;
  if (/^[\p{Script=Han}]$/u.test(key)) return false;
  return /^[\p{L}\p{N}][\p{L}\p{N}_+.-]{1,31}$/u.test(term);
}

function addScore(scores: Map<string, TagScore>, name: string, score: number, existing = false) {
  const key = normalizeTagKey(name);
  if (!key) return;
  const current = scores.get(key);
  if (current) {
    current.score += score;
    current.occurrences++;
  } else {
    scores.set(key, { name, score, occurrences: 1, existing });
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
