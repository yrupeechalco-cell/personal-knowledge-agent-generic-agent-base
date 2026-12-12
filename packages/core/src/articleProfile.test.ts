import { describe, expect, it } from "vitest";
import { parseNote } from "./parser";
import {
  articleProfileFromNote,
  createArticleNoteContent,
  ensureArticleProfile,
  setArticleProfile
} from "./articleProfile";

describe("article profile", () => {
  const read = (content: string) => articleProfileFromNote(parseNote({ path: "sample.md", content }));

  it("reads legacy list fields, folded text and local calendar dates without flattening nested maps", () => {
    const content = [
      "---",
      "Abstract: >-",
      "  First line",
      "  second line",
      "documentType: Paper",
      "categories: ['A, B', 'C''s'] # topics",
      "source-url: https://example.org/path#anchor # reference",
      "Authors:",
      "  - 'Lee, Ann'",
      '  - "Bo #1" # contributor',
      "createdAt: 2025-03-02T00:15:00+08:00",
      "publish_date: 2024/5/6",
      "extra:",
      "  summary: nested",
      "  author: hidden",
      "  tags: [private]",
      "---",
      "# Sample"
    ].join("\n");
    expect(read(content)).toEqual({
      summary: "First line second line",
      documentType: "Paper",
      category: "A, B / C's",
      source: "https://example.org/path#anchor",
      author: "Lee, Ann / Bo #1",
      created: "2025-03-02",
      published: "2024-05-06",
      keywords: []
    });
  });

  it("does not let old aliases restore cleared values after a profile save", () => {
    const untouched = "custom:\r\n  description: keep\r\n  authors: [nested]\r\n# keep\r\ntags:\r\n  - topic\r\n";
    const body = "---\r\n\r\n\r\n# Sample\r\n\r\nText #tag";
    const source = "---\r\ndescription: old\r\nabstract: backup\r\nauthors:\r\n- One\r\n- Two\r\nurl: old\r\n发布日期: 2020-01-02\r\n" + untouched + body;
    const profile = { ...read(source), summary: "", author: "New", source: "", published: "" };
    const updated = setArticleProfile(source, profile);
    expect(read(updated)).toEqual(profile);
    expect(updated).toContain(untouched);
    expect(updated.endsWith(body)).toBe(true);
    expect(updated).not.toMatch(/^(?:authors:|- One|- Two|description:|abstract:|url:|发布日期:)/m);
    expect(setArticleProfile(updated, profile)).toBe(updated);
  });

  it("uses legacy values before defaults and ignores indented property names when filling gaps", () => {
    const source = "---\nmetadata:\n  source: keep\ntype: 论文\n创建时间: 2023年1月2日\n关键词: 数学、函数\n---\n\n# Title";
    const ensured = ensureArticleProfile(source, { documentType: "笔记", created: "2026-01-01" });
    expect(read(ensured)).toMatchObject({
      documentType: "论文", created: "2023-01-02", source: "", keywords: ["函数", "数学"]
    });
    expect(ensured).toContain('\nsource: ""\n');
    expect(ensureArticleProfile(ensured)).toBe(ensured);
  });

  it("keeps unchanged canonical lists, timestamps and publishing flags byte for byte", () => {
    const content = [
      "---",
      "summary: |- # note",
      "  old",
      "  # part of the old text",
      "",
      "document_type: Article",
      "category: [A, B]",
      "source: https://example.org",
      "author:",
      "  - Ann # first",
      "  - Bo",
      "created: 2025-01-02T23:30:00-08:00",
      "published: false",
      "---",
      "",
      "# Heading"
    ].join("\n");
    const updated = setArticleProfile(content, { ...read(content), summary: "new" });
    expect(updated).toBe(content.replace("|- # note\n  old\n  # part of the old text", '"new" # note'));
  });

  it("reads canonical fields and common aliases without duplicating keywords", () => {
    const note = parseNote({
      path: "Research/Example.md",
      content: [
        "---",
        'description: "一句话简介"',
        "tags: [模型, 证据]",
        'type: "论文"',
        'domain: "人工智能"',
        'url: "https://example.com/paper"',
        'authors: ["A", "B"]',
        'created_at: "2026-07-24"',
        'publication_date: "2025-03-01"',
        "---",
        "# Example"
      ].join("\n")
    });

    expect(articleProfileFromNote(note)).toEqual({
      summary: "一句话简介",
      documentType: "论文",
      category: "人工智能",
      source: "https://example.com/paper",
      author: "A / B",
      created: "2026-07-24",
      published: "2025-03-01",
      keywords: ["模型", "证据"]
    });
  });

  it("creates a classified note with a stable metadata card schema", () => {
    const content = createArticleNoteContent("测试文章", "正文", {
      created: "2026-07-24",
      documentType: "文章"
    });
    const note = parseNote({ path: "测试文章.md", content });
    const profile = articleProfileFromNote(note);

    expect(note.title).toBe("测试文章");
    expect(profile.created).toBe("2026-07-24");
    expect(profile.documentType).toBe("文章");
    expect(content).toContain('summary: ""');
    expect(content).toContain("tags: []");
    expect(content).toContain("\n正文\n");
  });

  it("adds only missing profile fields to existing frontmatter", () => {
    const content = ensureArticleProfile("---\nsource: \"Book\"\ncreated: \"2020-01-01\"\n---\n# Note", {
      created: "2026-07-24",
      documentType: "摘录"
    });

    expect(content.match(/^source:/gm)).toHaveLength(1);
    expect(content).toContain('created: "2020-01-01"');
    expect(content).toContain('document_type: "摘录"');
    expect(content).toContain('published: ""');
  });

  it("updates the complete profile as one frontmatter transaction", () => {
    const original = createArticleNoteContent("Article", "", { created: "2026-07-24" });
    const updated = setArticleProfile(original, {
      summary: "新的简介",
      documentType: "论文",
      category: "计算机 / 人工智能",
      source: "https://example.com",
      author: "Researcher",
      created: "2026-07-24",
      published: "2026-06-01"
    });
    const profile = articleProfileFromNote(parseNote({ path: "Article.md", content: updated }));

    expect(profile.summary).toBe("新的简介");
    expect(profile.documentType).toBe("论文");
    expect(profile.published).toBe("2026-06-01");
  });
});
