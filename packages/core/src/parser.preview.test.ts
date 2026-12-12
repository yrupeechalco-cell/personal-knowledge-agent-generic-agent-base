import { describe, expect, it } from "vitest";
import { buildNoteGraph, buildVaultIndex, getNote, noteLinkSpans, notePreviewLinkSpans, parseNote } from "./index";

const parse = (content: string) => parseNote({ path: "Lab/Index.md", content });

describe("notePreviewLinkSpans", () => {
  it("merges images in source order without changing indexed links, resolutions or graph edges", () => {
    const tokens = ["[[Topic]]", "![alt](../assets/figure%20a.jpg)", "![[文件夹/图片.png|300]]", "[read](Topic.md#part)", "![](a.png)"];
    const content = "\uFEFF---\r\nexample: ![](a.png)\r\n---\r\n正文 " + tokens.join("\r\n");
    const index = buildVaultIndex([{ path: "Lab/Index.md", content }, { path: "Lab/Topic.md", content: "" }]);
    const note = getNote(index, "Lab/Index.md")!;
    const original = structuredClone(noteLinkSpans(note));
    expect(original.map(link => link.resolvedPath)).toEqual(["Lab/Topic.md", undefined, "Lab/Topic.md"]);

    const spans = notePreviewLinkSpans(note);
    expect(spans.map(span => content.slice(span.start, span.end))).toEqual(tokens);
    expect(spans).toEqual([
      original[0],
      expect.objectContaining({ type: "markdown", target: "../assets/figure a.jpg", alias: "alt", imagePath: "assets/figure a.jpg" }),
      { ...original[1], imagePath: "文件夹/图片.png" },
      original[2],
      expect.objectContaining({ type: "markdown", imagePath: "Lab/a.png" })
    ]);
    expect(note.links).toStrictEqual(original);
    expect(noteLinkSpans(note)).toStrictEqual(original);
    const graph = buildNoteGraph(index, note.path);
    expect(graph.edges.map(edge => edge.target)).toEqual(["Lab/Topic.md", "文件夹/图片.png", "Lab/Topic.md"]);
    expect(graph.nodes.some(node => node.canCreate)).toBe(false);
  });

  it("uses the vault root for bare Wiki images and the note directory for explicit relatives and Markdown", () => {
    const note = parse("![[图.png]] ![[./sub/../B.JPEG]] ![[..\\C.WeBP]] ![[img\\d.GIF]] ![](sub/e(1).jpg) ![](../f.png)");
    expect(notePreviewLinkSpans(note).map(span => span.imagePath)).toEqual([
      "图.png", "Lab/B.JPEG", "C.WeBP", "img/d.GIF", "Lab/sub/e(1).jpg", "f.png"
    ]);
  });

  it("finds repeated Markdown images even when the note has no links", () => {
    const image = "![](a%20b.png)";
    const note = parse(image + image);
    expect(note.links).toEqual([]);
    expect(notePreviewLinkSpans(note)).toMatchObject([
      { start: 0, end: image.length, imagePath: "Lab/a b.png" },
      { start: image.length, end: image.length * 2, imagePath: "Lab/a b.png" }
    ]);
    expect(note.links).toEqual([]);
  });

  it("skips literals and escaped bangs while keeping every original link", () => {
    const sample = "![[a.png]] ![](b.jpg)";
    const before = [
      "---", "example: " + sample, "---", "\x60" + sample + "\x60", "~~~", sample, "~~~",
      "    " + sample, "<!-- " + sample + " -->", "<code>" + sample + "</code>",
      "\\![[a.png]] \\![](b.jpg)", ""
    ].join("\r\n");
    const visible = "\\\\![[a.png]] \\\\![](b.jpg)";
    const content = before + visible + "\r\n~~~\r\n" + sample;
    const note = parse(content);
    const spans = notePreviewLinkSpans(note);
    expect(spans.filter(span => span.imagePath).map(span => span.start)).toEqual([
      before.length + visible.indexOf("![[a.png]]"), before.length + visible.indexOf("![](b.jpg)")
    ]);
    expect(spans.filter(span => !span.imagePath)).toEqual(noteLinkSpans(note).filter(link => link.start < before.length));
  });

  it("leaves non-image links and unsupported or nested embeds alone", () => {
    const note = parse("[[a.png]] [a](a.jpg) ![[Page#Part]] ![[x.svg]] ![](x.bmp) ![alt](Page.md) [link](![[x.png]]) ![]([[Page]]/b.png)");
    const original = structuredClone(noteLinkSpans(note));
    expect(notePreviewLinkSpans(note)).toStrictEqual(original);
  });

  it("rejects unsafe raw and encoded paths before normalization, including Windows aliases", () => {
    const paths = [
      "/a.png", "\\a.png", "//host/a.png", "\\\\host\\a.png", "C:/a.png", "C:a.png", "\\\\?\\C:\\a.png",
      "../../a.png", "..\\..\\a.png", "https://example.test/a.png", "file:///a.png", "data:a.png", "a.png:stream.png",
      "dir./a.png", "dir /a.png", "a|b.png", "a*.png", "a?.png", "a<b.png", "a\"b.png", "a\u0000b.png", "\ta.png",
      "NUL.png", "cOn/a.png", "aux .png", "LPT1.txt/a.png", "com\u00b9.jpg", "CONOUT$.png", ".git/a.png",
      "private/a.png", "token.jpg", "密码.png", "dist/a.png", "%2Fa.png", "%5C%5Chost%5Ca.png", "D%3Aa.png",
      "%2e%2e/%2e%2e/a.png", "%00a.png", "%63on.png", "%73ecret.png", "%FF.png", "%252fa.png",
      "a.png#b.png", "folder//a.png", "a\u202eb.png", "a".repeat(252) + ".png"
    ];
    for (const path of paths) {
      const note = parse("![](" + path + ") ![[" + path + "]]");
      const original = structuredClone(noteLinkSpans(note));
      expect(notePreviewLinkSpans(note), path).toStrictEqual(original);
    }
  });
});
