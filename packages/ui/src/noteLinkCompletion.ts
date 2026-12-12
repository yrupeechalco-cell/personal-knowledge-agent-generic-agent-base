import {
  getNote,
  isMarkdownFile,
  noteTitleFromPath,
  parseNote,
  safetyDecisionForPath,
  scanMarkdownLinks,
  type ParsedNote,
  type VaultIndex
} from "@knowledge-agent/core";
import { markdownBodyStart } from "./markdownPreview";
import { editorLineContext } from "./noteEditorEnter";

interface Choice {
  label: string;
  detail: string;
  text: string;
}

const LIMIT = 8;
const UNSAFE_TEXT = /[\p{Cc}\p{Cs}\p{Bidi_Control}\[\]|]/u;
const DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|(?:com|lpt)[0-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i;

function safePath(path: string) {
  return isMarkdownFile(path) && !UNSAFE_TEXT.test(path) && !/[#\\<>:"?*]/.test(path)
    && path.split("/").every(part => part && part.length <= 255 && !/^\s|[.\s]$/.test(part) && !DEVICE.test(part))
    && safetyDecisionForPath(path).allowed;
}

function activeLink(value: string, caret: number) {
  if (!Number.isInteger(caret) || caret < 2 || caret > value.length) return;
  const line = value.lastIndexOf("\n", caret - 1) + 1;
  const before = value.slice(line, caret);
  const open = before.lastIndexOf("[[");
  if (open < 0 || before[open - 1] === "[") return;
  const query = before.slice(open + 2);
  if (UNSAFE_TEXT.test(query) || query.includes("\\")) return;

  const embed = before[open - 1] === "!";
  const prefix = before.slice(0, embed ? open - 1 : open);
  const escapes = /\\+$/.exec(prefix)?.[0].length ?? 0;
  if (escapes % 2) return;

  // Only a closing delimiter on this token owns the text after the caret.
  const [, tail, close] = /^([^\[\]\n]*)(\]\]?)?/.exec(value.slice(caret))!;
  if (/[|#]/.test(tail)) return;
  const start = line + open;
  const end = caret + (close === "]]" ? tail.length + 2 : !tail && close ? 1 : 0);
  const quote = /^(?: {0,3}>[ \t]?)+/.exec(prefix)?.[0] ?? "";
  const rest = prefix.slice(quote.length);
  const indent = /^[ \t]*/.exec(rest)![0];
  if (!editorLineContext(value, line, indent, quote) || /^[ \t]*(?:(?:[-+*]|\d+[.)])[ \t]+)?~{3,}/.test(rest)) return;
  let ticks = 0;
  for (const [run] of rest.matchAll(/`+/g)) {
    if (!ticks) ticks = run.length;
    else if (ticks === run.length) ticks = 0;
  }
  if (ticks) return;

  // Let the core tokenizer reject literal spans (including multiline code
  // and comments) and nested openers even before the user has typed "]]".
  const body = markdownBodyStart(value);
  const probe = value.slice(body, start) + "[[x]]" + value.slice(end);
  if (!scanMarkdownLinks(probe, body).some(link => link.start === start - Number(embed))) return;
  return { start, end, query, embed };
}

function key(text: string) {
  return text.normalize().toLowerCase();
}

function rank(text: string, query: string) {
  if (!query || text === query) return 0;
  if (text.startsWith(query)) return 1;
  return text.includes(query) ? 2 : Infinity;
}

function nameRank(path: string, stem: string, title: string, query: string) {
  if (!query) return 0;
  if (query.includes("/")) {
    const qualified = query.startsWith("/") ? "/" + path : path;
    return Math.min(rank(qualified, query), rank(qualified.slice(0, -3), query));
  }
  const filename = path.slice(path.lastIndexOf("/") + 1);
  // Directory hits should not crowd actual titles and filenames out of the menu.
  return Math.min(rank(stem, query), rank(title, query), rank(filename, query), 3 + rank(path, query));
}

interface Match {
  note: ParsedNote;
  heading?: string;
  score: number;
  sibling: boolean;
  popularity: number;
}

function compare(a: Match, b: Match) {
  return a.score - b.score || Number(b.sibling) - Number(a.sibling) || b.popularity - a.popularity;
}

function choice({ note, heading }: Match, names: Map<string, number>, embed: boolean): Choice {
  const { path, title } = note;
  const stem = noteTitleFromPath(path);
  const label = title && !UNSAFE_TEXT.test(title) ? title : stem;
  const ambiguous = names.get(key(stem))! > 1 || names.get(key(title))! > 1;
  // A bare name tries the source directory first. Root files need an
  // explicit slash when shadowed; embeds must not look like attachments.
  const full = ambiguous ? (path.includes("/") ? path : "/" + path) : path.slice(path.lastIndexOf("/") + 1);
  const keepExtension = isMarkdownFile(stem) || stem.trim() !== stem || (embed && stem.includes("."));
  const target = keepExtension ? full : full.slice(0, -3);
  const alias = target === label ? "" : "|" + label;
  return { label: heading ?? label, detail: path, text: "[[" + target + (heading ? "#" + heading : "") + alias + "]]" };
}

export function noteLinkCompletion(value: string, caret: number, source: string, index: VaultIndex):
  { start: number; end: number; choices: Choice[] } | undefined {
  const link = activeLink(value, caret);
  if (!link || !safePath(source)) return;
  const { start, end, query, embed } = link;
  const hash = query.indexOf("#");
  const name = key((hash < 0 ? query : query.slice(0, hash)).trim());
  const fragment = hash < 0 ? undefined : key(query.slice(hash + 1).trim());
  const local = !name && fragment !== undefined;
  const sourceKey = key(source);
  const folder = sourceKey.slice(0, sourceKey.lastIndexOf("/") + 1);
  const names = new Map<string, number>();
  const matches: Match[] = [];
  const current = local && (/^#{1,6}[ \t]+/m.test(value) ? parseNote({ path: source, content: value }) : getNote(index, source));
  if (local && !current) return;
  for (const note of current ? [current] : index.notes) {
    const path = key(note.path);
    const stem = key(noteTitleFromPath(note.path));
    const title = key(note.title);
    // Count the whole snapshot, including names hidden by the query or limit.
    names.set(stem, (names.get(stem) ?? 0) + 1);
    if (title !== stem) names.set(title, (names.get(title) ?? 0) + 1);
    const score = nameRank(path, stem, title, name);
    if (!Number.isFinite(score) || !safePath(note.path)) continue;
    if (!local && index.noteByPath.get(note.path.toLowerCase()) !== note) continue;
    if (!local && !name && path === sourceKey) continue;
    const sibling = path.slice(0, path.lastIndexOf("/") + 1) === folder;
    const popularity = index.backlinks.get(note.path)?.length ?? 0;
    for (const heading of fragment === undefined ? [undefined] : new Set(note.headings)) {
      if (heading !== undefined && (!heading || UNSAFE_TEXT.test(heading))) continue;
      const headingRank = heading ? rank(key(heading), fragment!) : 0;
      if (!Number.isFinite(headingRank)) continue;
      const match = { note, heading, score: score * 3 + headingRank, sibling, popularity };
      if (matches.length === LIMIT && compare(match, matches[LIMIT - 1]) >= 0) continue;
      matches.push(match);
      matches.sort(compare);
      if (matches.length > LIMIT) matches.pop();
    }
  }
  if (!matches.length) return;
  const choices = matches.map(match => local
    ? { label: match.heading!, detail: source, text: "[[#" + match.heading + "]]" }
    : choice(match, names, embed));
  return { start, end, choices };
}
