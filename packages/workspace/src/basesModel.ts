import {
  ARTICLE_PROFILE_KEYS,
  articleProfileFromNote,
  type ArticleProfileField,
  type FrontmatterValue,
  type ParsedNote
} from "@knowledge-agent/core";

export type BaseSortDirection = "asc" | "desc";

const missingFields = ["summary", "source", "tags", "document_type", "category"] as const;

export interface BaseFilters {
  documentType: string;
  category: string;
  tag: string;
  missing: "" | "any" | typeof missingFields[number];
}

export type BaseFilterOptions = Record<Exclude<keyof BaseFilters, "missing">, string[]>;

export interface BaseViewSettings {
  query: string;
  sortKey: string;
  sortDirection: BaseSortDirection;
  visibleProperties: string[] | null;
  filters: BaseFilters;
}

export interface SavedBaseView {
  name: string;
  settings: BaseViewSettings;
}

export interface BasePropertyColumn {
  key: string;
  type: "text" | "number" | "boolean" | "list" | "mixed";
  count: number;
}

export const DEFAULT_BASE_VIEW_SETTINGS: BaseViewSettings = {
  query: "",
  sortKey: "title",
  sortDirection: "asc",
  visibleProperties: null,
  filters: { documentType: "", category: "", tag: "", missing: "" }
};

const builtIns = new Set(["title", "path", "tags"]);
const collator = new Intl.Collator(undefined, { numeric: true });

// Core resolves the values but keeps its alias list private. These names also
// migrate saved column and sort keys, even if an old key is no longer present.
const profileAliases: Record<ArticleProfileField, string[]> = {
  documentType: ["type", "kind", "文档类型", "资料类型"],
  category: ["categories", "domain", "分类", "领域"],
  summary: ["description", "abstract", "简介", "摘要"],
  source: ["origin", "url", "来源"],
  author: ["authors", "creator", "作者"],
  created: ["created_at", "date_created", "录入日期", "创建日期"],
  published: ["published_at", "publication_date", "发布日期", "出版日期"]
};
const profileFields = new Map<string, ArticleProfileField>();
const profileOrder = new Map<string, number>();
for (const field of Object.keys(profileAliases) as ArticleProfileField[]) {
  const key = ARTICLE_PROFILE_KEYS[field];
  profileOrder.set(key, profileOrder.size);
  profileFields.set(key, field);
  for (const alias of profileAliases[field]) profileFields.set(alias, field);
}

function canonicalKey(key: string): string {
  const field = profileFields.get(key);
  return field ? ARTICLE_PROFILE_KEYS[field] : key;
}

export function baseViewStorageKey(sourceKind: string, sourceName: string): string {
  return `knowledge-agent.base-view.v1:${sourceKind}:${sourceName.trim() || "default"}`;
}

export function savedBaseViewsStorageKey(sourceKind: string, sourceName: string): string {
  return `knowledge-agent.saved-base-views.v1:${sourceKind}:${sourceName.trim() || "default"}`;
}

export const BASE_VIEW_NAME_LIMIT = 50;

export function baseViewNameKey(name: string): string {
  return name.trim().normalize("NFKC").toLowerCase();
}

export function normalizeSavedBaseViews(value: unknown): SavedBaseView[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const views: SavedBaseView[] = [];
  for (const item of value) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    const key = baseViewNameKey(name);
    if (!key || name.length > BASE_VIEW_NAME_LIMIT || seen.has(key)) continue;
    const settings = item.settings;
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) continue;
    seen.add(key);
    // Validate against the live vault only on restore. A temporarily absent field
    // must not disappear from other snapshots when saving or deleting a view.
    views.push({ name, settings: normalizeBaseViewSettings(settings) });
  }
  return views;
}

export function normalizeBaseViewSettings(
  value: unknown,
  availableProperties?: readonly string[],
  options?: BaseFilterOptions
): BaseViewSettings {
  if (!value || typeof value !== "object") return DEFAULT_BASE_VIEW_SETTINGS;
  const input = value as Partial<BaseViewSettings>;
  const available = availableProperties && new Set(availableProperties);
  const isAvailable = (key: string) => !available || available.has(key);
  let visibleProperties: string[] | null = null;
  if (Array.isArray(input.visibleProperties)) {
    const keys = input.visibleProperties.filter((key) => typeof key === "string").map(canonicalKey);
    const valid = [...new Set(keys.filter((key) => !builtIns.has(key) && isAvailable(key)))];
    // Before filters existed, [] meant automatic columns. Now null is automatic
    // and an explicit [] means the user hid the last optional column.
    if (valid.length || (!input.visibleProperties.length && input.filters)) visibleProperties = valid;
  }
  const requestedSort = typeof input.sortKey === "string" ? canonicalKey(input.sortKey) : "title";
  const filters = input.filters;
  const missing = filters?.missing;
  return {
    query: typeof input.query === "string" ? input.query : "",
    sortKey: builtIns.has(requestedSort) || isAvailable(requestedSort) ? requestedSort : "title",
    sortDirection: input.sortDirection === "desc" ? "desc" : "asc",
    visibleProperties,
    filters: {
      documentType: restoreOption(filters?.documentType, options?.documentType),
      category: restoreOption(filters?.category, options?.category),
      tag: restoreOption(filters?.tag, options?.tag),
      missing: missing && (missing === "any" || missingFields.includes(missing)) ? missing : ""
    }
  };
}

function restoreOption(value: unknown, options?: readonly string[]): string {
  if (typeof value !== "string" || !value.trim()) return "";
  if (!options) return value.trim();
  const match = value.trim().toLocaleLowerCase();
  return options.find((option) => option.toLocaleLowerCase() === match) ?? "";
}

export function collectBasePropertyColumns(
  notes: readonly ParsedNote[],
  includeEmptyProfile = false
): BasePropertyColumn[] {
  const columns = new Map<string, BasePropertyColumn>();
  for (const note of notes) {
    const seen = new Set<string>();
    for (const [rawKey, value] of Object.entries(note.frontmatter)) {
      const key = canonicalKey(rawKey);
      if (builtIns.has(key) || seen.has(key)) continue;
      seen.add(key);
      const type = propertyType(value);
      const column = columns.get(key);
      if (column) {
        column.count++;
        if (column.type !== type) column.type = "mixed";
      } else {
        columns.set(key, { key, type, count: 1 });
      }
    }
  }
  const ordered = [...columns.values()].sort((left, right) =>
    (profileOrder.get(left.key) ?? profileOrder.size) - (profileOrder.get(right.key) ?? profileOrder.size)
    || right.count - left.count || collator.compare(left.key, right.key)
  );
  if (includeEmptyProfile && notes.length) {
    for (const key of profileOrder.keys()) {
      if (!columns.has(key)) ordered.push({ key, type: "text", count: 0 });
    }
  }
  return ordered;
}

export function collectBaseFilterOptions(notes: readonly ParsedNote[]): BaseFilterOptions {
  const types = new Map<string, string>();
  const categories = new Map<string, string>();
  const tags = new Map<string, string>();
  function add(options: Map<string, string>, value: string) {
    const key = value.trim().toLocaleLowerCase();
    if (key && !options.has(key)) options.set(key, value.trim());
  }
  for (const note of notes) {
    const profile = articleProfileFromNote(note);
    add(types, profile.documentType);
    add(categories, profile.category);
    for (const tag of note.tags) add(tags, tag);
  }
  return {
    documentType: [...types.values()].sort(collator.compare),
    category: [...categories.values()].sort(collator.compare),
    tag: [...tags.values()].sort(collator.compare)
  };
}

export function filterAndSortBaseNotes(
  notes: readonly ParsedNote[],
  settings: BaseViewSettings
): ParsedNote[] {
  const query = settings.query.trim().toLocaleLowerCase();
  const { documentType, category, tag, missing } = settings.filters;
  const filtered = notes.filter((note) => {
    if (tag && !note.tags.some((value) => value.trim().toLocaleLowerCase() === tag.toLocaleLowerCase())) return false;
    if (documentType || category || missing) {
      const profile = articleProfileFromNote(note);
      if (documentType && profile.documentType.toLocaleLowerCase() !== documentType.toLocaleLowerCase()) return false;
      if (category && profile.category.toLocaleLowerCase() !== category.toLocaleLowerCase()) return false;
      if (missing) {
        const gaps = {
          summary: !profile.summary,
          source: !profile.source,
          tags: !note.tags.some((value) => value.trim()),
          document_type: !profile.documentType,
          category: !profile.category
        };
        if (missing === "any" ? !Object.values(gaps).some(Boolean) : !gaps[missing]) return false;
      }
    }
    return !query || baseSearchText(note).includes(query);
  });
  const direction = settings.sortDirection === "desc" ? -1 : 1;
  return filtered.sort((left, right) => (
    compareBaseValues(baseValue(left, settings.sortKey), baseValue(right, settings.sortKey)) * direction
    || collator.compare(left.path, right.path)
  ));
}

export function baseValue(note: ParsedNote, key: string): FrontmatterValue | string {
  if (key === "title") return note.title;
  if (key === "path") return note.path;
  if (key === "tags") return note.tags;
  const field = profileFields.get(key);
  if (field) return articleProfileFromNote(note)[field];
  return note.frontmatter[key] ?? "";
}

export function formatBaseValue(value: FrontmatterValue | string | undefined): string {
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "boolean") return value ? "true" : "false";
  return value === undefined ? "" : String(value);
}

function propertyType(value: FrontmatterValue): BasePropertyColumn["type"] {
  if (Array.isArray(value)) return "list";
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  return "text";
}

function baseSearchText(note: ParsedNote): string {
  return [
    note.title,
    note.path,
    note.tags.map((tag) => `#${tag}`).join(" "),
    ...Object.entries(note.frontmatter).flatMap(([key, value]) => [key, formatBaseValue(value)])
  ].join("\n").toLocaleLowerCase();
}

function compareBaseValues(left: FrontmatterValue | string, right: FrontmatterValue | string): number {
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "boolean" && typeof right === "boolean") return Number(left) - Number(right);
  return collator.compare(formatBaseValue(left), formatBaseValue(right));
}
