import { parseFrontmatter } from "./propertiesFrontmatter";

export type FrontmatterValue = string | string[] | boolean | number;

export function setNoteProperty(content: string, key: string, value: FrontmatterValue): string {
  const propertyKey = normalizePropertyKey(key);
  if (!propertyKey) return content;
  return parseFrontmatter(content).update([{ key: propertyKey, value }]);
}

export function removeNoteProperty(content: string, key: string): string {
  const propertyKey = normalizePropertyKey(key);
  if (!propertyKey) return content;
  return parseFrontmatter(content).update([{ key: propertyKey, value: null }]);
}

export function parseEditablePropertyValue(value: string, current?: FrontmatterValue): FrontmatterValue {
  const trimmed = value.trim();
  if (typeof current === "boolean") return /^(true|yes|on|1)$/i.test(trimmed);
  if (typeof current === "number" && trimmed !== "" && Number.isFinite(Number(trimmed))) return Number(trimmed);
  if (Array.isArray(current)) {
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === "true";
  if (/^-?(?:\d+|\d*\.\d+)$/.test(trimmed) && Number.isFinite(Number(trimmed))) return Number(trimmed);
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      // Keep malformed array-like input as a string.
    }
  }
  return value;
}

function normalizePropertyKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed || /[\r\n:[\]{}#,]/.test(trimmed)) return "";
  return trimmed;
}
