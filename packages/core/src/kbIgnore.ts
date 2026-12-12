import { normalizePath } from "./path";

export const MAX_KB_IGNORE_BYTES = 64 * 1024;
const MAX_RULES = 512;

// A null token consumes zero or more units: code points for *, path segments for **.
type Token = ((unit: string) => boolean) | null;

function matches(tokens: Token[], units: string[]): boolean {
  let next = 0;
  let star = -1;
  let retry = 0;
  for (let i = 0; i < units.length;) {
    const token = tokens[next];
    if (token === null) {
      star = next++;
      retry = i;
    } else if (token?.(units[i])) {
      next++;
      i++;
    } else if (star >= 0) {
      // Only the most recent star needs to expand; never recurse on user input.
      next = star + 1;
      i = ++retry;
    } else {
      return false;
    }
  }
  while (tokens[next] === null) next++;
  return next === tokens.length;
}

function segmentToken(segment: string): Token {
  if (segment === "**") return null;
  if (!/[*?]/.test(segment)) {
    const literal = segment.toLowerCase();
    return (part) => part.toLowerCase() === literal;
  }
  const tokens = Array.from(segment, (char): Token => {
    if (char === "*") return null;
    if (char === "?") return () => true;
    const literal = char.toLowerCase();
    return (unit) => unit.toLowerCase() === literal;
  });
  return (part) => matches(tokens, Array.from(part));
}

export function parseKbIgnore(text: string): (path: string) => boolean {
  if (text.length > MAX_KB_IGNORE_BYTES || new TextEncoder().encode(text).byteLength > MAX_KB_IGNORE_BYTES) {
    throw new Error(".kbignore 超过 64 KiB 限制。");
  }
  if (text.includes("\0")) throw new Error(".kbignore 含有 NUL 字符。");
  const rules: Token[][] = [];
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    const rule = line.trim().replace(/\\/g, "/");
    if (!rule || rule.startsWith("#")) continue;
    if (rules.length >= MAX_RULES) throw new Error(".kbignore 超过 512 条规则限制。");
    const parts = rule.replace(/^\//, "").replace(/\/$/, "").split("/");
    if (rule.startsWith("!") || /^[a-z]:/i.test(parts[0]) ||
        parts.some((part) => !part || part === "." || part === "..")) {
      throw new Error(".kbignore 第 " + (index + 1) + " 行规则无效。");
    }
    const tokens = parts.map(segmentToken);
    if (parts.length === 1 && !rule.startsWith("/")) tokens.unshift(null);
    tokens.push(null); // A matching directory excludes its entire subtree.
    rules.push(tokens);
  }
  return (path) => {
    const parts = normalizePath(path).split("/");
    return rules.some((tokens) => matches(tokens, parts));
  };
}
