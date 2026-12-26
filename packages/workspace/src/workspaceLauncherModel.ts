import {
  articleProfileFromNote, buildVaultIndex, ensureMarkdownPath, normalizePath, noteLinkSpans,
  visitMarkdownLines, type NoteLinkSpan, type ParsedNote
} from "@knowledge-agent/core";

export type WorkspaceLauncherItemKind = "command" | "note" | "search" | "create";

export interface WorkspaceLauncherItem {
  id: string;
  kind: WorkspaceLauncherItemKind;
  label: string;
  detail?: string;
  shortcut?: string;
  keywords?: string[];
  path?: string;
  matchCount?: number;
  line?: number;
}

export function filterLauncherItems(
  items: WorkspaceLauncherItem[],
  query: string,
  recentIds: string[] = []
): WorkspaceLauncherItem[] {
  const normalized = query.trim().toLocaleLowerCase();
  const recentRank = new Map(recentIds.map((id, index) => [id, index]));
  return items
    .map((item, index) => {
      const searchable = [item.id, item.label, item.detail, item.path, ...(item.keywords ?? [])]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase();
      const fuzzyScore = normalized ? fuzzyMatchScore(searchable, normalized) : 1;
      const recent = recentRank.has(item.id) ? Math.max(0, 12 - (recentRank.get(item.id) ?? 12)) : 0;
      return { item, index, score: fuzzyScore ? fuzzyScore + recent : 0 };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map((entry) => entry.item);
}

export function buildQuickSwitcherItems(
  notes: ParsedNote[],
  query: string,
  writable: boolean,
  recentPaths: string[] = []
): WorkspaceLauncherItem[] {
  const term = query.trim().toLocaleLowerCase();
  const pathTerm = normalizePath(term);
  const exactPath = ensureMarkdownPath(query.trim());
  const loweredPath = exactPath.toLocaleLowerCase();
  const recent = new Map(recentPaths.map((path, index) => [path, index]));
  let exactExists = false;
  const filtered: WorkspaceLauncherItem[] = notes
    .map((note) => {
      const sources = noteFields(note);
      let score = term ? 0 : 1;
      for (const source of sources) {
        if (!term) break;
        const needle = source.field === "path" ? pathTerm : term;
        if (!needle) continue;
        const value = source.value.toLocaleLowerCase();
        if (source.field === "path" ? value === loweredPath
          : (source.field === "title" || source.field === "alias") && value === term) {
          exactExists = true;
        }
        const rank = value.includes(needle)
          ? fieldScore(source, needle)
          : Math.min(99, fuzzyMatchScore(value, needle));
        score = Math.max(score, rank);
      }
      return { note, sources, score, recent: recent.get(note.path) ?? recentPaths.length };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.recent - b.recent || (term ? compareNotes(a.note, b.note) : 0))
    .slice(0, 80)
    .map(({ note, sources }) => ({
      id: `note:${note.path}`,
      kind: "note",
      label: note.title,
      detail: note.path,
      path: note.path,
      keywords: sources.filter(({ field }) => field !== "title" && field !== "path").map(({ value }) => value)
    }));
  if (writable && term && !exactExists) {
    filtered.push({
      id: `create:${exactPath}`,
      kind: "create",
      label: "创建新笔记",
      detail: `${query.trim()} · ${exactPath}`,
      path: exactPath
    });
  }
  return filtered.slice(0, 80);
}

const fieldWeights = { title: 600, alias: 500, path: 400, tag: 300, metadata: 200, content: 100 };

interface SearchSource {
  field: keyof typeof fieldWeights;
  value: string;
  key?: string;
}

function noteFields(note: ParsedNote): SearchSource[] {
  const aliases = aliasesForNote(note);
  const fields: SearchSource[] = [
    { field: "title", value: note.title },
    { field: "path", value: note.path },
    ...aliases.map((value) => ({ field: "alias" as const, value })),
    ...note.tags.map((tag) => ({ field: "tag" as const, value: `#${tag}` }))
  ];
  if (!Object.keys(note.frontmatter).length) return fields;

  // Include normalized card values (e.g. calendar dates) as well as custom properties.
  const seen = new Set([...aliases, ...note.tags, ...note.tags.map((tag) => `#${tag}`)]);
  for (const [key, raw] of [...Object.entries(note.frontmatter), ...Object.entries(articleProfileFromNote(note))]) {
    const values = Array.isArray(raw) ? raw : [String(raw)];
    if (values.every((value) => seen.has(value))) continue;
    const value = values.join(" / ").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    fields.push({ field: "metadata", value, key });
  }
  return fields;
}

function fieldScore({ field, value }: SearchSource, term: string): number {
  const weight = fieldWeights[field];
  if (field === "content" || !term) return weight;
  const text = value.toLocaleLowerCase();
  if (field === "path" && text.replace(/\.md$/, "") === term) return weight + 300;
  if (text !== term && !(field === "tag" && text.slice(1) === term)) return weight;
  return weight + (field === "tag" || field === "metadata" ? 25 : 300);
}

function compareNotes(a: ParsedNote, b: ParsedNote): number {
  return a.title.localeCompare(b.title) || a.path.localeCompare(b.path);
}

export interface VaultSearchMatch {
  note: ParsedNote;
  matchCount: number;
  score: number;
  snippet: string;
  /** One-based line in the original note, including frontmatter. */
  line?: number;
}

export function searchVaultNotes(notes: ParsedNote[], rawQuery: string): VaultSearchMatch[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const groups = splitSearchGroups(query).map((group) => group.map(parseSearchToken));
  if (groups.length === 0) return [];
  const links = groups.some((group) => group.some((token) => token.linkFilter)) ? vaultLinks(notes) : undefined;

  return notes
    .map((note): VaultSearchMatch | null => {
      const body = note.content.replace(/^\uFEFF?---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*(?:\r?\n|$)|^\uFEFF/, "");
      const fields = noteFields(note);
      fields.push({ field: "content", value: body });
      const evaluations = groups.map((group) => evaluateSearchGroup(note, fields, body, group, links));
      const best = evaluations
        .filter((evaluation) => evaluation !== null)
        .sort((left, right) => right.score - left.score)[0];
      if (!best) return null;
      const { context, needle, index, lineIndex } = best.evidence;
      return {
        note,
        matchCount: best.matchCount,
        score: best.score,
        snippet: searchSnippet(context, needle, index),
        line: lineIndex === undefined ? undefined
          : note.content.slice(0, note.content.length - body.length).split("\n").length + lineIndex
      };
    })
    .filter((match): match is VaultSearchMatch => Boolean(match))
    .sort((left, right) => right.score - left.score || compareNotes(left.note, right.note))
    .slice(0, 200);
}

const linkFilters = ["has:broken", "is:unreferenced", "is:isolated"] as const;
type LinkFilter = typeof linkFilters[number];

// A launcher toggle applies to the whole query, not just the last OR branch.
export function launcherLinkFilters(query: string) {
  const groups = splitSearchGroups(query);
  return linkFilters.map((operator) => {
    const active = groups.length > 0 && groups.every((group) =>
      group.some((raw) => raw.toLowerCase() === operator));
    const next = groups.map((group) => {
      const rest = group.filter((raw) => raw.toLowerCase() !== operator && raw.toLowerCase() !== `-${operator}`);
      if (!active) rest.push(operator);
      return rest.join(" ");
    });
    return { operator, active, query: groups.length ? next.filter(Boolean).join(" OR ") : operator };
  });
}

interface SearchToken {
  negative: boolean;
  field?: string;
  linkFilter?: LinkFilter;
  value: string;
  regex?: RegExp;
  property?: { key: string; value?: string };
}

function splitSearchGroups(query: string): string[][] {
  // Only a standalone OR separates groups. Slashes in paths are not regex delimiters.
  const rawTokens = query.match(/-?(?:[a-z-]+:)?(?:"(?:\\.|[^"\\])*"|\/(?:\\.|[^/\\])+\/[gimsuy]*|\[(?:"(?:\\.|[^"\\])*"|[^\]"])+\]|\S+)(?=\s|$)/gi) ?? [];
  const groups: string[][] = [];
  let group: string[] = [];
  for (const raw of rawTokens) {
    if (raw.toUpperCase() === "OR" && group.length) {
      groups.push(group);
      group = [];
      continue;
    }
    group.push(raw);
  }
  if (group.length) groups.push(group);
  return groups;
}

function parseSearchToken(raw: string): SearchToken {
  const negative = raw.startsWith("-");
  const token = negative ? raw.slice(1) : raw;
  const linkFilter = linkFilters.find((operator) => operator === token.toLowerCase());
  if (linkFilter) return { negative, value: token, linkFilter };
  if (token.startsWith("[") && token.endsWith("]")) {
    const [key, ...rest] = token.slice(1, -1).split(":");
    return {
      negative,
      value: token,
      property: { key: key.trim(), value: stripSearchQuotes(rest.join(":").trim()) || undefined }
    };
  }
  const fieldMatch = /^(file|path|content|tag|task|task-todo|task-done):(.*)$/i.exec(token);
  const field = fieldMatch?.[1].toLowerCase();
  const rawValue = fieldMatch?.[2] ?? token;
  const value = stripSearchQuotes(rawValue);
  const regexMatch = /^\/(.+)\/([gimsuy]*)$/.exec(rawValue);
  let regex: RegExp | undefined;
  if (regexMatch) {
    try {
      regex = new RegExp(regexMatch[1], regexMatch[2]);
    } catch {
      regex = undefined;
    }
  }
  return { negative, field, value, regex };
}

interface TokenResult {
  score: number;
  count: number;
  context: string;
  needle: string;
  index?: number;
  lineIndex?: number;
}

function evaluateSearchGroup(
  note: ParsedNote, fields: SearchSource[], body: string, tokens: SearchToken[], links?: ReturnType<typeof vaultLinks>
) {
  let score = 0;
  let matchCount = 0;
  let evidence: TokenResult | undefined;
  let linkMatch: TokenResult | undefined;
  let evidenceRank = 0;
  for (const token of tokens) {
    const result = token.linkFilter && links
      ? matchLinks(note, body, token.linkFilter, links)
      : evaluateSearchToken(note, fields, body, token);
    if (token.negative ? result.count > 0 : result.count === 0) {
      return null;
    }
    if (!token.negative) {
      if (token.linkFilter) {
        if (!linkMatch || token.linkFilter === "has:broken") linkMatch = result;
        continue;
      }
      score += result.score;
      matchCount += result.count;
      // Explicit content/task hits take precedence over incidental body hits, then metadata.
      const rank = result.lineIndex === undefined ? 1 : token.field ? 3 : 2;
      if (result.context && rank > evidenceRank) {
        evidence = result;
        evidenceRank = rank;
      }
    }
  }
  // Count the links when showing a broken link, otherwise keep the original text hit count.
  if (linkMatch?.context && evidence?.lineIndex === undefined) {
    return { score: score + linkMatch.score, matchCount: linkMatch.count, evidence: linkMatch };
  }
  return {
    score,
    matchCount: matchCount || linkMatch?.count || 0,
    evidence: evidence ?? { ...emptyTokenResult(), context: body }
  };
}

function evaluateSearchToken(note: ParsedNote, fields: SearchSource[], body: string, token: SearchToken): TokenResult {
  if (token.property) {
    const { key, value: needle } = token.property;
    if (!Object.hasOwn(note.frontmatter, key)) return emptyTokenResult();
    const value = note.frontmatter[key];
    const values = Array.isArray(value) ? value.map(String) : [String(value)];
    const count = needle ? values.filter((item) => includesSearchValue(item, needle)).length : 1;
    return { score: fieldWeights.metadata, count, needle: needle ?? key, context: `${key}: ${values.join(", ")}` };
  }

  const field = token.field;
  if (field === "task" || field === "task-todo" || field === "task-done") {
    return matchTasks(note, body, token);
  }

  const sources: SearchSource[] = field === "file"
    ? [{ field: "path", value: leafName(note.path) }]
    : field ? fields.filter((source) => source.field === field) : fields;
  const result = emptyTokenResult();
  for (const source of sources) {
    const term = source.field === "path" ? normalizePath(token.value) : token.value;
    const match = matchText(source.value, term, token.regex);
    if (!match) continue;
    result.count += match.count;
    const rank = fieldScore(source, token.regex ? "" : term.toLocaleLowerCase());
    if (rank > result.score || (source.field === "content" && !result.context)) {
      result.score = Math.max(rank, result.score);
      // The launcher already displays title and path. Leave room for another term or a body preview.
      result.context = source.field === "path" || source.field === "title" ? ""
        : source.key ? `${source.key}: ${source.value}` : source.value;
      result.needle = match.needle;
      if (source.field === "content") {
        result.index = match.index;
        result.lineIndex = source.value.slice(0, match.index).split("\n").length - 1;
      }
    }
  }
  // Repetition breaks ties, but cannot move a body match above a stronger field.
  result.score += Math.min(20, result.count);
  return result;
}

function vaultLinks(notes: ParsedNote[]) {
  const incoming = new Set<string>();
  const outgoing = new Set<string>();
  const broken = new Map<string, NoteLinkSpan[]>();
  // The workspace passes indexed spans. Standalone parseNote callers need the same
  // sibling, path and ambiguity rules before we can distinguish links from assets.
  const sources = notes.filter((note) => note.links.length);
  const indexed = sources.some((note) => note.links.some((link) => link.resolvedPath || "unresolved" in link));
  const resolved = sources.length && !indexed ? buildVaultIndex(notes, { includeExcludedPaths: true }).notes : sources;
  for (const note of resolved) {
    for (const link of noteLinkSpans(note)) {
      if (link.unresolved) {
        const hits = broken.get(note.path) ?? [];
        hits.push(link);
        broken.set(note.path, hits);
      } else if (link.resolvedPath && link.resolvedPath !== note.path) {
        outgoing.add(note.path);
        incoming.add(link.resolvedPath);
      }
    }
  }
  return { incoming, outgoing, broken };
}

function matchLinks(note: ParsedNote, body: string, filter: LinkFilter, links: ReturnType<typeof vaultLinks>): TokenResult {
  if (filter !== "has:broken") {
    const matches = !links.incoming.has(note.path) && (filter === "is:unreferenced" || !links.outgoing.has(note.path));
    return { ...emptyTokenResult(), count: matches ? 1 : 0 };
  }
  const hits = links.broken.get(note.path);
  if (!hits) return emptyTokenResult();
  const { start, end } = hits[0];
  const offset = start - (note.content.length - body.length);
  const lineStart = body.lastIndexOf("\n", offset - 1) + 1;
  const lineEnd = body.indexOf("\n", offset);
  return {
    score: fieldWeights.content + Math.min(20, hits.length),
    count: hits.length,
    context: body.slice(lineStart, lineEnd < 0 ? undefined : lineEnd),
    needle: note.content.slice(start, end),
    index: offset - lineStart,
    lineIndex: body.slice(0, lineStart).split("\n").length - 1
  };
}

interface TaskLine {
  line: string;
  lineIndex: number;
  done: boolean;
}

// Reuse only the task lines while typing, without retaining discarded vault snapshots.
const taskCache = new WeakMap<ParsedNote, { content: string; tasks: TaskLine[] }>();

function taskLines(note: ParsedNote, body: string): TaskLine[] {
  const cached = taskCache.get(note);
  if (cached?.content === note.content) return cached.tasks;
  const tasks: TaskLine[] = [];
  if (!/\[[ xX]\]/.test(body)) return tasks;
  visitMarkdownLines(body, (line, lineIndex, _, code) => {
    if (code || !line.includes("[")) return;
    const task = /^(?:[ \t]*>)*[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+\[([ xX])\](?:[ \t]+|$)/.exec(line);
    if (task) tasks.push({ line, lineIndex, done: task[1] !== " " });
  });
  taskCache.set(note, { content: note.content, tasks });
  return tasks;
}

function matchTasks(note: ParsedNote, body: string, token: SearchToken): TokenResult {
  const result = emptyTokenResult();
  for (const { line, lineIndex, done } of taskLines(note, body)) {
    if ((token.field === "task-todo" && done) || (token.field === "task-done" && !done)) continue;
    const match = token.value ? matchText(line, token.value, token.regex) : { index: 0, needle: "" };
    if (!match) continue;
    if (!result.count) {
      result.context = line;
      result.needle = match.needle;
      result.index = match.index;
      result.lineIndex = lineIndex;
    }
    result.count++;
  }
  result.score = fieldWeights.content + Math.min(20, result.count);
  return result;
}

function matchText(source: string, value: string, regex?: RegExp) {
  if (regex) {
    regex.lastIndex = 0;
    let first: RegExpExecArray | undefined;
    let count = 0;
    for (const hit of regex.global ? source.matchAll(regex) : [regex.exec(source)]) {
      if (!hit) break;
      first ??= hit;
      count++;
    }
    return first && { count, index: first.index, needle: first[0] };
  }
  if (!value) return;
  const haystack = source.toLocaleLowerCase();
  const needle = value.toLocaleLowerCase();
  const index = haystack.indexOf(needle);
  if (index < 0) return;
  let count = 0;
  for (let offset = index; offset >= 0; offset = haystack.indexOf(needle, offset + needle.length)) {
    count++;
  }
  return { count, index, needle: value };
}

function aliasesForNote(note: ParsedNote): string[] {
  const aliases = note.frontmatter.aliases ?? note.frontmatter.alias;
  if (Array.isArray(aliases)) return aliases.map(String).filter(Boolean);
  return aliases ? [String(aliases)] : [];
}

function searchSnippet(content: string, needle: string, matchIndex?: number): string {
  const compact = content.replace(/\s+/g, " ").trim();
  if (!compact) return "（空笔记）";
  const index = matchIndex !== undefined
    ? content.slice(0, matchIndex).replace(/\s+/g, " ").trimStart().length
    : needle ? compact.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase()) : -1;
  if (index < 0) return compact.slice(0, 180);
  const start = Math.max(0, index - 64);
  const end = Math.min(compact.length, index + needle.length + 100);
  return `${start > 0 ? "…" : ""}${compact.slice(start, end)}${end < compact.length ? "…" : ""}`;
}

function includesSearchValue(source: string, query: string): boolean {
  return source.toLocaleLowerCase().includes(query.toLocaleLowerCase());
}

function stripSearchQuotes(value: string): string {
  return value.replace(/^"(.*)"$/, "$1").replace(/\\"/g, "\"");
}

function leafName(path: string): string {
  return path.split("/").pop() ?? path;
}

function fuzzyMatchScore(source: string, query: string): number {
  if (!query) return 1;
  if (source === query) return 120;
  if (source.startsWith(query)) return 90 - Math.min(30, source.length - query.length);
  const directIndex = source.indexOf(query);
  if (directIndex >= 0) return 70 - Math.min(35, directIndex);
  let queryIndex = 0;
  let score = 0;
  let previousMatch = -2;
  for (let sourceIndex = 0; sourceIndex < source.length && queryIndex < query.length; sourceIndex += 1) {
    if (source[sourceIndex] !== query[queryIndex]) continue;
    score += previousMatch === sourceIndex - 1 ? 5 : 2;
    if (sourceIndex === 0 || /[\s/_-]/.test(source[sourceIndex - 1])) score += 4;
    previousMatch = sourceIndex;
    queryIndex += 1;
  }
  return queryIndex === query.length ? score : 0;
}

function emptyTokenResult(): TokenResult {
  return { score: 0, count: 0, needle: "", context: "" };
}
