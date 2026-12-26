import { describe, expect, it } from "vitest";
import { buildVaultIndex, parseNote } from "@knowledge-agent/core";
import {
  buildQuickSwitcherItems,
  filterLauncherItems,
  searchVaultNotes,
  type WorkspaceLauncherItem
} from "./workspaceLauncherModel";

const notes = [
  parseNote({
    path: "项目/发动机.md",
    content: "---\naliases: [动力核心]\nstatus: draft\ntags: [车辆, 项目]\n---\n# 发动机\n\n润滑系统与温度控制。\n- [ ] 检查机油"
  }),
  parseNote({
    path: "学习/线性代数.md",
    content: "# 线性代数\n\n矩阵、向量和特征值。\n- [x] 完成第一章"
  })
];

describe("workspace launcher model", () => {
  it("fuzzy matches command labels and promotes recent commands", () => {
    const items: WorkspaceLauncherItem[] = [
      { id: "graph", kind: "command", label: "打开关系图谱", keywords: ["network"] },
      { id: "daily", kind: "command", label: "打开今日笔记", keywords: ["today"] }
    ];

    expect(filterLauncherItems(items, "gph").map((item) => item.id)).toEqual(["graph"]);
    expect(filterLauncherItems(items, "", ["daily"]).map((item) => item.id)).toEqual(["daily", "graph"]);
  });

  it("finds notes by title, path and aliases and offers exact creation", () => {
    expect(buildQuickSwitcherItems(notes, "动力", true).at(0)?.path).toBe("项目/发动机.md");
    expect(buildQuickSwitcherItems(notes, "新课题", true).at(-1)).toMatchObject({
      kind: "create",
      path: "新课题.md"
    });
  });

  it("supports Obsidian-style search fields, tasks, properties, negation and OR", () => {
    expect(searchVaultNotes(notes, 'path:项目 content:"润滑系统"')).toHaveLength(1);
    expect(searchVaultNotes(notes, "tag:#车辆")).toHaveLength(1);
    expect(searchVaultNotes(notes, "task-todo:机油")).toHaveLength(1);
    expect(searchVaultNotes(notes, "[status:draft]")).toHaveLength(1);
    expect(searchVaultNotes(notes, "矩阵 -机油")).toHaveLength(1);
    expect(searchVaultNotes(notes, "润滑 OR 特征值")).toHaveLength(2);
  });

  it("computes incoming and outgoing links across the vault, ignoring self links and unresolved targets", () => {
    const { notes } = buildVaultIndex([
      { path: "A.md", content: "![[Group/B#Section]]" },
      { path: "Group/B.md", content: "# B\n## Section" },
      { path: "Group/C.md", content: "[[#Here]] [[C|self]] [here](./C.md#Here)" },
      { path: "Group/D.md", content: "[[Missing]]" }
    ]);
    const paths = (query: string) => searchVaultNotes(notes, query).map(({ note }) => note.path).sort();
    expect(paths("is:unreferenced")).toEqual(["A.md", "Group/C.md", "Group/D.md"]);
    expect(paths("is:isolated")).toEqual(["Group/C.md", "Group/D.md"]);
    expect(paths("is:unreferenced -is:isolated")).toEqual(["A.md"]);
    expect(paths("path:Group -is:unreferenced")).toEqual(["Group/B.md"]);
    expect(paths("is:isolated has:broken OR file:A")).toEqual(["A.md", "Group/D.md"]);
    expect(paths("is:isolated -has:broken")).toEqual(["Group/C.md"]);
  });

  it("uses the actual broken link for the preview and jump, not examples, attachments or external links", () => {
    const content = [
      "\uFEFF---", 'summary: "[[Missing]]"', "tags: [work]", "---", "    [[Missing]]", "",
      "> ~~~md", "> [[Missing]]", "> ~~~", "`[[Missing]]` <!-- [[Missing]] --> %% [[Missing]] %%",
      "\\[[Missing]] [site](https://example.org/doc.md) ![[a.pdf]] ![[b.png|200]] ![](c.svg)",
      "- [ ] Review", "See [[Missing#Details|next]]", "[doc](missing%20page.md)"
    ].join("\r\n");
    const note = parseNote({ path: "Plan.md", content });
    expect(searchVaultNotes([note], "has:broken")).toMatchObject([
      { line: 13, snippet: "See [[Missing#Details|next]]", matchCount: 2 }
    ]);
    expect(searchVaultNotes([note], 'has:broken tag:#work [summary] task-todo:Review'))
      .toMatchObject([{ line: 12, snippet: "- [ ] Review" }]);
    expect(searchVaultNotes([note], "HAS:BROKEN content:Review")).toMatchObject([{ line: 12, matchCount: 1 }]);
    const examples = parseNote({ path: "Examples.md", content: content.split("See ")[0] });
    expect(searchVaultNotes([examples], "has:broken")).toEqual([]);
    expect(searchVaultNotes([examples], "is:isolated")).toHaveLength(1);
  });

  it("counts actual broken links without adding hits for matching filters", () => {
    const { notes } = buildVaultIndex([{ path: "draft.md", content: "[[Missing]] [[Other]]" }]);
    expect(searchVaultNotes(notes, "file:draft is:isolated has:broken")).toMatchObject([{ matchCount: 2, line: 1 }]);
    expect(searchVaultNotes(notes, "is:unreferenced is:isolated")).toMatchObject([{ matchCount: 1 }]);
  });

  it("resolves siblings and explicit paths but never gives a backlink to an arbitrary namesake", () => {
    const files = [
      { path: "A/Topic.md", content: "# Common" },
      { path: "B/Topic.md", content: "# Common" },
      { path: "A/Index.md", content: "[[topic#Plan|local]]" },
      { path: "Index.md", content: "[[Topic]] [[Common]]" }
    ];
    for (const notes of [files.map(parseNote), buildVaultIndex(files).notes]) {
      expect(searchVaultNotes(notes, "has:broken")).toMatchObject([{ note: { path: "Index.md" }, matchCount: 2 }]);
      expect(searchVaultNotes(notes, "file:Topic is:unreferenced")).toMatchObject([{ note: { path: "B/Topic.md" } }]);
    }
    const updated = buildVaultIndex([...files, { path: "C/Index.md", content: "[read](../B/Topic.md)" }]);
    expect(searchVaultNotes(updated.notes, "file:Topic is:unreferenced")).toEqual([]);
    expect(searchVaultNotes(updated.notes, "path:C/ has:broken")).toEqual([]);
  });

  it("keeps quoted operators and unknown fields searchable as literal text", () => {
    const note = parseNote({ path: "Help.md", content: "has:broken is:isolated is:example" });
    expect(searchVaultNotes([note], '"has:broken" "is:isolated" is:example -has:broken')).toHaveLength(1);
  });

  it("only promotes recent entries that actually match", () => {
    const items: WorkspaceLauncherItem[] = [{ id: "open", kind: "command", label: "打开" }];
    expect(filterLauncherItems(items, "无匹配", ["open"])).toEqual([]);
    expect(buildQuickSwitcherItems(notes, "动力", false, ["学习/线性代数.md"]).map((item) => item.path))
      .toEqual(["项目/发动机.md"]);
  });

  it("finds the displayed card fields and #keywords even when the body contains none of them", () => {
    const card = parseNote({ path: "卡片.md", content: [
      "---", "摘要: 海面观测", "type: 实验记录", "domain: 海洋学", "authors: [李明, 张三]",
      "source: https://example.org/study", "created: 2024-01-23", "published: 2025-04-17",
      "关键词: [潮汐, 水文]", "status: draft", "---", "# 记录", "无关正文"
    ].join("\n") });
    for (const query of ["海面观测", "实验记录", "海洋学", "李明", "https://example.org/study",
      "2024-01-23", "2025-04-17", "潮汐", "#水文", "draft"]) {
      expect(searchVaultNotes([card], query), query).toMatchObject([{ snippet: expect.stringContaining(query) }]);
      expect(buildQuickSwitcherItems([card], query, false), query).toMatchObject([{ path: card.path }]);
    }
    expect(buildQuickSwitcherItems([card], "潮汐", true).at(-1)?.kind).toBe("create");
    expect(buildQuickSwitcherItems(notes, "动力核心", true).map((item) => item.kind)).toEqual(["note"]);
  });

  it("keeps duplicate titles distinct and ranks exact title, title, path, tag and metadata above body frequency", () => {
    const ranked = [
      { path: "正文.md", content: "# 长文\n" + "潮汐".repeat(150) },
      { path: "作者.md", content: "---\nauthor: 潮汐\n---\n# 观测" },
      { path: "标签.md", content: "---\ntags: [潮汐]\n---\n# 主题" },
      { path: "潮汐/图.md", content: "# 示意图" },
      { path: "手册.md", content: "# 潮汐预报" },
      { path: "B/资料.md", content: "# 潮汐" },
      { path: "A/资料.md", content: "# 潮汐" }
    ].map(parseNote);
    const order = ["A/资料.md", "B/资料.md", "手册.md", "潮汐/图.md", "标签.md", "作者.md", "正文.md"];
    const results = searchVaultNotes(ranked, "潮汐");
    expect(results.map((item) => item.note.path)).toEqual(order);
    expect(results.at(-1)?.matchCount).toBe(150);
    expect(buildQuickSwitcherItems(ranked, "潮汐", false, ["作者.md"]).map((item) => item.path))
      .toEqual(order.slice(0, -1));
  });

  it("keeps content and task filters in the body and applies exclusions to the correct source", () => {
    const card = parseNote({ path: "文献/a.md", content: [
      "---", "author: 陈文", "tags: [流量]", "description: |", "  - [ ] 元数据", "---",
      "# 文章", "资料", "---", "保留这一行", "---", "- [x] 校核"
    ].join("\r\n") });
    expect(searchVaultNotes([card], "content:陈文")).toEqual([]);
    expect(searchVaultNotes([card], "task-todo:元数据")).toEqual([]);
    expect(searchVaultNotes([card], "资料 -content:陈文 -task-todo:元数据")).toHaveLength(1);
    expect(searchVaultNotes([card], "资料 -#流量")).toEqual([]);
    expect(searchVaultNotes([card], "-[author:陈文]")).toEqual([]);
    expect(searchVaultNotes([card], "content:保留")).toMatchObject([{ snippet: expect.stringContaining("保留这一行") }]);
  });

  it("searches Markdown tasks, ignoring fenced examples and non-checkbox text", () => {
    const note = parseNote({ path: "tasks.md", content: [
      "~~~md", "- [ ] 示例", "~~~", "- [x]不是任务", "+ [ ] 整理",
      "1. [X] 整理", "2) [ ] 整理", "> * [x] 整理"
    ].join("\n") });
    expect(searchVaultNotes([note], "task:示例")).toEqual([]);
    expect(searchVaultNotes([note], "task:不是任务")).toEqual([]);
    expect(searchVaultNotes([note], "content:示例")).toHaveLength(1);
    expect(searchVaultNotes([note], "task-todo:整理")).toMatchObject([{ matchCount: 2, line: 5 }]);
    expect(searchVaultNotes([note], "task-done:整理")).toMatchObject([{ matchCount: 2, line: 6 }]);
    expect(searchVaultNotes([note], "task: -task:示例")).toMatchObject([{ matchCount: 4 }]);
  });

  it("finds tasks after a list fence, never the example inside it", () => {
    const note = parseNote({ path: "tasks.md", content: "- ~~~md\n  - [ ] 示例\n  ~~~\n\n- [ ] 发布" });
    expect(searchVaultNotes([note], "task-todo:")).toMatchObject([{ matchCount: 1, line: 5, snippet: "- [ ] 发布" }]);
    expect(searchVaultNotes([note], "task:示例")).toEqual([]);
    expect(searchVaultNotes([note], "content:示例")).toMatchObject([{ line: 2 }]);
  });

  it("keeps task line numbers across nested lists, quoted fences and indented code", () => {
    const note = parseNote({ path: "tasks.md", content: [
      "\uFEFF---", "tags: [test]", "---", "    - [ ] literal", "",
      "> 1. ~~~~md", ">    ~~~", ">    - [ ] sample", ">    ~~~~", ">    - [x] done",
      "- parent", "    - [ ] release", "~~~", "> ~~~", "- [ ] example", "~~~", "- [ ] publish"
    ].join("\r\n") });
    expect(searchVaultNotes([note], "task-done:")).toMatchObject([{ matchCount: 1, line: 10 }]);
    expect(searchVaultNotes([note], "task-todo:")).toMatchObject([{ matchCount: 2, line: 12 }]);
    expect(searchVaultNotes([note], "task:publish")).toMatchObject([{ line: 17 }]);
  });

  it("does not reuse task lines across edits or notes sharing the same path", () => {
    const note = parseNote({ path: "tasks.md", content: "- [ ] review" });
    const other = parseNote({ path: note.path, content: "- [x] release" });
    expect(searchVaultNotes([note], "task-todo:review")).toHaveLength(1);
    expect(searchVaultNotes([other], "task-todo:review")).toEqual([]);
    note.content = "~~~\n- [ ] review\n~~~\n- [x] release";
    expect(searchVaultNotes([note], "task-done:release -task-todo:review")).toMatchObject([{ line: 4 }]);
  });

  it("uses hit counts consistently for tasks and body text, including global expressions", () => {
    const reports = [
      { path: "A.md", content: "body1" },
      { path: "B.md", content: "- [ ] review\n- [ ] review" },
      { path: "C.md", content: "body1 body2 body3" }
    ].map(parseNote);
    for (const query of ["task-todo:review OR content:body", "content:/body[0-9]/g OR task:review"]) {
      expect(searchVaultNotes(reports, query).map(({ note, matchCount }) => [note.path, matchCount]), query)
        .toEqual([["C.md", 3], ["B.md", 2], ["A.md", 1]]);
    }
  });

  it("keeps quoted slashes and OR literal in combined filters and exclusions", () => {
    const files = [
      { path: "A.md", content: '- [ ] north OR south\n/a.b/' },
      { path: "B.md", content: '- [ ] north OR south\naxb' }
    ].map(parseNote);
    expect(searchVaultNotes(files, 'task:"north OR south" content:"/a.b/" OR file:none'))
      .toMatchObject([{ note: { path: "A.md" } }]);
    expect(searchVaultNotes(files, 'task:"north OR south" -content:"/a.b/"'))
      .toMatchObject([{ note: { path: "B.md" } }]);
    expect(searchVaultNotes(files, "content:/a.b/")).toHaveLength(2);
  });

  it("does not end a property filter at a quoted bracket or split a quoted OR", () => {
    const note = parseNote({ path: "doc.md", content: '---\nstatus: "phase [A] OR B"\n---\nready' });
    expect(searchVaultNotes([note], '[status:"phase [A] OR B"] content:ready')).toHaveLength(1);
    expect(searchVaultNotes([note], 'content:ready -[status:"phase [A] OR B"]')).toEqual([]);
  });

  it("locates the actual body or task hit in the original note, not the compact preview", () => {
    const note = parseNote({ path: "doc.md", content: [
      "\uFEFF---", "status: draft", "summary: target", "---", "# Title", "", "target", "x".repeat(220),
      "- [ ] target", "- [x] target", "final target"
    ].join("\r\n") });
    expect(searchVaultNotes([note], "[status:draft] content:target")).toMatchObject([
      { line: 7, snippet: expect.stringContaining("target") }
    ]);
    expect(searchVaultNotes([note], "task-done:target")).toMatchObject([
      { line: 10, snippet: "- [x] target" }
    ]);
    expect(searchVaultNotes([note], "Title task-done:target")).toMatchObject([
      { line: 10, snippet: "- [x] target" }
    ]);
    expect(searchVaultNotes([note], "Title content:target")).toMatchObject([{ line: 7 }]);
    expect(searchVaultNotes([note], "path:doc content:/target$/")).toMatchObject([
      { line: 11, snippet: expect.stringContaining("final target") }
    ]);
    expect(searchVaultNotes([note], "path:doc")[0].line).toBeUndefined();
    expect(searchVaultNotes([note], "[status:draft]")[0].line).toBeUndefined();
  });

  it("combines slash paths, quoted phrases and regexes with OR and scoped exclusions", () => {
    expect(searchVaultNotes(notes, 'path:项目/发动机 OR content:"矩阵、向量"')).toHaveLength(2);
    expect(searchVaultNotes(notes, "path:项目/发动机 -tag:#车辆 OR content:/特征.值|特征值/"))
      .toMatchObject([{ note: { path: "学习/线性代数.md" } }]);
    expect(searchVaultNotes(notes, 'content:"矩阵 OR 向量"')).toEqual([]);
    expect(searchVaultNotes(notes, "content:/矩阵 OR 向量/")).toEqual([]);
  });

  it("shows evidence for the matched text or property instead of repeating a path filter", () => {
    const note = parseNote({
      path: "资料/读书.md",
      content: "---\nauthor: 林晓\n---\n# 读书\n" + "序言".repeat(120) + "章节末尾"
    });
    expect(searchVaultNotes([note], 'path:资料 content:"章节末尾"')[0].snippet).toContain("章节末尾");
    expect(searchVaultNotes([note], "file:读书 [author:林晓]")[0].snippet).toContain("林晓");
    expect(searchVaultNotes([note], "path:资料")[0].snippet).toContain("序言");
  });

  it("searches normalized profile dates, parsed keywords and both spellings of an exact path", () => {
    const note = parseNote({
      path: "集合/记录.md",
      content: "---\npublished: 2024/3/7\nkeywords: [海流]\n---\n# 观测"
    });
    for (const query of ["2024-03-07", "#海流", "集合/记录", "集合\\记录"]) {
      expect(searchVaultNotes([note], query), query).toMatchObject([{ note }]);
      expect(buildQuickSwitcherItems([note], query, false), query).toMatchObject([{ path: note.path }]);
    }
    expect(buildQuickSwitcherItems([note], "/集合/记录", true)).toMatchObject([{ kind: "note", path: note.path }]);
  });

  it("preserves text between an empty header and the next horizontal rule", () => {
    const reports = ["A.md", "B.md"].map((path) => parseNote({ path, content: "---\n---\n观观\n---\n正文" }));
    expect(searchVaultNotes(reports, "content:观观")).toHaveLength(2);
  });

  it("keeps regex state local to each source", () => {
    const plain = ["A.md", "B.md"].map((path) => parseNote({ path, content: "观观" }));
    expect(searchVaultNotes(plain, "content:/观/y")).toHaveLength(2);
    expect(searchVaultNotes(plain, "-content:/观/y")).toEqual([]);
  });
});
