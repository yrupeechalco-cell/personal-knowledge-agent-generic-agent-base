import { parseNote } from "@knowledge-agent/core";
import { describe, expect, it } from "vitest";
import { buildTagExtractionRequest, localExtractedTags, parseExtractedTags } from "./tagExtraction";

const note = parseNote({
  path: "数学/题目.md",
  content: "---\ntags: [导数]\n---\n# 闭区间函数最值\n\n使用导数判断单调性，并比较驻点和区间端点。"
});

describe("tag extraction", () => {
  it("builds a focused structured classification request", () => {
    const request = buildTagExtractionRequest(note, 3, "deepseek-v4-pro");
    expect(request.model).toBe("deepseek-v4-pro");
    expect(request.system).toContain("Return JSON only");
    expect(request.messages[0].content).toContain("闭区间函数最值");
  });

  it("parses JSON tags while preserving existing user tags", () => {
    const tags = parseExtractedTags('{"tags":[{"name":"函数最值"},{"name":"区间端点"}]}', note, 3);
    expect(tags[0]).toBe("导数");
    expect(tags).toContain("函数最值");
    expect(tags).toContain("区间端点");
  });

  it("keeps long manual paths distinct and unchanged through every extraction path", () => {
    const prefix = "研究/" + "LongSection/".repeat(6);
    const tags = [prefix + "Alpha", prefix + "Beta", "记录/Run[2]", "方法"];
    const tagged = parseNote({ path: "sample.md", content: `---\ntags: ${JSON.stringify(tags)}\n---\n` });
    expect(tagged.tags).toHaveLength(tags.length);
    expect(localExtractedTags(tagged, 1)).toEqual(tagged.tags);
    expect(parseExtractedTags("invalid", tagged, 1)).toEqual(tagged.tags);
    expect(parseExtractedTags(JSON.stringify({ tags: ["#" + prefix + "ALPHA"] }), tagged, 1)).toEqual(tagged.tags);
  });

  it("does not truncate a supported model label or join invalid fragments into a tag", () => {
    const label = "Atlas/" + "Section/".repeat(8) + "折射";
    const source = parseNote({ path: "sample.md", content: label + " Prism Vector" });
    const response = JSON.stringify({ tags: [{ label: "#" + label }, "Prism,Vector", "Prism\nVector"] });
    expect(parseExtractedTags(response, source, 5)).toEqual([label]);
  });

  it("separates existing tags from local hints and makes the target a ceiling", () => {
    const source = parseNote({
      path: "sample.md",
      content: "---\ntags: [方法, Manual/Keep]\n---\n方法 methods content 笔记 折射 方法 methods content 笔记 折射"
    });
    const request = buildTagExtractionRequest(source, 1, "test");
    expect(request.messages[0].content).toContain("Local candidates: 折射\n");
    expect(request.system).toMatch(/at most 3 new/i);
    expect(request.system).toMatch(/fewer/i);
  });

  it("accepts sparse or empty results without filling gaps from noise or local candidates", () => {
    const source = parseNote({
      path: "sample.md",
      content: "---\ntags: [方法]\n---\n折射 折射 Prism Prism 方法 内容 results methods 2026"
    });
    const response = JSON.stringify({ tags: ["内容", "results", "methods", "2026", "Invented", { name: "Prism" }, "prism"] });
    expect(parseExtractedTags(response, source, 5)).toEqual(["方法", "Prism"]);
    expect(parseExtractedTags('{"tags":[]}', source, 5)).toEqual(["方法"]);
  });

  it("matches complete English terms across whitespace, not fragments, code or metadata", () => {
    const source = parseNote({
      path: "sample.md",
      content: "---\nsource: Hidden\n---\n粒子Particle   scattering。 `Literal` https://example.org/Private"
    });
    const response = JSON.stringify({ tags: ["art", "scatter", "Hidden", "Literal", "Private", "particle scattering", "粒子"] });
    expect(parseExtractedTags(response, source, 5)).toEqual(["particle scattering", "粒子"]);
  });

  it("does not manufacture evidence by joining a wiki alias to its target or words across code", () => {
    const source = parseNote({ path: "sample.md", content: "[[Prism|Crystal]]\nVector `x` Space" });
    const response = JSON.stringify({ tags: ["Crystal Prism", "Vector Space", "Crystal", "Prism"] });
    expect(parseExtractedTags(response, source, 3)).toEqual(["Crystal", "Prism"]);
  });

  it("skips malformed siblings without replacing a valid response with local suggestions", () => {
    const source = parseNote({ path: "sample.md", content: "折射 折射 Prism Prism" });
    const response = JSON.stringify({ tags: [null, { name: 123 }, { label: "#Prism" }, "PRISM"] });
    expect(parseExtractedTags(response, source, 5)).toEqual(["Prism"]);
    expect(parseExtractedTags('{"tags":{}}', source, 5)).toEqual(localExtractedTags(source, 5));
  });

  it("falls back to local extraction when a model response is malformed", () => {
    expect(parseExtractedTags("not json", note, 3)).toEqual(localExtractedTags(note, 3));
  });
});
