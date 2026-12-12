import { describe, expect, it } from "vitest";
import { parseNote } from "./parser";
import { parseEditablePropertyValue, removeNoteProperty, setNoteProperty } from "./properties";

describe("note properties", () => {
  it("adds and updates typed properties without changing existing tags or body", () => {
    const source = "---\ntags: [知识库, 本地]\nstatus: draft\n---\n# 标题\n\n正文";
    const updated = setNoteProperty(setNoteProperty(source, "status", "published"), "priority", 2);
    const parsed = parseNote({ path: "Page.md", content: updated });

    expect(parsed.frontmatter.tags).toEqual(["知识库", "本地"]);
    expect(parsed.frontmatter.status).toBe("published");
    expect(parsed.frontmatter.priority).toBe(2);
    expect(updated).toContain("# 标题\n\n正文");
  });

  it("creates and removes frontmatter while preserving note content", () => {
    const added = setNoteProperty("# Note\n\nBody", "aliases", ["A", "B"]);
    expect(parseNote({ path: "Page.md", content: added }).frontmatter.aliases).toEqual(["A", "B"]);
    expect(removeNoteProperty(added, "aliases")).toBe("# Note\n\nBody");
  });

  it("replaces the entire value, preserving comments, nested siblings and body bytes", () => {
    const before = "\uFEFF---\r\n# header\r\nmetadata:\r\n  status: nested\r\n  items:\r\n    - keep\r\n";
    const after = "\r\n# footer\r\naliases:\r\n- first\r\n- second\r\n---\r\n\r\n\r\n# Body\n---\n";
    const source = before + "status:  # stage\r\n  - old\r\n  - obsolete\r\n" + after;

    const updated = setNoteProperty(source, "status", 'A "quote" \\ path\n# details');
    expect(updated).toBe(before + 'status: "A \\"quote\\" \\\\ path\\n# details"  # stage\r\n' + after);
    expect(parseNote({ path: "test.md", content: updated }).frontmatter).toMatchObject({
      status: 'A "quote" \\ path\n# details',
      aliases: ["first", "second"]
    });
    expect(removeNoteProperty(source, "missing")).toBe(source);
  });

  it("preserves leading blank lines, empty headers and a missing final newline", () => {
    const body = "\r\n\r\n# Body\r\n";
    const added = setNoteProperty(body, "key", 1);
    expect(added).toBe("---\r\nkey: 1\r\n---\r\n" + body);
    expect(removeNoteProperty(added, "key")).toBe(body);
    expect(setNoteProperty("---\n---", "key", 1)).toBe("---\nkey: 1\n---");
    expect(setNoteProperty("---\nkey: 1\n---suffix: other\n---", "key", 2))
      .toBe("---\nkey: 2\n---suffix: other\n---");
  });

  it("removes a multiline flow sequence without leaving its closing bracket", () => {
    const source = "---\nroles: [\n  'a,b',\n  other\n]\n# keep\nowner: team\n---\n\ntext";
    expect(removeNoteProperty(source, "roles")).toBe("---\n# keep\nowner: team\n---\n\ntext");
  });

  it("parses values according to the existing property type", () => {
    expect(parseEditablePropertyValue("false", true)).toBe(false);
    expect(parseEditablePropertyValue("3.5", 1)).toBe(3.5);
    expect(parseEditablePropertyValue("a, b", ["old"])).toEqual(["a", "b"]);
    expect(parseEditablePropertyValue("plain text")).toBe("plain text");
  });
});
