import { articleProfileFromNote, ensureMarkdownPath, normalizePath, type ParsedNote } from "@knowledge-agent/core";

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
}

export function searchVaultNotes(notes: ParsedNote[], rawQuery: string): VaultSearchMatch[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const groups = tokenizeSearch(query);
  if (groups.length === 0) return [];

  return notes
    .map((note) => {
      const body = note.content.replace(/^\uFEFF?---[ \t]*\r?\n(?:[^\n]*\n)*?---[ \t]*(?:\r?\n|$)/, "");
      const fields = noteFields(note);
      fields.push({ field: "content", value: body });
      const evaluations = groups.map((group) => evaluateSearchGroup(note, fields, body, group));
      const best = evaluations
        .filter((evaluation) => evaluation.matches)
        .sort((left, right) => right.score - left.score)[0];
      if (!best) return null;
      return {
        note,
        matchCount: best.matchCount,
        score: best.score,
        snippet: searchSnippet(best.context, best.firstNeedle)
      };
    })
    .filter((match): match is VaultSearchMatch => Boolean(match))
    .sort((left, right) => right.score - left.score || compareNotes(left.note, right.note))
    .slice(0, 200);
}

interface SearchToken {
  negative: boolean;
  field?: string;
  value: string;
  regex?: RegExp;
  property?: { key: string; value?: string };
}

function tokenizeSearch(query: string): SearchToken[][] {
  // Only a standalone OR separates groups. Slashes in paths are not regex delimiters.
  const rawTokens = query.match(/-?(?:[a-z-]+:)?(?:"(?:\\.|[^"\\])*"|\/(?:\\.|[^/\\])+\/[gimsuy]*|\[[^\]]+\]|\S+)(?=\s|$)/gi) ?? [];
  const groups: SearchToken[][] = [];
  let group: SearchToken[] = [];
  for (const raw of rawTokens) {
    if (raw.toUpperCase() === "OR" && group.length) {
      groups.push(group);
      group = [];
      continue;
    }
    group.push(parseSearchToken(raw));
  }
  if (group.length) groups.push(group);
  return groups;
}

function parseSearchToken(raw: string): SearchToken {
  const negative = raw.startsWith("-");
  const token = negative ? raw.slice(1) : raw;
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
  const value = stripSearchQuotes(fieldMatch?.[2] ?? token);
  const regexMatch = /^\/(.+)\/([gimsuy]*)$/.exec(value);
  let regex: RegExp | undefined;
  if (regexMatch) {
    try {
      regex = new RegExp(regexMatch[1], regexMatch[2].replace("g", ""));
    } catch {
      regex = undefined;
    }
  }
  return { negative, field, value, regex };
}

function evaluateSearchGroup(note: ParsedNote, fields: SearchSource[], body: string, tokens: SearchToken[]) {
  let score = 0;
  let matchCount = 0;
  let firstNeedle = "";
  let context = body;
  for (const token of tokens) {
    const result = evaluateSearchToken(note, fields, body, token);
    if (token.negative ? result.count > 0 : result.count === 0) {
      return { matches: false, score: 0, matchCount: 0, firstNeedle: "", context: "" };
    }
    if (!token.negative) {
      score += result.score;
      matchCount += result.count;
      if (!firstNeedle && result.context) {
        firstNeedle = result.needle;
        context = result.context;
      }
    }
  }
  return { matches: true, score, matchCount, firstNeedle, context };
}

function evaluateSearchToken(note: ParsedNote, fields: SearchSource[], body: string, token: SearchToken) {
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
    const taskLines = body.split(/\r?\n/).filter((line) => {
      if (field === "task-todo") return /^\s*[-*]\s+\[ \]/.test(line);
      if (field === "task-done") return /^\s*[-*]\s+\[[xX]\]/.test(line);
      return /^\s*[-*]\s+\[[ xX]\]/.test(line);
    });
    const matches = taskLines.filter((line) =>
      token.regex ? regexMatch(line, token.regex) !== undefined : includesSearchValue(line, token.value));
    return { score: fieldWeights.content, count: matches.length, needle: token.value, context: matches[0] ?? "" };
  }

  const sources: SearchSource[] = field === "file"
    ? [{ field: "path", value: leafName(note.path) }]
    : field ? fields.filter((source) => source.field === field) : fields;
  let count = 0;
  let score = 0;
  let context = "";
  let needle = token.value;
  for (const source of sources) {
    const term = source.field === "path" ? normalizePath(token.value) : token.value;
    const match = token.regex ? regexMatch(source.value, token.regex) : term;
    if (match === undefined) continue;
    const sourceCount = token.regex ? 1 : tokenMatchCount(source.value, term);
    if (!sourceCount) continue;
    count += sourceCount;
    const rank = fieldScore(source, token.regex ? "" : term.toLocaleLowerCase());
    if (rank > score) {
      score = rank;
      // The launcher already displays title and path. Leave room for another term or a body preview.
      context = source.field === "path" || source.field === "title" ? ""
        : source.key ? `${source.key}: ${source.value}` : source.value;
      needle = match;
    }
  }
  // Repetition breaks ties, but cannot move a body match above a stronger field.
  return { score: score + Math.min(20, count), count, needle, context };
}

function regexMatch(source: string, regex: RegExp): string | undefined {
  regex.lastIndex = 0;
  return regex.exec(source)?.[0];
}

function tokenMatchCount(source: string, value: string): number {
  if (!value) return 0;
  const haystack = source.toLocaleLowerCase();
  const needle = value.toLocaleLowerCase();
  let count = 0;
  let offset = 0;
  while (offset < haystack.length) {
    const index = haystack.indexOf(needle, offset);
    if (index < 0) break;
    count += 1;
    offset = index + Math.max(1, needle.length);
  }
  return count;
}

function aliasesForNote(note: ParsedNote): string[] {
  const aliases = note.frontmatter.aliases ?? note.frontmatter.alias;
  if (Array.isArray(aliases)) return aliases.map(String).filter(Boolean);
  return aliases ? [String(aliases)] : [];
}

function searchSnippet(content: string, needle: string): string {
  const compact = content.replace(/\s+/g, " ").trim();
  if (!compact) return "（空笔记）";
  const index = needle ? compact.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase()) : -1;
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

function emptyTokenResult() {
  return { score: 0, count: 0, needle: "", context: "" };
}
