import { parseNote, suggestLocalTags } from "@knowledge-agent/core";
import type { AgentAttachment } from "./types";

const MAX_FILES = 8;
const TAG_TEXT_LIMIT = 24_000;
const EXCERPT_LENGTH = 128;

interface SourceLine {
  number: number;
  text: string;
}

export function offlineAttachmentAnswer(input: string, attachments: AgentAttachment[], locale: "zh-CN" | "en"): string {
  const zh = locale === "zh-CN";
  const help = zh
    ? "离线模式只读。可试试：总结附件、提取关键词或标签、查找「要查的词」。"
    : 'Offline mode is read-only. Try: Summarize attachments, Extract keywords or tags, or Find "a phrase".';
  const request = compact(cleanText(input));
  const query = searchTerm(request);
  const summary = query === undefined && /总结|摘要|概括|概述|归纳|要点|梳理|主要内容|\b(?:summari[sz]e|summary|summaries|overview|key points|main points)\b/i.test(request);
  const tags = query === undefined && /关键[词字]|标签|分类|\b(?:key ?words?|tags?|classify|categori[sz]e)\b/i.test(request);
  const files = [];
  for (const attachment of attachments) {
    if (attachment.kind === "image") continue;
    const text = cleanText(attachment.content);
    if (!text.trim()) continue;
    files.push({ name: attachment.name, text, truncated: attachment.truncated });
    if (files.length > MAX_FILES) break;
  }
  if (!files.length) return (zh ? "没有可读取的附件文字。" : "No readable attachment text. ") + help;
  if (query && query.length > EXCERPT_LENGTH) {
    return (zh ? "检索词过长，请缩短后重试。" : "Please use a shorter search phrase. ") + help;
  }
  if (!query && !summary && !tags) return help;

  const heading = zh
    ? "离线只读：仅从附件原文摘录，非 AI 生成。"
    : "Offline, read-only: excerpts from the supplied text, not an AI summary.";
  const result = [heading];
  if (files.length > MAX_FILES) result.push(zh ? "仅处理前 8 个文字附件。" : "Only the first 8 text attachments are included.");
  if (query) result.push(zh ? "每个附件最多显示前 3 个匹配行。" : "Showing up to 3 matching lines per attachment.");

  // Treat even punctuation in a search phrase as literal text.
  const pattern = query ? new RegExp(literal(query), "iu") : undefined;
  const cite = (n: number) => zh ? `第 ${n} 行` : `Line ${n}`;
  for (const [index, file] of files.slice(0, MAX_FILES).entries()) {
    const name = compact(cleanText(file.name).split(/[/\\]/).at(-1) ?? "");
    // Drop blank padding for core only, retaining Markdown indentation and original citation offsets.
    const tagText = tags ? file.text.replace(/^\s*\n/, "").trimEnd() : "";
    const partial = file.truncated || tagText.length > TAG_TEXT_LIMIT;
    const notice = partial ? (zh ? "（文字已截断）" : " (text truncated)") : "";
    result.push(`\n${index + 1}. ${excerpt(name, 64) || (zh ? "未命名附件" : "Unnamed attachment")}${notice}`);

    // Number before discarding blanks; never search a shortened preview.
    const lines = file.text.split("\n").map((line, i) => ({ number: i + 1, text: compact(line) }))
      .filter((line) => line.text);
    if (pattern) {
      let hits = 0;
      for (const line of lines) {
        const match = pattern.exec(line.text);
        if (!match) continue;
        const context = excerpt(line.text, EXCERPT_LENGTH, match.index, match[0].length);
        result.push(`- ${cite(line.number)}: ${context}`);
        if (++hits === 3) break;
      }
      if (!hits) result.push(zh ? "在可读文字中未找到匹配项。" : "No matches in the available text.");
    }
    if (summary) {
      const selected = summaryLines(lines, tags ? 2 : 3);
      if (!selected.length && !tags) result.push((zh ? "没有可摘录的正文。" : "No body text to quote. ") + help);
      for (const line of selected) {
        result.push(`- ${cite(line.number)}: ${excerpt(line.text, EXCERPT_LENGTH)}`);
      }
    }
    if (tags) {
      const labels = citedTags(tagText, lines, summary ? 3 : 5, cite);
      result.push(labels.length
        ? (zh ? "关键词/标签：" : "Keywords/tags: ") + labels.join(zh ? "、" : ", ")
        : (zh ? "没有足够依据提取标签。" : "No supported tags."));
    }
  }
  return result.join("\n");
}

function cleanText(value: string): string {
  return value.replace(/\r\n?|\u2028|\u2029/g, "\n")
    .replace(/[\p{Cs}\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069\ufffd]/gu, " ");
}

function compact(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function searchTerm(request: string): string | undefined {
  const command = /(?:查找|搜索|检索|搜一下|查一下|\b(?:find|search|look up|locate)\b)\s*[:：]?\s*(.*)$/i.exec(request);
  if (!command) return undefined;
  const term = command[1]
    .replace(/^(?:一下|(?:附件|文件|文档)[中里内]的?)\s*/, "")
    .replace(/^(?:关键[词字]|词)\s*[:：]\s*/, "")
    .replace(/^(?:(?:in )?(?:the |these |my )?(?:attached )?(?:attachments?|files?|documents?) )?for(?: |$)/i, "")
    .replace(/ in (?:the |these |my )?(?:attached )?(?:attachments?|files?|documents?)[.?!]?$/i, "")
    .trim();
  return term.replace(/^["'“‘「『](.*)["'”’」』][.。?!？！]?$/, "$1").trim();
}

function excerpt(text: string, length: number, position = 0, matchLength = 0): string {
  if (text.length <= length) return text;
  const start = Math.max(0, Math.min(text.length - length, position - Math.floor((length - matchLength) / 2)));
  const end = start + length;
  const slice = text.slice(start, end).replace(/\p{Cs}/gu, "");
  return (start ? "…" : "") + slice + (end < text.length ? "…" : "");
}

function summaryLines(lines: SourceLine[], limit: number): SourceLine[] {
  const headerEnd = lines[0]?.text === "---" ? lines.findIndex((line, i) => i > 0 && line.text === "---") : -1;
  const body = lines.slice(headerEnd + 1);
  const selected: SourceLine[] = [];
  for (const line of body) {
    if (selected.some((item) => item.text === line.text)) continue;
    selected.push(line);
    if (selected.length === limit) break;
  }
  const conclusion = body.find((line) => /^(?:#+\s*)?(?:结论|决定|小结|总结|conclusion|decision|summary)[:：\s]/i.test(line.text));
  if (conclusion && !selected.includes(conclusion)) selected[limit - 1] = conclusion;
  return selected;
}

function citedTags(text: string, lines: SourceLine[], limit: number, cite: (n: number) => string): string[] {
  // An empty path keeps the filename out of core's fallback title and tag scores.
  const content = text.slice(0, TAG_TEXT_LIMIT).replace(/[\ud800-\udbff]$/, "");
  const note = parseNote({ path: "", content });
  const labels: string[] = [];
  for (const tag of suggestLocalTags(note, 1)) {
    if (tag.length > 40 || compact(cleanText(tag)) !== tag) continue;
    const start = /^\w/.test(tag) ? "\\b" : "";
    const end = /\w$/.test(tag) ? "\\b" : "";
    const term = new RegExp(start + literal(tag) + end, "iu");
    const source = lines.find((line) => term.test(line.text));
    if (!source) continue;
    labels.push(`${tag} (${cite(source.number)})`);
    if (labels.length === limit) break;
  }
  return labels;
}
