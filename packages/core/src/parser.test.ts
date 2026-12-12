import { describe, expect, it } from "vitest";
import { parseNote } from "./parser";

const parse = (content: string) => parseNote({ path: "Lab/Index.md", content });

describe("note link parsing", () => {
  it("derives a readable excerpt without leaking code, comments or tables into the article summary", () => {
    const note = parse([
      "# 索引", "<!-- hidden -->", "~~~js", "throw new Error()", "~~~",
      "| A | B |", "| -- | -- |", "| 1 | 2 |", "",
      "> 阅读 [[Foo#A|第一节]] 和 [第二节](B.md)。", "", "第二段"
    ].join("\r\n"));
    expect(note.excerpt).toBe("阅读 第一节 和 第二节。");
    expect(parse("# Title\n~~~\nsecret\n~~~").excerpt).toBe("");
  });

  it("keeps source order, separates fragments before decoding and retains link labels", () => {
    const note = parse("[文字](#章节) [[#本节|这里]] [read](A%23B.MD#Part%201) ![[../A#图]]");
    expect(note.links).toMatchObject([
      { type: "markdown", target: "", alias: "文字", heading: "章节" },
      { type: "wikilink", target: "", alias: "这里", heading: "本节" },
      { type: "markdown", target: "A#B.MD", alias: "read", heading: "Part 1" },
      { type: "embed", target: "../A", heading: "图" }
    ]);
    expect(note.tags).toEqual([]);
  });

  it("treats malformed escapes literally without losing other links or a valid fragment", () => {
    expect(parse("[rate](50%.md#Part%202) [bad](%E0%A4.md) [ok](A%20B.md#50%)").links).toMatchObject([
      { target: "50%.md", heading: "Part 2" },
      { target: "%E0%A4.md" },
      { target: "A B.md", heading: "50%" }
    ]);
  });

  it("skips code, comments and escaped examples, even when a real link has identical text", () => {
    const sample = "[[Page]] ![[Embed]] [local](#part) [file](Other.md)";
    const content = [
      "---", "example: [[Page]]", "---",
      "`" + sample + "` and `` text ` " + sample + " ``",
      "````md", "```", sample, "````",
      "> ~~~", "> " + sample, "> ~~~",
      "    " + sample, "\t" + sample,
      "<!--", sample, "--> %% " + sample + " %%",
      "<pre>" + sample + "</pre> <CODE>" + sample + "</CODE>",
      "\\[[Page]] \\[file](Other.md)",
      "[[Page]] <!-- [[Page]] --> [file](Other.md)",
      "```", sample
    ].join("\r\n");
    expect(parse(content).links.map((link) => link.target)).toEqual(["Page", "Other.md"]);
  });

  it("does not turn URLs or images into note relationships", () => {
    const content = [
      "[web](https://example.test/Other.md#part) [host](//host/Other.md)",
      "[mail](mailto:Other.md) [file](file:///Other.md) [app](obsidian://open/Other.md)",
      "[[https://example.test/Other.md|site]] ![[//host/Other.md]]",
      "[encoded](https%3A%2F%2Fexample.test/Other.md) ![alt](Other.md)",
      "[pic](cover.png) [empty](#) [root](/Other.md)"
    ].join("\n");
    expect(parse(content).links).toMatchObject([{ type: "markdown", raw: "/Other.md", target: "Other.md" }]);
  });
});
