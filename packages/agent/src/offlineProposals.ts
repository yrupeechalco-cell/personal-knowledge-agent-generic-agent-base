import {
  getNote, isMarkdownFile, normalizePath, noteLinkSpans, noteTitleFromPath, parseNote, pathStem, safetyDecisionForPath,
  type ParsedNote
} from "@knowledge-agent/core";
import { classifyEdit } from "./permissions";
import type { AgentContext, AgentDiff } from "./types";

function proposalSource({ currentPath, files, index }: AgentContext) {
  const current = getNote(index, currentPath);
  if (!current) return;
  const key = current.path.toLowerCase();
  const matches = files.filter((file) => normalizePath(file.path).toLowerCase() === key);
  if (matches.length !== 1 || matches[0].content !== current.content || normalizePath(matches[0].path) !== current.path) return;

  const before = current.content;
  const newline = before.match(/\r?\n/)?.[0] ?? "\n";
  // The public ParsedNote has the YAML values but not the original body offset.
  let start = before.startsWith("\uFEFF") ? 1 : 0;
  const delimiter = /^---[ \t]*(?:\r?\n|$)/gm;
  const text = before.slice(start);
  if (delimiter.exec(text)?.index === 0) {
    if (!delimiter.exec(text)) return;
    start += delimiter.lastIndex;
  }
  return { current, start, newline };
}

function appendSection(current: ParsedNote, text: string, section: string, newline: string): string | undefined {
  const separated = !text || text === "\uFEFF" || /\n[ \t]*\r?\n$/.test(text);
  const gap = separated ? "" : text.endsWith("\n") ? newline : newline + newline;
  const after = text + gap + section.replace(/\r?\n/g, newline) + (current.content.endsWith("\n") ? newline : "");
  // The core scanner will not expose links swallowed by an open fence or comment.
  const links = noteLinkSpans(parseNote({ path: current.path, content: after }));
  return links.some((link) => link.start >= text.length) ? after : undefined;
}

function proposal({ path, content: before }: ParsedNote, after: string | undefined, summary: string): AgentDiff | undefined {
  if (after === undefined || before === after) return;
  return { path, before, after, summary, ...classifyEdit(before, after, path) };
}

function filenameTitle(current: ParsedNote): string {
  return noteTitleFromPath(current.path).replace(/\[/g, "\\[");
}

export function organizeCurrentNote(context: AgentContext): AgentDiff | undefined {
  const source = proposalSource(context);
  if (!source) return;
  const { current, start, newline } = source;
  const before = current.content;
  let after = before;
  // An empty fallback path distinguishes a real H1 from an H2 named like the file.
  const hasTitle = current.headings.length > 0 && Boolean(parseNote({ path: "", content: before }).title);
  if (!hasTitle) {
    const prefix = before.slice(0, start);
    const body = before.slice(start);
    const gap = start > 1 && !prefix.endsWith("\n") ? newline : "";
    const suffix = body ? newline + newline : before.endsWith("\n") ? newline : "";
    after = prefix + gap + "# " + filenameTitle(current) + suffix + body;
  }
  const hasRelated = current.headings.some((heading) => /^相关链接(?:[ \t]+#+)?$/.test(heading));
  if (!hasRelated) {
    const lines = relatedLinkLines(context, current, "organize");
    if (lines.length) after = appendSection(current, after, ["## 相关链接", ...lines].join("\n"), newline) ?? after;
  }
  return proposal(current, after, "Normalize title and add a related-links section");
}

function mocTitle(current: ParsedNote): string {
  const title = current.title.includes("[") ? filenameTitle(current) : current.title;
  return title + " MOC";
}

export function createMocOutline(context: AgentContext): string {
  const current = getNote(context.index, context.currentPath);
  if (!current) return "No current note.";
  const related = relatedLinkLines(context, current, "moc");
  return related.length ? ["# " + mocTitle(current), "", ...related].join("\n") : "";
}

export function proposeMoc(context: AgentContext, outline: string): AgentDiff | undefined {
  if (!outline.trim()) return;
  const source = proposalSource(context);
  if (!source) return;
  const { current, newline } = source;
  const titles = [mocTitle(current), filenameTitle(current) + " MOC"];
  if (current.headings.some((heading) => titles.includes(heading.replace(/[ \t]+#+$/, "")))) return;
  return proposal(current, appendSection(current, current.content, outline, newline), "Append generated MOC section");
}

function relatedLinkLines({ index, files }: AgentContext, current: ParsedNote, kind: "moc" | "organize"): string[] {
  const targets = new Set<string>();
  for (const edge of index.outlinks.get(current.path) ?? []) {
    if (edge.resolved) targets.add(edge.target);
  }
  if (kind === "moc") {
    for (const edge of index.backlinks.get(current.path) ?? []) {
      if (edge.resolved) targets.add(edge.source);
    }
  }
  targets.delete(current.path);
  if (!targets.size) return [];

  const stems = new Map<string, number>();
  const paths = new Map<string, number>();
  for (const file of files) {
    if (!isMarkdownFile(file.path)) continue;
    const stem = pathStem(file.path);
    const key = normalizePath(file.path).toLowerCase();
    stems.set(stem, (stems.get(stem) ?? 0) + 1);
    paths.set(key, (paths.get(key) ?? 0) + 1);
  }

  const lines: string[] = [];
  for (const path of targets) {
    if (paths.get(path.toLowerCase()) !== 1 || !safetyDecisionForPath(path).allowed) continue;
    if (/[#|\]\r\n]/.test(path)) continue;
    const shared = (stems.get(pathStem(path)) ?? 0) > 1;
    const short = path.slice(0, -3);
    const target = isMarkdownFile(short) || short !== short.trim() ? path : short;
    // A bare name resolves to a sibling first, even when the original link was rooted.
    const root = shared && !path.includes("/") ? "/" : "";
    const alias = kind === "moc" && !shared ? "|" + noteTitleFromPath(path) : "";
    lines.push(`- [[${root}${target}${alias}]]`);
  }
  return lines;
}
