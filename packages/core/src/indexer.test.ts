import { describe, expect, it } from "vitest";
import { buildNoteGraph, buildVaultIndex } from "./indexer";

describe("incremental vault snapshots", () => {
  const start = { path: "Notes/Index.md", content: "[[Target]] [[Title]] [[Index#Top]]" };
  const target = { path: "Lab/Target.md", content: "# Title\n[[Index]]" };

  it("reuses unchanged notes and links but keeps new edits and timestamps", () => {
    const previous = buildVaultIndex([start, target]);
    const changed = { ...target, content: "# Title\n#done [[Index]] [[Index]]", modifiedAt: "2026-01-01" };
    const files = [{ ...start }, changed];
    const next = buildVaultIndex(files, { previous });
    expect(next).toStrictEqual(buildVaultIndex(files));
    expect(next.noteByPath.get("notes/index.md")).toBe(previous.noteByPath.get("notes/index.md"));
    expect(next.outlinks.get(start.path)).toBe(previous.outlinks.get(start.path));
    expect(previous.backlinks.get(start.path)).toHaveLength(2);
    expect(next.backlinks.get(start.path)).toHaveLength(3);
    const touched = buildVaultIndex([start, { ...changed, modifiedAt: "2026-01-02" }], { previous: next });
    expect(touched.noteByPath.get("lab/target.md")?.modifiedAt).toBe("2026-01-02");
  });

  it("re-resolves names on ambiguity, moves, heading changes and removal without mutating earlier views", () => {
    const duplicate = { ...target, path: "Other/Target.md" };
    const snapshots = [
      [start, target],
      [start, target, duplicate],
      [start, duplicate],
      [start, { ...duplicate, content: "# Renamed" }],
      [start, { ...duplicate, path: "Notes/target.md" }],
      [start],
      [start, target]
    ];
    let previous = buildVaultIndex([]);
    for (const files of snapshots) {
      const before = structuredClone(previous);
      const next = buildVaultIndex(files, { previous });
      expect(next).toStrictEqual(buildVaultIndex(files));
      expect(previous).toStrictEqual(before);
      previous = next;
    }
  });

  it("applies exclusions again even when the previous index included hidden paths", () => {
    const files = [start, { ...target, path: ".obsidian/Target.md" }];
    const previous = buildVaultIndex(files, { includeExcludedPaths: true });
    expect(buildVaultIndex(files, { previous })).toStrictEqual(buildVaultIndex(files));
  });
});

describe("vault link targets", () => {
  it("decodes a vault root and valid escapes next to a literal percent before resolving", () => {
    const index = buildVaultIndex([
      { path: "Lab/Index.md", content: "[root](%2FTopic.md) [rate](A%2050%.md#第%201节)" },
      { path: "Lab/Topic.md", content: "" },
      { path: "Topic.md", content: "" },
      { path: "Lab/A 50%.md", content: "" }
    ]);
    expect(index.outlinks.get("Lab/Index.md")).toMatchObject([
      { resolved: true, target: "Topic.md" },
      { resolved: true, target: "Lab/A 50%.md", heading: "第 1节" }
    ]);
  });

  it("shares canonical destinations between parsed links, outlinks and backlinks", () => {
    const index = buildVaultIndex([
      { path: "Lab/Index.md", content: [
        "## 本节", "[go](#本节) ![[../Topic#图]] [rate](50%.md) [[Shared]] [missing](Topic.md)",
        "`[[Topic]]` <!-- [x](#本节) --> [web](https://example.test/Topic.md)"
      ].join("\n") },
      { path: "Topic.md", content: "## 图" },
      { path: "Lab/50%.md", content: "" },
      { path: "A/Shared.md", content: "" },
      { path: "B/Shared.md", content: "" }
    ]);

    const note = index.noteByPath.get("lab/index.md")!;
    const targets = ["Lab/Index.md", "Topic.md", "Lab/50%.md", undefined, undefined];
    expect(note.links.map((link) => link.resolvedPath)).toEqual(targets);
    expect(index.outlinks.get(note.path)?.map((edge) => edge.resolved ? edge.target : undefined)).toEqual(targets);
    expect(index.backlinks.get(note.path)).toMatchObject([{ source: note.path, heading: "本节", type: "markdown" }]);
    expect(index.unresolvedLinks.map((edge) => edge.target)).toEqual(["Shared", "Topic.md"]);
  });

  it("prefers a sibling over a root namesake and preserves heading and alias on both edges", () => {
    const index = buildVaultIndex([
      { path: "Topic.md", content: "# Topic" },
      { path: "Lab/Topic.md", content: "# Topic\n## 方法" },
      { path: "Lab/Index.md", content: "[[topic#方法|步骤]] [read](Topic.md#方法)" }
    ]);

    expect(index.outlinks.get("Lab/Index.md")).toMatchObject([
      { target: "Lab/Topic.md", resolved: true, heading: "方法", alias: "步骤", raw: "topic#方法|步骤" },
      { target: "Lab/Topic.md", resolved: true, heading: "方法", type: "markdown" }
    ]);
    expect(index.backlinks.get("Lab/Topic.md")).toEqual(index.outlinks.get("Lab/Index.md"));
    expect(index.backlinks.has("Topic.md")).toBe(false);
  });

  it("resolves explicit relative, vault-root and local fragment links without losing anchors", () => {
    const index = buildVaultIndex([
      { path: "Lab/Part/Index.md", content: [
        "## 本节", "[[#本节]] ![[./Topic#图]] [[../Topic]] [[/Topic]] [[Lab/Topic]]",
        "[parent](../Topic.md#上节) [child](Sub/A%20B.md#数据)"
      ].join("\n") },
      { path: "Topic.md", content: "" },
      { path: "Lab/Topic.md", content: "## 上节" },
      { path: "Lab/Part/Topic.md", content: "## 图" },
      { path: "Lab/Part/Sub/A B.md", content: "## 数据" },
      { path: "Sub/A B.md", content: "" }
    ]);

    expect(index.unresolvedLinks).toEqual([]);
    expect(index.outlinks.get("Lab/Part/Index.md")).toMatchObject([
      { target: "Lab/Part/Index.md", heading: "本节" },
      { target: "Lab/Part/Topic.md", type: "embed", heading: "图" },
      { target: "Lab/Topic.md" },
      { target: "Topic.md" },
      { target: "Lab/Topic.md" },
      { target: "Lab/Topic.md", heading: "上节" },
      { target: "Lab/Part/Sub/A B.md", heading: "数据" }
    ]);
  });

  it("does not rescue missing, excluded or out-of-vault paths with an unrelated unique stem", () => {
    const index = buildVaultIndex([
      { path: "Lab/Index.md", content: [
        "[[Missing/Topic]] [[./Topic]] [[.hidden/Topic]] [[../../Topic]]",
        "[relative](Topic.md) [up](../../Topic.md) [nested](Unknown/Topic.md)"
      ].join("\n") },
      { path: ".hidden/Topic.md", content: "" },
      { path: "Other/Topic.md", content: "" }
    ]);

    expect(index.notes).toHaveLength(2);
    expect(index.unresolvedLinks).toHaveLength(7);
    expect(index.backlinks.size).toBe(0);
  });

  it("uses only unambiguous bare names and titles, with filenames taking precedence", () => {
    const index = buildVaultIndex([
      { path: "Lab/Index.md", content: "[[Shared]] [[共同标题]] [[唯一标题#片段]] [[Exact]]" },
      { path: "A/Shared.md", content: "# 共同标题" },
      { path: "B/Shared.md", content: "# 共同标题" },
      { path: "A/Report.md", content: "# 唯一标题\n## 片段" },
      { path: "Lab/Other.md", content: "# Exact" },
      { path: "B/Exact.md", content: "" }
    ]);

    expect(index.outlinks.get("Lab/Index.md")).toMatchObject([
      { target: "Shared", resolved: false },
      { target: "共同标题", resolved: false },
      { target: "A/Report.md", resolved: true, heading: "片段" },
      { target: "B/Exact.md", resolved: true }
    ]);
  });

  it("keeps file attachments out of knowledge edges without losing embedded Markdown or real references", () => {
    const files = [
      { path: "Study.md", content: "![[cover.png|320]] ![[notes.pdf#page=3]] ![[scan.JPEG]] ![[Lesson]] [[cover.png]]" },
      { path: "Lesson.md", content: "Chapter" },
      { path: "cover.png.md", content: "Markdown namesake" }
    ];
    const index = buildVaultIndex(files);
    expect(index.noteByPath.get("study.md")?.links).toHaveLength(5);
    expect(index.outlinks.get("Study.md")?.map(({ target }) => target)).toEqual(["Lesson.md", "cover.png.md"]);
    expect(index.unresolvedLinks).toEqual([]);
    expect(index.backlinks.get("cover.png.md")).toHaveLength(1);
    expect(buildNoteGraph(index, "Study.md").nodes).toHaveLength(3);
  });

  it("allows creating only missing Wiki concepts from an unresolved graph node", () => {
    const index = buildVaultIndex([
      { path: "Lab/Index.md", content: "[[New idea]] [[Shared]] [[Folder/Unknown]] ![[image.png]] [note](Topic.md)" },
      { path: "A/Shared.md", content: "" }, { path: "B/Shared.md", content: "" },
      { path: "Topic.md", content: "" }
    ]);
    const graph = buildNoteGraph(index, "Lab/Index.md");
    expect(graph.nodes.filter((node) => node.canCreate).map((node) => node.id)).toEqual(["New idea"]);
    expect(index.unresolvedLinks.filter((edge) => edge.canCreate).map((edge) => edge.target)).toEqual(["New idea"]);
  });

  it("does not traverse an unresolved relative link through an unrelated root file", () => {
    const index = buildVaultIndex([
      { path: "Lab/Index.md", content: "[missing](Topic.md#方法)" },
      { path: "Topic.md", content: "[[Unrelated]]" },
      { path: "Unrelated.md", content: "" }
    ]);
    expect(buildNoteGraph(index, "Lab/Index.md").edges).toEqual([
      expect.objectContaining({ source: "Lab/Index.md", resolved: false, target: "Topic.md" })
    ]);
  });

  it("does not expand the center twice through a local heading link", () => {
    const index = buildVaultIndex([
      { path: "Index.md", content: "## 本节\n[[#本节]] [[Other]]" },
      { path: "Other.md", content: "" }
    ]);
    expect(buildNoteGraph(index, "Index.md").edges.map((edge) => edge.target)).toEqual(["Index.md", "Other.md"]);
  });

  it("does not turn a directory destination into a file with the same name", () => {
    const index = buildVaultIndex([
      { path: "Lab/Index.md", content: "[[./]] [[Lab/]] [[./Sub/..]]" },
      { path: "Lab.md", content: "" }
    ]);
    expect(index.unresolvedLinks).toHaveLength(3);
  });
});
