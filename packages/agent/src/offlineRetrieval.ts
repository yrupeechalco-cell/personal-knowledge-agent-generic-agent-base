import {
  articleProfileFromNote, ensureMarkdownPath, getNote, isMarkdownFile, normalizeTagKey, noteLinkSpans,
  pathStem, safetyDecisionForPath, setNoteTags, type NoteGraph, type ParsedLinkEdge, type ParsedNote, type VaultIndex
} from "@knowledge-agent/core";
import type { AgentContext, AgentTool } from "./types";

const MAX_RESULTS = 8;
const EXCERPT_LENGTH = 160;
const COURTESY = /^(?:please\s+|(?:请问?|麻烦)?(?:帮我|给我|替我)?\s*)/i;

// A word in a search phrase (e.g. "graph theory") is not a command.
export function offlineShortcut(input: string): string | undefined {
  if (input.startsWith("/")) return input.slice(1).toLowerCase();
  const action = input.replace(COURTESY, "")
    .replace(/^(?:为|给|对|把)?(?:当前|这篇|这份|本)(?:笔记|文档|资料)的?\s*/, "")
    .replace(/[。！!]+$/, "");
  if (/^(?:总结|概括|摘要|summari[sz]e\b|summary\b)/i.test(action)) return "summarize";
  if (/^(?:(?:建议|推荐|生成|查看|显示|给出)?(?:一下|一些)?(?:相关的?)?(?:双链|链接)|(?:suggest\s+)?links?\b)/i.test(action)) return "links";
  if (/^(?:(?:生成|查看|显示|打开)?(?:当前笔记的?)?(?:知识|关系)?图谱|(?:show\s+)?(?:the\s+)?graph)$/i.test(action)) return "graph";
  if (/^(?:(?:创建|生成|新建)(?:一个)?\s*(?:目录|moc)|(?:(?:create|generate)\s+(?:a\s+)?)?moc\b)/i.test(action)) return "moc";
  if (/^(?:整理(?:一下)?(?:当前|这篇|这份|本)?(?:笔记|文档|资料)?|organi[sz]e(?: (?:this |the |current )*note)?)$/i.test(action)) return "organize";
}

function safePath(path: string): boolean {
  return Boolean(path) && !/^(?:[a-z]:|[/\\])|[\p{Cc}\u202a-\u202e\u2066-\u2069]/iu.test(path)
    && safetyDecisionForPath(path).allowed;
}

function plainText(text: string): string {
  return text.replace(/\[(?=\[)/g, "[\u200b").replace(/[\p{Cs}\u202a-\u202e\u2066-\u2069]/gu, "");
}

function citation(note: ParsedNote, index: VaultIndex): string {
  const target = note.path.replace(/\.md$/i, "");
  const title = note.title;
  const ambiguous = index.notes.length !== index.noteByPath.size
    && index.notes.some((other) => other !== note && other.path.toLowerCase() === note.path.toLowerCase());
  if (ambiguous || !target || !title || title.length > EXCERPT_LENGTH || isMarkdownFile(target) || target.trim() !== target
    || /[#|\[\]\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(target + title)) {
    return plainText(note.path);
  }
  return `[[/${target}|${title}]]`;
}

export function graphOverview(raw: string, { index, currentPath, locale }: AgentContext): string {
  const zh = locale !== "en";
  const current = getNote(index, currentPath);
  if (!current || !safePath(current.path)) return zh ? "当前笔记不存在或不可读取。" : "No readable current note.";

  const out = new Set<string>();
  const back = new Set<string>();
  const missing = new Set<string>();
  try {
    const graph: NoteGraph = JSON.parse(raw);
    for (const edge of graph.edges) {
      const outgoing = edge.source === current.path;
      if (!outgoing && edge.target !== current.path) continue;
      const path = outgoing ? edge.target : edge.source;
      if (path === current.path || !safePath(path)) continue;
      const note = edge.resolved && getNote(index, path);
      if (note) (outgoing ? out : back).add(citation(note, index));
      else if (outgoing) missing.add(plainText(path));
    }
  } catch {
    return zh ? "无法读取当前笔记的图谱。" : "Could not read the current note's graph.";
  }
  const result = [(zh ? "链接概览：" : "Link overview: ") + citation(current, index)];
  for (const [label, links] of [
    [zh ? "出链" : "Outgoing links", out], [zh ? "反链" : "Backlinks", back], [zh ? "未解析" : "Unresolved", missing]
  ] as const) {
    if (!links.size) continue;
    const more = links.size > MAX_RESULTS ? " …" : "";
    result.push(`${label} (${links.size}): ${[...links].slice(0, MAX_RESULTS).join(zh ? "、" : ", ")}${more}`);
  }
  if (result.length === 1) result.push(zh ? "没有可展示的链接。" : "No visible links.");
  return result.join("\n");
}

function connectionQuery(input: string): string[] | undefined {
  if (!input.includes("[[") || input.startsWith("/")) return;
  const refs: string[] = [];
  // Match the whole question without treating words inside titles or aliases as intent.
  const question = input.replace(COURTESY, "").replace(/\[\[([^[\]\r\n]+)\]\]/g, (_, ref: string) => {
    refs.push(ref.split(/[#|]/, 1)[0].trim());
    return "@";
  }).replace(/[。？！?!.]+$/, "").trim().replace(/\s+/g, " ");
  if (refs.length !== 2 || !refs.every(Boolean)) return;
  if (/^@[和与跟、]@(?:之间)?(?:有什么|有何|有哪些|有没有|有|如何|怎么|是如何|是怎么|的)(?:联系|关联|关系|连接|链接|最短路径)(?:起来)?(?:的|吗|呢|是什么)?$/.test(question.replaceAll(" ", ""))
    || /^(?:how )?are @ and @ (?:connected|related|linked)(?: to each other)?$/i.test(question)
    || /^(?:how )?is @ (?:connected|related|linked) (?:to|with) @$/i.test(question)
    || /^how does @ (?:connect|relate|link) (?:to|with) @$/i.test(question)
    || /^how do @ and @ (?:connect|relate|link)(?: to each other)?$/i.test(question)
    || /^what (?:connects|links) @ (?:and|to) @$/i.test(question)
    || /^what(?: is|['’]s) the (?:connection|relationship|link|shortest path) between @ and @$/i.test(question)) return refs;
}

// Traverse both directions, but retain the indexed edge so a backlink never reverses its source.
function shortestPath(index: VaultIndex, readable: Map<string, ParsedNote | undefined>, from: string, to: string) {
  const queue = [from];
  const previous = new Map<string, ParsedLinkEdge | undefined>([[from, undefined]]);
  for (const path of queue) {
    if (path === to) break;
    for (const edge of [...(index.outlinks.get(path) ?? []), ...(index.backlinks.get(path) ?? [])]) {
      const next = edge.source === path ? edge.target : edge.source;
      if (!edge.resolved || previous.has(next) || !readable.get(next.toLowerCase())) continue;
      previous.set(next, edge);
      queue.push(next);
    }
  }
  const steps: ParsedLinkEdge[] = [];
  for (let path = to; path !== from;) {
    const edge = previous.get(path);
    if (!edge) return;
    steps.push(edge);
    path = edge.source === path ? edge.target : edge.source;
  }
  return steps.reverse();
}

function linkEvidence(source: ParsedNote, target: string) {
  const spans = noteLinkSpans(source);
  const i = spans.findIndex((link) => link.resolvedPath === target);
  if (i < 0) return;
  const { start, end } = spans[i];
  const before = source.content.slice(0, start);
  const number = 1 + (before.match(/\r\n?|\n/g)?.length ?? 0);
  // Neighboring links may point to excluded notes. Quote just this link and its local prose.
  const left = Math.max(before.lastIndexOf("\n") + 1, before.lastIndexOf("\r") + 1, spans[i - 1]?.end ?? 0);
  const line = source.content.slice(left, spans[i + 1]?.start).split(/\r\n?|\n/, 1)[0];
  const text = snippet(line, start - left, end - start).replace(/\]\(/g, "]\u200b(");
  return { number, text };
}

export function offlineLinkAnswer(input: string, { index, locale }: AgentContext): string | undefined {
  const refs = connectionQuery(input);
  if (!refs) return;
  const zh = locale !== "en";
  const notes = index.notes.filter((note) => safePath(note.path));
  const readable = new Map<string, ParsedNote | undefined>();
  for (const note of notes) {
    const key = note.path.toLowerCase();
    readable.set(key, readable.has(key) ? undefined : note);
  }

  const endpoints: ParsedNote[] = [];
  for (const ref of refs) {
    const key = ensureMarkdownPath(ref).toLowerCase();
    const stem = pathStem(key);
    const exact = /[/\\]/.test(ref);
    const matches = notes.filter((note) => exact ? note.path.toLowerCase() === key
      : pathStem(note.path) === stem || (!isMarkdownFile(ref) && note.title.toLowerCase() === stem));
    if (!matches.length) return zh ? "未找到指定的可读笔记，请检查笔记路径。" : "Note not found. Check the note paths.";
    if (matches.length > 1 && !exact) {
      const paths = matches.slice(0, MAX_RESULTS).map((note) => "/" + plainText(note.path));
      return (zh ? "有同名笔记，请用完整路径指定：" : "Ambiguous note. Specify a full path: ") + paths.join(zh ? "、" : ", ");
    }
    if (!readable.get(matches[0].path.toLowerCase())) {
      return zh ? "存在忽略大小写后同名的路径，无法唯一定位笔记。" : "Ambiguous note path ignoring case.";
    }
    endpoints.push(matches[0]);
  }
  const [from, to] = endpoints;
  if (from === to) return zh ? "两个名称指向同一篇笔记。" : "Both references point to the same note.";
  const steps = shortestPath(index, readable, from.path, to.path);
  const missing = zh ? "在可读笔记中未找到连接这两篇笔记的路径。" : "No link path found in readable notes.";
  if (!steps) return missing;

  let path = from.path;
  let route = citation(from, index);
  const sources: string[] = [];
  for (const edge of steps) {
    const forward = path === edge.source;
    path = forward ? edge.target : edge.source;
    route += (forward ? " → " : " ← ") + citation(getNote(index, path)!, index);
    const source = getNote(index, edge.source)!;
    const hit = linkEvidence(source, edge.target);
    if (!hit) return missing;
    sources.push(quotedLine(source, index, hit, zh));
  }
  const heading = zh ? `最短路径（${steps.length} 条链接）` : `Shortest path (${steps.length} link${steps.length === 1 ? "" : "s"})`;
  return [heading, route, ...sources].join("\n");
}

function quotedLine(note: ParsedNote, index: VaultIndex, hit: { number: number; text: string }, zh: boolean) {
  const location = zh ? `第 ${hit.number} 行` : `Line ${hit.number}`;
  return `- ${citation(note, index)} · ${location}: ${hit.text}`;
}

type Field = "author" | "tag" | "body";

function searchQuery(input: string): { term: string; field?: Field } {
  let term = input.trim();
  if (/^\/search(?:\s|[:：]|$)/i.test(term)) {
    term = term.replace(/^\/search\s*[:：]?\s*/i, "");
  } else {
    term = term.replace(/[。？！?!]+$/, "").replace(COURTESY, "")
      .replace(/^(?:在|从)?(?:我的)?(?:知识库|资料库|笔记|资料|文档)(?:中|里|内)面?[,，、\s]*/, "")
      .replace(/^(?:查找|搜索|检索|搜一?搜|找一?找|搜|查|找|看看)(?:一下)?\s*[:：]?\s*/, "")
      .replace(/^(?:我)?(?:有没有|有没|有哪些|有什么|哪些|哪里|哪篇|什么是)\s*/, "")
      .replace(/^(?:笔记|资料|文档|文章|记录)?(?:里|中)?有?(?:提及|提到|包含|讲到|涉及|写了|记录了)(?:了|过)?\s*/, "")
      .replace(/^有?(?:关于|有关)\s*/, "")
      .replace(/[吗呢]$/, "")
      .replace(/(?:是什么|是什么意思|有哪些|有什么|的定义|怎么理解|写了什么|是怎么说的)$/, "")
      .replace(/(?:的?相关)?(?:的|有哪些|有什么)(?:相关的?)?(?:笔记|文章|文档|资料|记录|内容)$/, "")
      .replace(/^(?:find|search|look up|locate|what is|tell me about)\b\s*[:：]?\s*/i, "")
      .replace(/^(?:(?:in\s+)?(?:my\s+|the\s+)?(?:notes?|documents?|articles?)\s+)?(?:for|about|containing|mentioning)\b\s*/i, "")
      .replace(/^(?:notes?|articles?|documents?) (?:with |written )?(?=tag(?:ged|s)?\b|by\b|author\b)/i, "")
      .replace(/\s+in (?:my |the )?(?:notes?|documents?|articles?|vault)[.]?$/i, "")
      .trim();
  }
  let field: Field | undefined;
  const filter = /^(作者|标签|正文|(?:authors?|tagged|tags?|body|by)\b|#)\s*(?:是|为|[:：=])?\s*/i.exec(term);
  if (filter) {
    field = /作者|author|by/i.test(filter[1]) ? "author" : /正文|body/i.test(filter[1]) ? "body" : "tag";
    term = term.slice(filter[0].length);
  }
  term = term.replace(/^["'“‘「『《](.*)["'”’」』》]$/, "$1").trim();
  return { term: field === "tag" ? normalizeTagKey(term) : term, field };
}

function snippet(raw: string, start: number, length: number): string {
  const left = Math.max(0, Math.min(start - Math.floor((EXCERPT_LENGTH - length) / 2), raw.length - EXCERPT_LENGTH));
  const right = left + EXCERPT_LENGTH;
  return (left ? "…" : "") + plainText(raw.slice(left, right).trim()) + (right < raw.length ? "…" : "");
}

function evidence(note: ParsedNote, pattern: RegExp, field: Field | undefined, term: string) {
  if (!pattern.test(note.content)) return;
  if (field === "author" && !pattern.test(articleProfileFromNote(note).author)) return;
  if (field === "tag" && !note.tags.some((tag) => normalizeTagKey(tag) === term)) return;

  // Parsed metadata identifies the note; only a matching original line can supply a citation.
  const lines = note.content.split(/\r\n?|\n/);
  const headerEnd = /^\uFEFF?---[ \t]*$/.test(lines[0]) ? lines.findIndex((line, i) => i > 0 && /^---[ \t]*$/.test(line)) : -1;
  let property: Field | undefined;
  let withoutTag: string[] | undefined;
  let fallback: { number: number; text: string } | undefined;
  for (const [i, line] of lines.entries()) {
    let offset = 0;
    if (i < headerEnd) {
      const key = /^([^#:\s][^:]*):/.exec(line)?.[1].replace(/["'\s_-]/g, "");
      if (key) {
        offset = line.indexOf(":") + 1;
        property = /^(?:authors?|creator|作者)$/i.test(key) ? "author"
          : /^(?:tags?|keywords?|标签|关键词|关键字)$/i.test(key) ? "tag" : undefined;
      }
      if (!property || (field && field !== property) || /^\s*#/.test(line)) continue;
    } else if (field === "author" || i === headerEnd) {
      continue;
    } else if (field === "tag") {
      // Core removes only real inline tags, not examples in code or comments. Compare
      // the in-memory strings from the end because the YAML may change in length.
      withoutTag ??= setNoteTags(note.content, note.tags.filter((tag) => normalizeTagKey(tag) !== term)).split(/\r\n?|\n/);
      const stripped = withoutTag.at(i - lines.length);
      if (line === stripped) continue;
      while (line[offset] === stripped?.[offset] && offset < line.length) offset++;
    }
    const match = pattern.exec(line.slice(offset));
    if (!match) continue;
    const hit = { number: i + 1, text: snippet(line, offset + match.index, match[0].length) };
    if (!field && (i < headerEnd || /^#{1,6}\s/.test(line))) {
      fallback ??= hit;
      continue;
    }
    return hit;
  }
  return fallback;
}

export const offlineSearchTool: AgentTool = {
  name: "search_notes",
  description: "Quote matching lines from locally indexed notes.",
  run(input, { index, locale }) {
    const zh = locale !== "en";
    const { term, field } = searchQuery(input);
    if (!term || term.length > EXCERPT_LENGTH) {
      return zh ? "请提供简短的检索词，例如 /search 关键词。" : "Enter a short search term, e.g. /search keyword.";
    }
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(field === "tag" ? `(?<![\\p{L}\\p{N}_/-])${literal}(?![\\p{L}\\p{N}_/-])` : literal, "iu");
    const results: string[] = [];
    for (const note of index.notes) {
      if (!safePath(note.path)) continue;
      const hit = evidence(note, pattern, field, term);
      if (!hit) continue;
      results.push(quotedLine(note, index, hit, zh));
      if (results.length === MAX_RESULTS) break;
    }
    if (!results.length) return zh ? "在可检索的本地资料中未找到匹配原文。" : "No matches in the available local notes.";
    const heading = zh ? "本地资料原文摘录" : "Excerpts from local notes";
    return [heading, ...results].join("\n");
  }
};
