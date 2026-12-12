import { describe, expect, it, vi } from "vitest";
import { buildVaultIndex, planLinkedMove } from "./index";
import * as indexer from "./indexer";

describe("planLinkedMove", () => {
  it("follows the old sibling through a move without redirecting namesakes or ambiguous links", () => {
    const files = [
      { path: "A/Index.md", content: "[[Topic#Part|read]] ![[A/Topic.md#^id|card]] [[B/Topic]] [[Title]]" },
      { path: "A/Topic.md", content: "# Title", modifiedAt: "2026-01-01" },
      { path: "B/Topic.md", content: "" },
      { path: "B/Index.md", content: "[[Topic]]" },
      { path: "Index.md", content: "[[Topic]] [[Missing]]" }
    ];
    const original = structuredClone(files);
    const plan = planLinkedMove(files, [{ from: "A/Topic.md", to: "C/Topic.md" }]);
    const after = "[[C/Topic#Part|read]] ![[C/Topic.md#^id|card]] [[B/Topic]] [[Title]]";
    expect(files).toStrictEqual(original);
    expect(plan.files).toStrictEqual([
      { ...files[0], content: after }, { ...files[1], path: "C/Topic.md" }, ...files.slice(2)
    ]);
    expect(plan.edits).toEqual([{ path: "A/Index.md", before: original[0].content, after }]);
    expect(plan.unresolved).toBe(0);
    const index = buildVaultIndex(plan.files);
    expect(index.backlinks.get("C/Topic.md")).toMatchObject([
      { source: "A/Index.md", type: "wikilink", heading: "Part", alias: "read" },
      { source: "A/Index.md", type: "embed", heading: "^id", alias: "card" },
      { source: "A/Index.md", raw: "Title" }
    ]);
    expect(index.backlinks.get("B/Topic.md")?.map(edge => edge.source)).toEqual(["A/Index.md", "B/Index.md"]);
    expect(index.unresolvedLinks.map(edge => edge.target)).toEqual(["Topic", "Missing"]);
  });

  it("keeps working relative, short and self links when a folder is renamed as a batch", () => {
    const inside = "![[./Sub/Topic#A]] [doc](Sub/Topic.md) [[Topic]] [[#Local]] [here](#Local)";
    const outside = "[[Old/Sub/Topic]] [doc](/Old/Sub/Topic.md#Part%201)";
    const plan = planLinkedMove([
      { path: "Old/Index.md", content: inside },
      { path: "Old/Sub/Topic.md", content: "[[../Index]]" },
      { path: "Other.md", content: outside }
    ], [
      { from: "Old/Index.md", to: "New/Index.md" },
      { from: "Old/Sub/Topic.md", to: "New/Sub/Topic.md" }
    ]);
    expect(plan.edits).toEqual([{ path: "Other.md", before: outside, after: outside.replaceAll("Old/", "New/") }]);
    expect(plan.unresolved).toBe(0);
    const index = buildVaultIndex(plan.files);
    expect(index.noteByPath.get("new/index.md")?.links.map(link => link.resolvedPath)).toEqual([
      "New/Sub/Topic.md", "New/Sub/Topic.md", "New/Sub/Topic.md", "New/Index.md", "New/Index.md"
    ]);
    expect(index.backlinks.get("New/Sub/Topic.md")?.map(edge => edge.source)).toEqual([
      "New/Index.md", "New/Index.md", "New/Index.md", "Other.md", "Other.md"
    ]);
  });

  it("matches a folder move only at directory boundaries and ignores missing moves", () => {
    const files = [
      { path: "Index.md", content: "[[Old/Sub/A]] [[Older/B]]" },
      { path: "Old/Sub/A.md", content: "[[../../Index]]" },
      { path: "Older/B.md", content: "" }
    ];
    const plan = planLinkedMove(files, [{ from: "old/", to: "New\\Docs" }]);
    expect(plan.files.map(file => file.path)).toEqual(["Index.md", "New/Docs/Sub/A.md", "Older/B.md"]);
    expect(plan.files[0].content).toBe("[[New/Docs/Sub/A]] [[Older/B]]");
    expect(plan.files[1].content).toBe("[[../../../Index]]");
    expect(plan.unresolved).toBe(0);
    expect(buildVaultIndex(plan.files).backlinks.get("Index.md")).toMatchObject([{ source: "New/Docs/Sub/A.md" }]);
    expect(planLinkedMove(files, [{ from: "Absent.md", to: "Other.md" }])).toEqual({ files, edits: [], unresolved: 0 });
  });

  it("repairs a moved referrer using original spans including frontmatter and CRLF offsets", () => {
    const link = "[read #1](A%20B.md#Part%201)";
    const lines = [
      "---", "example: [[./A B]]", "---", "`" + link + "`", "~~~md", link, "~~~",
      "<!-- [[./A B]] --> \\[[./A B]]", "![pic](A%20B.md) [missing](Nobody.md)",
      link + " ![[  ./A B#Part 1| show ]] [[/Old/A B]]", ""
    ];
    const before = lines.join("\r\n");
    const plan = planLinkedMove([
      { path: "Old/Index.md", content: before },
      { path: "Old/A B.md", content: "" },
      { path: "Deep/Sub/A B.md", content: "" }
    ], [{ from: "Old/Index.md", to: "Deep/Sub/Index.md" }]);
    lines[9] = "[read #1](../../Old/A%20B.md#Part%201) ![[  ../../Old/A B#Part 1| show ]] [[/Old/A B]]";
    expect(plan.edits).toEqual([{ path: "Deep/Sub/Index.md", before, after: lines.join("\r\n") }]);
    expect(plan.unresolved).toBe(0);
    const index = buildVaultIndex(plan.files);
    expect(index.backlinks.get("Old/A B.md")?.map(edge => edge.source)).toEqual(Array(3).fill("Deep/Sub/Index.md"));
    expect(index.backlinks.has("Deep/Sub/A B.md")).toBe(false);
  });

  it("renames a target while retaining link syntax, spacing, extensions and encoded fragments", () => {
    const before = "[[Old|label]] ![[/Docs/Old.md#^id]] [read]( ./Old.md#Part%201 )";
    const plan = planLinkedMove([
      { path: "Docs/Index.md", content: before },
      { path: "Docs/Old.md", content: "" }
    ], [{ from: "Docs/Old.md", to: "Docs/A B (2)%.md" }]);
    expect(plan.edits).toEqual([{
      path: "Docs/Index.md", before,
      after: "[[A B (2)%|label]] ![[/Docs/A B (2)%.md#^id]] [read]( ./A%20B%20%282%29%25.md#Part%201 )"
    }]);
    expect(plan.unresolved).toBe(0);
    expect(buildVaultIndex(plan.files).backlinks.get("Docs/A B (2)%.md")).toHaveLength(3);
  });

  it("preserves untouched Markdown path segments and the original root escape", () => {
    const before = "[r](Docs/%41%20B%2emd#Part%201) [root](%2FInbox/Docs/%41%20B%2emd)";
    const plan = planLinkedMove([
      { path: "Inbox/Index.md", content: before },
      { path: "Inbox/Docs/A B.md", content: "" }
    ], [{ from: "Inbox/Docs", to: "Library/Docs" }]);
    expect(plan.files[0].content).toBe("[r](../Library/Docs/%41%20B%2emd#Part%201) [root](%2FLibrary/Docs/%41%20B%2emd)");
    expect(buildVaultIndex(plan.files).backlinks.get("Library/Docs/A B.md")).toHaveLength(2);
  });

  it("maps cycles simultaneously even when every old spelling still resolves", () => {
    const plan = planLinkedMove([
      { path: "A.md", content: "[[B]] [[#Self]]" },
      { path: "B.md", content: "[a](A.md)" },
      { path: "Index.md", content: "[[A]] [[B]]" }
    ], [{ from: "A.md", to: "B.md" }, { from: "B.md", to: "A.md" }]);
    expect(plan.files).toEqual([
      { path: "B.md", content: "[[A]] [[#Self]]" },
      { path: "A.md", content: "[a](B.md)" },
      { path: "Index.md", content: "[[B]] [[A]]" }
    ]);
    expect(plan.unresolved).toBe(0);
    expect(buildVaultIndex(plan.files).backlinks.get("A.md")?.map(edge => edge.source)).toEqual(["B.md", "Index.md"]);
  });

  it("detects a new shadow even when neither endpoint moved", () => {
    const plan = planLinkedMove([
      { path: "Lab/Index.md", content: "[[Topic]] [[Lab/Other]]" },
      { path: "Topic.md", content: "" },
      { path: "Lab/Other.md", content: "" }
    ], [{ from: "Lab/Other.md", to: "Lab/Topic.md" }]);
    expect(plan.files[0].content).toBe("[[/Topic]] [[Lab/Topic]]");
    expect(plan.unresolved).toBe(0);
    const index = buildVaultIndex(plan.files);
    expect(index.outlinks.get("Lab/Index.md")?.map(edge => edge.target)).toEqual(["Topic.md", "Lab/Topic.md"]);
    expect(index.backlinks.get("Topic.md")).toHaveLength(1);
  });

  it("leaves unsafe wiki destinations alone, repairs Markdown, and counts only lost resolved occurrences", () => {
    const before = "[[Old|a]] ![[Old#part]] [ok](Old.md#x) [[Missing]]";
    const plan = planLinkedMove([
      { path: "Index.md", content: before },
      { path: "Old.md", content: "" },
      { path: "New.md", content: "" }
    ], [{ from: "Old.md", to: "New#tag.md" }]);
    expect(plan.edits).toEqual([{ path: "Index.md", before, after: before.replace("Old.md", "New%23tag.md") }]);
    expect(plan.unresolved).toBe(2);
    const index = buildVaultIndex(plan.files);
    expect(index.backlinks.has("New.md")).toBe(false);
    expect(index.backlinks.get("New#tag.md")).toMatchObject([{ source: "Index.md", heading: "x" }]);
  });

  it("does not trust a colliding or excluded destination, but still repairs independent links", () => {
    const before = "[[A]] [[B]] [read](C.md) [[D]] [[Missing]]";
    const plan = planLinkedMove([
      { path: "Index.md", content: before },
      ...["A", "B", "C", "D"].map(name => ({ path: name + ".md", content: "" }))
    ], [
      { from: "A.md", to: "B.md" },
      { from: "C.md", to: ".hidden/C.md" },
      { from: "D.md", to: "Missing.md" }
    ]);
    expect(plan.edits).toEqual([{ path: "Index.md", before, after: "[[A]] [[B]] [read](C.md) [[Missing]] [[Missing]]" }]);
    expect(plan.unresolved).toBe(3);
  });

  it("validates many occurrences in a bounded number of index builds", () => {
    const build = vi.spyOn(indexer, "buildVaultIndex");
    try {
      const plan = planLinkedMove([
        { path: "Index.md", content: "[[Old]] [go](Old.md)\n".repeat(500) },
        { path: "Old.md", content: "" }
      ], [{ from: "Old.md", to: "Next.md" }]);
      expect(build).toHaveBeenCalled();
      expect(build.mock.calls.length).toBeLessThanOrEqual(3);
      expect(plan.files[0].content).toBe("[[Next]] [go](Next.md)\n".repeat(500));
      expect(plan.unresolved).toBe(0);
    } finally {
      build.mockRestore();
    }
  });
});
