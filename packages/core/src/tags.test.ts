import { describe, expect, it, vi } from "vitest";
import { parseNote } from "./parser";
import { buildNoteTagCloud, reviewTagCandidates, setNoteTags, suggestLocalTags } from "./tags";

describe("tag cloud", () => {
  const parse = (content: string) => parseNote({ path: "sample.md", content });

  it("reviews distinct new tags in extraction order within the remaining granularity budget", () => {
    const note = parse("---\ntags: [Keep, 研究/光学]\n---\n# Prism\nKeep Prism 迭代算法 实验数据 GitHub");
    const candidates = [" #keep", "##研究/光学", "#Prism", "prism", "迭代算法", "实验数据", "GitHub"];
    expect(reviewTagCandidates(note, candidates, 1)).toEqual([
      { name: "Prism", kind: "concept", source: "title", excerpt: "Prism" },
      { name: "迭代算法", kind: "method", source: "body", excerpt: "Keep Prism 迭代算法 实验数据 GitHub" },
      { name: "实验数据", kind: "evidence", source: "body", excerpt: "Keep Prism 迭代算法 实验数据 GitHub" }
    ]);
    expect(reviewTagCandidates(note, candidates, 5).at(-1)).toMatchObject({ name: "GitHub", kind: "entity" });
    expect(note.tags).toEqual(["Keep", "研究/光学"]);
  });

  it("shows only bounded prose evidence, not metadata, links' URLs, code or partial words", () => {
    const note = parse([
      "---", "source: Hidden", "---", "`Particle scattering` <!-- Private -->",
      "粒子Particle   scattering。 " + "长".repeat(500) + "折射现象", "https://example.org/Private"
    ].join("\r\n"));
    const matches = reviewTagCandidates(note, ["Hidden", "art", "Private", "particle scattering", "折射"], 3);
    expect(matches.map((item) => item.name)).toEqual(["particle scattering", "折射"]);
    expect(matches[0].excerpt).toContain("粒子Particle scattering。");
    expect(matches[1].excerpt).toContain("折射现象");
    for (const { excerpt } of matches) expect(excerpt.length).toBeLessThan(120);
  });

  it("reserves space for every manual tag before limiting frequent terms", () => {
    const body = "Prism Vector Quartz Orbit Tensor Kernel ".repeat(12);
    for (const tags of [["光学/Prism", "方法"], ["A1", "A2", "A3", "A4", "A5", "A6"]]) {
      const note = parse(`---\ntags: ${JSON.stringify(tags)}\n---\n${body}`);
      const cloud = buildNoteTagCloud(note, 1);
      expect(cloud).toHaveLength(Math.max(5, tags.length));
      expect(cloud.filter((item) => item.existing).map((item) => item.name).sort()).toEqual([...tags].sort());
      expect(cloud.filter((item) => !item.existing).every((item) => item.occurrences === 12)).toBe(true);
    }
  });

  it("keeps specific bilingual terms even when generic words dominate the note", () => {
    const filler = "本文 介绍 以下 方法 内容 笔记 the is of to and this with Method methods content document results notes ";
    const note = parse(filler.repeat(8) + "折射 Refraction 折射 refraction");
    expect(suggestLocalTags(note, 1).sort()).toEqual(["Refraction", "折射"]);
    expect(suggestLocalTags(parse(filler.repeat(3)), 5)).toEqual([]);
  });

  it("can still extract delimited Chinese and English words without Intl.Segmenter", () => {
    vi.stubGlobal("Intl", Object.create(Intl, { Segmenter: { value: undefined } }));
    try {
      const note = parse("折射Pulse，折射pulse。内容 content 内容 content。");
      expect(suggestLocalTags(note, 3).sort()).toEqual(["Pulse", "折射"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reads legacy keywords and consolidates only top-level tag fields on edit", () => {
    const other = "other:\r\n  tags: [nested]\r\n  keywords: [keep]\r\naliases:\r\n  - Keep\r\n";
    const body = "---\r\n\r\n# Title\r\n\r\ntext #old，#new。";
    const source = "---\r\nTags: # topics\r\n  - '#Old'\r\n  - 设计\r\ntag: new, old\r\nKeywords: 设计；文档\r\n关键字: [分类]\r\n" + other + body;
    expect(parse(source).tags).toEqual(["Old", "new", "分类", "文档", "设计"]);

    const updated = setNoteTags(source, ["#new", "NEW", "分类"]);
    expect(updated).toBe('---\r\ntags: ["new","分类"] # topics\r\n' + other + body.replace("#old", ""));
    expect(parse(updated).tags).toEqual(["new", "分类"]);
    expect(setNoteTags(updated, ["new", "分类"])).toBe(updated);
    const cleared = setNoteTags(source, []);
    expect(parse(cleared).tags).toEqual([]);
    expect(cleared).toContain(other);
    expect(cleared).toContain("# topics");
  });

  it("uses the same token boundaries when finding and removing Markdown tags", () => {
    const literals = [
      "# Heading",
      "CSS #abc #c0ffee #F00a #12345678 and issue #42",
      "inline ` #remove #inline ` or `` a ` #remove ``",
      "````js",
      "```",
      "#remove #fenced",
      "````",
      "~~~",
      "const color = '#abc'; #tilde #remove",
      "~~~",
      "    #indent #remove",
      "<!-- #hidden #remove -->",
      "[link](#remove) https://example.org/#remove \\#remove"
    ].join("\r\n");
    const source = literals + "\r\n#remove，#保留/主题。 #remove!";
    expect(parse(source).tags).toEqual(["remove", "保留/主题"]);
    const updated = setNoteTags(source, ["保留/主题"]);
    expect(updated.endsWith(literals + "\r\n，#保留/主题。 !")).toBe(true);
    expect(parse(updated).tags).toEqual(["保留/主题"]);
    expect(setNoteTags(literals, [])).toBe(literals);
  });

  it("does not suggest repeated code, colors or metadata as new keywords", () => {
    const content = [
      "---", "source: hidden hidden", "---", "# Text `example`",
      "~~~", "#snippet snippet snippet", "# comment comment", "~~~",
      "#c0ffee #c0ffee", "[[Calculus]] [[Calculus]]"
    ].join("\n");
    const suggestions = suggestLocalTags(parse(content), 5);
    expect(suggestions).toContain("Calculus");
    for (const term of ["snippet", "c0ffee", "hidden", "example", "comment"]) expect(suggestions).not.toContain(term);
  });

  it("preserves structured keyword metadata without blocking edits to a flat tags list", () => {
    const nested = "keywords:\n  en: [internal]\n  zh: [保留]\n";
    const source = "---\n" + nested + "tags:\n- before # reason\n# keep\n---\n\ntext #before";
    expect(parse(source).tags).toEqual(["before"]);
    const edited = setNoteTags(source, ["after"]);
    expect(edited).toBe("---\n" + nested + 'tags: ["after"]\n# reason\n# keep\n---\n\ntext ');
    expect(parse(edited).tags).toEqual(["after"]);
    const unsupported = "---\ntags: {language: [internal]}\n---\ntext #before";
    expect(setNoteTags(unsupported, ["after"])).toBe(unsupported);
  });

  it("leaves an unchanged canonical list and its comments in place", () => {
    const source = "---\ntags:\n  - tag1 # first\n  - tag2\n---\n# Heading";
    expect(setNoteTags(source, ["tag1", "tag2"])).toBe(source);
  });

  it("uses granularity to reveal more meaningful concepts", () => {
    const note = parseNote({
      path: "数学/导数.md",
      content: "# 闭区间函数最值\n\n导数用于判断函数单调性。求闭区间最值时需要比较驻点和区间端点。导数和函数最值经常一起出现。"
    });
    const overview = buildNoteTagCloud(note, 1);
    const detailed = buildNoteTagCloud(note, 5);

    expect(detailed.length).toBeGreaterThanOrEqual(overview.length);
    expect(suggestLocalTags(note, 5)).toContain("导数");
  });

  it("writes exact editable tags into frontmatter without losing other properties", () => {
    const content = "---\ndomain: 数学\ntags: [旧标签, 导数]\n---\n# 题目\n\n正文 #旧标签";
    const updated = setNoteTags(content, ["导数", "函数最值"]);
    const parsed = parseNote({ path: "题目.md", content: updated });

    expect(parsed.frontmatter.domain).toBe("数学");
    expect(parsed.tags).toEqual(["函数最值", "导数"]);
    expect(updated).not.toContain("#旧标签");
  });

  it("creates frontmatter for a previously untagged note", () => {
    const updated = setNoteTags("# Page\n\nBody", ["知识存储", "分类"]);
    expect(parseNote({ path: "Page.md", content: updated }).tags).toEqual(["分类", "知识存储"]);
  });
});
