import { frontmatterTags, uniqueTags } from "./parserTags";
import { aliasKey, parseFrontmatter, type PropertyEdit } from "./propertiesFrontmatter";
import type { ParsedNote } from "./types";

export const ARTICLE_PROFILE_KEYS = {
  summary: "summary",
  documentType: "document_type",
  category: "category",
  source: "source",
  author: "author",
  created: "created",
  published: "published"
} as const;

export type ArticleProfileField = keyof typeof ARTICLE_PROFILE_KEYS;

export interface ArticleProfile {
  summary: string;
  documentType: string;
  category: string;
  source: string;
  author: string;
  created: string;
  published: string;
  keywords: string[];
}

export type EditableArticleProfile = Omit<ArticleProfile, "keywords">;

export interface ArticleProfileSeed {
  created?: string;
  documentType?: string;
}

const FIELD_ALIASES: Record<ArticleProfileField, string[]> = {
  summary: ["summary", "description", "abstract", "简介", "摘要"],
  documentType: ["document_type", "type", "kind", "doc_type", "文档类型", "资料类型", "类型"],
  category: ["category", "categories", "domain", "分类", "领域", "类别"],
  source: ["source", "origin", "url", "source_url", "来源", "来源链接", "原文链接"],
  author: ["author", "authors", "creator", "作者"],
  created: [
    "created", "created_at", "date_created", "created_date", "creation_date", "created_time",
    "录入日期", "创建日期", "创建时间", "录入时间"
  ],
  published: [
    "published", "published_at", "publication_date", "publish_date", "published_date", "date_published",
    "发布日期", "出版日期", "发表日期", "发布时间", "发表时间", "date"
  ]
};

const PROFILE_FIELDS = Object.keys(ARTICLE_PROFILE_KEYS) as ArticleProfileField[];

export function articleProfileFromNote(note: ParsedNote): ArticleProfile {
  return {
    summary: readProfileValue(note.frontmatter, "summary"),
    documentType: readProfileValue(note.frontmatter, "documentType"),
    category: readProfileValue(note.frontmatter, "category"),
    source: readProfileValue(note.frontmatter, "source"),
    author: readProfileValue(note.frontmatter, "author"),
    created: readProfileValue(note.frontmatter, "created"),
    published: readProfileValue(note.frontmatter, "published"),
    keywords: note.tags
  };
}

export function createArticleNoteContent(
  title: string,
  body = "",
  seed: ArticleProfileSeed = {}
): string {
  const created = seed.created ?? formatProfileDate(new Date());
  const documentType = seed.documentType ?? "笔记";
  const cleanBody = body.trim();
  return [
    "---",
    'summary: ""',
    "tags: []",
    `document_type: ${JSON.stringify(documentType)}`,
    'category: ""',
    'source: ""',
    'author: ""',
    `created: ${JSON.stringify(created)}`,
    'published: ""',
    "---",
    `# ${title}`,
    cleanBody ? `\n${cleanBody}` : "",
    ""
  ].join("\n");
}

export function ensureArticleProfile(
  content: string,
  seed: ArticleProfileSeed = {}
): string {
  const { frontmatter, update } = parseFrontmatter(content);
  const present = new Set(Object.keys(frontmatter).map((key) => key.toLowerCase()));
  const defaults: Partial<EditableArticleProfile> = {
    documentType: seed.documentType ?? "笔记",
    created: seed.created ?? formatProfileDate(new Date())
  };
  const edits: PropertyEdit[] = PROFILE_FIELDS.map((field) => ({
    key: ARTICLE_PROFILE_KEYS[field],
    value: readProfileValue(frontmatter, field) || defaults[field] || ""
  }));
  edits.splice(1, 0, { key: "tags", value: uniqueTags(frontmatterTags(frontmatter)) });
  return update(edits.filter(({ key }) => !present.has(key)));
}

export function setArticleProfile(content: string, profile: EditableArticleProfile): string {
  const { frontmatter, update } = parseFrontmatter(content);
  return update(PROFILE_FIELDS.map((field) => {
    const key = ARTICLE_PROFILE_KEYS[field];
    const current = frontmatter[key];
    const text = profile[field].trim();
    // The card displays lists as joined text and timestamps as dates. Keep their original types.
    const value = current !== undefined && profileText(current, field) === text ? current : text;
    return { key, aliases: FIELD_ALIASES[field], value };
  }));
}

export function formatProfileDate(date: Date): string {
  return [
    String(date.getFullYear()).padStart(4, "0"),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0")
  ].join("-");
}

function readProfileValue(frontmatter: ParsedNote["frontmatter"], field: ArticleProfileField): string {
  const keys = Object.keys(frontmatter);
  for (const alias of FIELD_ALIASES[field]) {
    const key = keys.includes(alias) ? alias : keys.find((item) => aliasKey(item) === aliasKey(alias));
    if (!key) continue;
    const text = profileText(frontmatter[key], field);
    if (text) return text;
  }
  return "";
}

function profileText(value: ParsedNote["frontmatter"][string], field: ArticleProfileField): string {
  const text = (Array.isArray(value) ? value.join(" / ") : String(value)).trim();
  if (field !== "created" && field !== "published") return text;
  return typeof value === "boolean" ? "" : calendarDate(text);
}

function calendarDate(text: string): string {
  // Use the source's calendar day, not the local day after a time-zone conversion.
  const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T ]\d{1,2}:\d{2}.*)?$/u.exec(text);
  if (!match) return text;
  return [match[1], match[2].padStart(2, "0"), match[3].padStart(2, "0")].join("-");
}
