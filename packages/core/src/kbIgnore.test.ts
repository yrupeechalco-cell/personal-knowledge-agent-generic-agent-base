import { describe, expect, it } from "vitest";
import { parseKbIgnore } from "./index";

describe("parseKbIgnore", () => {
  it("matches complete segments and their descendants, with or without a trailing slash", () => {
    const ignore = parseKbIgnore("\uFEFF  # comment\r\n \t\r\n Archive/ \r\n/OnlyHere\n资料\\旧稿\\\n*.draft.md");
    for (const path of [
      "archive", "A/ARCHIVE/B.md", "a\\archive\\b.md", "ONLYHERE", "OnlyHere/note.md",
      "资料/旧稿/一.md", "x/y/A.Draft.MD", ".draft.md"
    ]) expect(ignore(path), path).toBe(true);
    for (const path of [
      "Archives/1.md", "Nested/OnlyHere/a.md", "Else/资料/旧稿/一.md",
      "Draft.md", "n.draft.md.bak", "# comment", "Note.md"
    ]) expect(ignore(path), path).toBe(false);
  });

  it("matches zero or more directories with ** and exactly one code point with ?", () => {
    const ignore = parseKbIgnore("lab/**/x?.md\n**/hide\n/A*/B/**/C/**/D");
    for (const path of [
      "lab/x文.md", "LAB\\x𠮷.md", "lab/one/two/x1.md", "hide/n.md", "a/b/Hide",
      "A/B/C/D", "Abc/B/B/C/y/z/D/ok.md"
    ]) expect(ignore(path), path).toBe(true);
    for (const path of [
      "lab/x.md", "lab/x12.md", "else/lab/x1.md", "a/hidden", "A/z/B/C/D", "folder/A/B/C/D"
    ]) expect(ignore(path), path).toBe(false);
  });

  it("keeps other punctuation literal and never lets a segment wildcard consume a slash", () => {
    const ignore = parseKbIgnore("a[b].(c)+$^{d}|!#\n/docs/x**z.md\n/a*b?c*.md");
    expect(ignore("n/a[b].(c)+$^{d}|!#/ok.md")).toBe(true);
    expect(ignore("n/ab.c")).toBe(false);
    expect(ignore("docs/xz.md")).toBe(true);
    expect(ignore("docs/x/a/z.md")).toBe(false);
    expect(ignore("aBb文c.md")).toBe(true);
    expect(ignore("a/b文c.md")).toBe(false);
    expect(parseKbIgnore("*a".repeat(100) + "z")("a".repeat(200))).toBe(false);
  });

  it.each([
    "!keep.md", "  !Archive/", "C:\\Folder", "/d:/notes", "..", "a/../b", "./a", "a/.",
    "a//b", "a//", "//server", "/", "nul\0name"
  ])("rejects the whole file on invalid rule %j", (rule) => {
    expect(() => parseKbIgnore("ok\n" + rule)).toThrow(".kbignore");
  });

  it("counts UTF-8 bytes including BOM and comments, and counts only actual rules", () => {
    const exact = "\uFEFF#" + "中".repeat((64 * 1024 - 4) / 3);
    expect(parseKbIgnore(exact)("file.md")).toBe(false);
    expect(() => parseKbIgnore(exact + "1")).toThrow(".kbignore");
    const rules = "  # comment\n\nsame\n".repeat(512);
    expect(parseKbIgnore(rules)("same/file.md")).toBe(true);
    expect(() => parseKbIgnore(rules + "oneMore")).toThrow(".kbignore");
  });
});
