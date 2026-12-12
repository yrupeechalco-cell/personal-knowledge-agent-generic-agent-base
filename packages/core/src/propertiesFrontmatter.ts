import type { FrontmatterValue } from "./properties";

export interface PropertyEdit {
  key: string;
  value: FrontmatterValue | null;
  aliases?: readonly string[];
}

interface Property {
  key: string;
  value: FrontmatterValue | undefined;
  start: number;
  end: number;
  block: boolean;
}

export function aliasKey(key: string): string {
  return key.toLowerCase().replace(/[-_ \t]/g, "");
}

// Keep each original line, including its terminator. Only replace lines owned by an edited key.
export function parseFrontmatter(content: string) {
  const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
  const opening = /^\uFEFF?---[ \t]*(\r?\n)/.exec(content);
  const delimiter = /^---[ \t]*(?:\r?\n|$)/gm;
  delimiter.lastIndex = opening?.[0].length ?? 0;
  const closing = opening && delimiter.exec(content);
  const newline = opening?.[1] ?? content.match(/\r?\n/)?.[0] ?? "\n";
  const body = content.slice(closing ? delimiter.lastIndex : bom.length);
  const raw = opening && closing ? content.slice(opening[0].length, closing.index) : "";
  const lines = (raw.match(/[^\n]*\n/g) ?? []).map(splitLine);
  const properties = scanProperties(lines);
  const frontmatter: Record<string, FrontmatterValue> = Object.fromEntries(
    properties.flatMap(({ key, value }) => value === undefined ? [] : [[key, value]])
  );

  function update(edits: PropertyEdit[], nextBody = body): string {
    const output = lines.map((line) => line.raw);
    let changed = false;
    for (const { key, value, aliases } of edits) {
      const names = new Set(aliases?.map(aliasKey));
      const matches = properties.filter((item) => item.key.toLowerCase() === key.toLowerCase()
        || (item.value !== undefined && names.has(aliasKey(item.key))));
      const target = matches.find((item) => item.key === key) ?? matches[0];
      // Keep opaque mappings intact. Never delete inline tags if the matching write is blocked.
      if (matches.some((item) => item.value === undefined)) {
        if (nextBody !== body) return content;
        continue;
      }
      const serialized = JSON.stringify(value);
      const replacement = value === null ? null : key + ": " + serialized;
      if (!target && replacement !== null) {
        output.push(replacement + newline);
        changed = true;
      }
      for (const item of matches) {
        if (item === target && item.key === key && JSON.stringify(item.value) === serialized) continue;
        changed = true;
        for (let i = item.start; i < item.end; i++) {
          const line = lines[i];
          if (item === target && i === item.start && replacement !== null) {
            output[i] = replacement + line.comment + line.eol;
          } else if (item.block && i !== item.start) {
            output[i] = "";
          } else if (line.text.trim()) {
            const indent = line.raw.match(/^[ \t]*/)?.[0] ?? "";
            output[i] = line.comment ? indent + line.comment.trimStart() + line.eol : "";
          }
        }
      }
    }
    if (!changed) return content.slice(0, content.length - body.length) + nextBody;
    const header = output.join("");
    if (!header) return bom + nextBody;
    const start = opening && closing ? opening[0] : bom + "---" + newline;
    return start + header + (closing?.[0] ?? "---" + newline) + nextBody;
  }

  return { frontmatter, body, update };
}

function scanProperties(lines: ReturnType<typeof splitLine>[]): Property[] {
  const properties: Property[] = [];
  for (let start = 0; start < lines.length;) {
    const match = /^(?![\s#]|-(?:\s|$))([^:#]+?):(.*)$/.exec(lines[start].text);
    if (!match) {
      start++;
      continue;
    }
    const key = unquote(match[1].trim());
    const first = match[2].trim();
    const block = /^[|>][+-]?$/.test(first);
    let end = start + 1;
    while (end < lines.length) {
      const line = lines[end].raw;
      if (!/^\s/.test(line) && (block || !/^(?:#|-(?:\s|$)|[\]}])/.test(line))) break;
      end++;
    }
    while (end > start + 1 && !lines[end - 1].raw.trim()) end--;
    const rest = lines.slice(start + 1, end);
    const value = block
      ? readBlock(first, rest.map((line) => line.raw.trimEnd()))
      : readValue(first, rest.map((line) => line.text.trim()).filter(Boolean));
    properties.push({ key, value, start, end, block });
    start = end;
  }
  return properties;
}

function splitLine(raw: string) {
  const eol = raw.endsWith("\r\n") ? "\r\n" : "\n";
  const line = raw.slice(0, -eol.length);
  const comment = unquotedIndex(line, "#");
  const text = comment === -1 ? line : line.slice(0, comment).trimEnd();
  return { raw, text, comment: line.slice(text.length), eol };
}

function unquotedIndex(text: string, separator: string, start = 0): number {
  let quote = "";
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === "\\" && quote === '"') i++;
      else if (char === "'" && quote === "'" && text[i + 1] === "'") i++;
      else if (char === quote) quote = "";
    } else if (char === separator && (char !== "#" || i === 0 || /\s/.test(text[i - 1]))) {
      return i;
    } else if ((char === '"' || char === "'") && (i === 0 || /[\s[:,]/.test(text[i - 1]))) {
      quote = char;
    }
  }
  return -1;
}

function unquote(text: string): string {
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'");
  if (text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1);
    }
  }
  return text;
}

function readBlock(marker: string, lines: string[]): string {
  const indent = lines.find(Boolean)?.match(/^\s*/)?.[0].length ?? 0;
  const value = lines.map((line) => line.slice(indent)).join("\n");
  const result = marker.startsWith(">") ? value.replace(/([^\n])\n(?=[^\n])/g, "$1 ") : value;
  return result.trimEnd();
}

function readValue(first: string, rest: string[]): FrontmatterValue | undefined {
  if (!first && rest.length) {
    if (!rest.every((line) => /^-(?:\s|$)/.test(line))) return undefined;
    const items = rest.map((line) => line.slice(1).trim());
    if (items.some((item) => /^(?:[{\[]|[^'"][^:]*:(?:\s|$))/.test(item))) return undefined;
    return items.map(unquote).filter(Boolean);
  }
  const value = [first, ...rest].join(" ");
  if (value.startsWith("[")) {
    if (!value.endsWith("]")) return undefined;
    const items: string[] = [];
    const list = value.slice(1, -1);
    for (let start = 0; start < list.length;) {
      const comma = unquotedIndex(list, ",", start);
      const item = list.slice(start, comma < 0 ? list.length : comma).trim();
      if (item.startsWith("{") || item.startsWith("[")) return undefined;
      if (item) items.push(unquote(item));
      if (comma < 0) break;
      start = comma + 1;
    }
    return items;
  }
  if (/^[{&*!]/.test(value)) return undefined;
  if (/^(?:true|false)$/i.test(value)) return value.toLowerCase() === "true";
  if (value && Number.isFinite(Number(value))) return Number(value);
  return unquote(value);
}
