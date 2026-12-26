import { buildVaultIndex, scanMarkdownLinks, type NoteFile } from "@knowledge-agent/core";
import { describe, expect, it } from "vitest";
import { builtInTools, NoteAgentKernel, OfflineModelProvider, type AgentContext } from ".";

const agent = new NoteAgentKernel();
const library = [
  { path: "Home.md", content: "# 起点\n[[研究/观测]] [[未归档]]" },
  {
    path: "研究/观测.md",
    content: "\uFEFF---\r\nauthors:\r\n  - 林舟\r\n  - Ada Lane\r\ntags: [轨道, Deep Sky]\r\n---\r\n# 观测记录\r\n\r\n序言\r\n潮汐锁定改变了观测结果。\r\n#光谱"
  },
  { path: "备忘.md", content: "# 备忘\n林舟和 Ada Lane 提到了轨道、Deep Sky 和光谱。\n[[Home]]" }
];

function context(files: NoteFile[] = library, currentPath = files[0]?.path ?? ""): AgentContext {
  return { files, index: buildVaultIndex(files, { includeExcludedPaths: true }), currentPath };
}

describe("offline retrieval", () => {
  it.each([
    "/search 潮汐锁定", "请帮我找一下关于潮汐锁定的资料。", "哪些笔记提到了潮汐锁定？",
    "我的知识库里有没有关于潮汐锁定的记录？", "潮汐锁定是什么？",
    "资料里关于潮汐锁定的内容有哪些？", "请问我的笔记中有提到潮汐锁定吗？"
  ])("cites the matching original line, including YAML and blank lines: %s", async (input) => {
    const answer = await agent.run(input, context());
    expect(answer.message.content).toMatch(/离线.*摘录/);
    expect(answer.message.content).toContain("[[/研究/观测|观测记录]] · 第 10 行");
    expect(answer.message.content).toContain("潮汐锁定改变了观测结果。");
    expect(answer.message.content).not.toMatch(/序言|已接收任务|我会优先/);
    expect(answer.toolCalls).toEqual(["search_notes"]);
    expect(answer.diffs).toEqual([]);
  });

  it.each([
    ["查找作者是林舟的文章", 3, "- 林舟"],
    ["作者为林舟的资料有哪些？", 3, "- 林舟"],
    ["find notes by Ada Lane", 4, "- Ada Lane"],
    ["/search author:ada lane", 4, "- Ada Lane"],
    ["搜索标签：轨道", 5, "tags: [轨道, Deep Sky]"],
    ["find notes tagged #轨道", 5, "tags: [轨道, Deep Sky]"],
    ['search for tag:"deep sky"', 5, "tags: [轨道, Deep Sky]"],
    ["#光谱", 11, "#光谱"]
  ] as const)("uses actual metadata, not mentions in prose: %s", async (input, line, text) => {
    const { message } = await agent.run(input, context());
    expect(message.content).toContain(`[[/研究/观测|观测记录]] · 第 ${line} 行`);
    expect(message.content).toContain(text);
    expect(message.content).not.toContain("备忘");
  });

  it("distinguishes body, Chinese metadata keys and in-text references to the same names", async () => {
    const ctx = context([{ path: "A.md", content: "---\n作者: 张三\n标签: [纪要]\n---\n张三在会上发言。" }]);
    expect((await agent.run("搜索正文：张三", ctx)).message.content).toMatch(/第 5 行.*张三在会上发言/);
    expect((await agent.run("author:张三", ctx)).message.content).toMatch(/第 2 行.*作者: 张三/);
    expect((await agent.run("tag:纪要", ctx)).message.content).toMatch(/第 3 行.*标签: \[纪要\]/);
  });

  it("prefers a matching passage to a heading or tag without losing metadata-only hits", async () => {
    const ctx = context([
      { path: "A.md", content: "---\ntags: [测绘]\n---\n# 测绘\n\n本次测绘使用了两种方法。" },
      { path: "B.md", content: "---\n标签: [测绘]\n---\n# 手册" }
    ]);
    const { message } = await agent.run("资料库里有关于测绘的笔记吗？", ctx);
    expect(message.content).toMatch(/\/A\|测绘\]\] · 第 6 行.*本次测绘使用了两种方法/);
    expect(message.content).toMatch(/\/B\|手册\]\] · 第 2 行.*标签: \[测绘\]/);
    expect((await agent.run("/search 测绘", ctx)).message.content).toContain("第 6 行");
    expect((await agent.run("标签：测绘", ctx)).message.content).toContain("第 2 行");
  });

  it("locates the exact tag rather than a prefix, an example, or an earlier prose occurrence", async () => {
    const ctx = context([
      { path: "A.md", content: "---\ntags:\n  - mapping\n  - map\n---" },
      { path: "B.md", content: "~~~\n#map\n~~~\n#mapping\nMap reading #map" },
      { path: "C.md", content: "Map reading #mapping" }
    ]);
    const { message } = await agent.run("/search tag:map", ctx);
    expect(message.content).toMatch(/\/A\|A\]\] · 第 4 行.*- map/);
    expect(message.content).toMatch(/\/B\|B\]\] · 第 5 行.*Map reading #map/);
    expect(message.content).not.toMatch(/\/C\||mapping/);
  });

  it("does not create an edit proposal for a question about organizing", async () => {
    const ctx = context([{ path: "A.md", content: "整理方法有三种" }]);
    const { message, diffs } = await agent.run("整理方法是什么？", ctx);
    expect(diffs).toEqual([]);
    expect(message.content).toMatch(/第 1 行.*整理方法有三种/);
  });

  it("searches literal English text past a long prefix and keeps the match in a bounded excerpt", async () => {
    const files = [{ path: "Test.md", content: "# Test\n\n" + "x".repeat(5000) + "Graph C++ [v2] confirmed." }];
    const { message, diffs } = await agent.run('Find "graph c++ [v2]" in my notes', { ...context(files), locale: "en" });
    expect(message.content).toMatch(/offline[\s\S]*\[\[\/Test\|Test\]\] · Line 3.*Graph C\+\+ \[v2\] confirmed\./i);
    expect(message.content.length).toBeLessThan(600);
    expect(diffs).toEqual([]);
  });

  it("does not turn search terms into shortcuts or accept a miss as evidence", async () => {
    const result = await agent.run("/search 整理链接和图谱", context([{ path: "Untitled.md", content: "整理链接和图谱" }]));
    expect(result.message.content).toContain("第 1 行");
    expect(result.diffs).toEqual([]);
    expect(result.toolCalls).not.toContain("suggest_links");
    for (const input of ["查找 不存在的关键字", "没有记录的术语是什么？", "/search   "]) {
      const { message } = await agent.run(input, context());
      expect(message.content).toMatch(/离线.*(?:未找到|关键词|检索词)/);
      expect(message.content).not.toMatch(/已接收任务|我会|序言|第 \d+ 行/);
    }
  });

  it("does not quote excluded paths even if indexed and pinned, or emit ambiguous wiki syntax", async () => {
    const files = [
      { path: "密码/账号.md", content: "# 隐藏\n稀有线索不应出现" },
      { path: "private/archive.md", content: "# 隐藏\n稀有线索不应出现" },
      { path: "读书/A#1.md", content: "# 读书|笔记\n稀有线索可引用" }
    ];
    const { message } = await agent.run("/search 稀有线索", { ...context(files), pinnedPaths: [files[1].path] });
    expect(message.content).toMatch(/读书\/A#1\.md.*第 2 行.*稀有线索可引用/);
    expect(message.content).not.toMatch(/\[\[|隐藏|密码|private|不应出现/);
  });

  it("roots a resolvable link and falls back to the path for unsafe titles or case collisions", async () => {
    const files = [
      { path: "Lab/Host.md", content: "" }, { path: "Lab/Topic.md", content: "" },
      { path: "Topic.md", content: "# Shared\nobservations" },
      { path: "Other.md", content: "# Split | Title\nobservations" },
      { path: "Clash.md", content: "# A\nobservations" }, { path: "clash.md", content: "# B" }
    ];
    const { message } = await agent.run("/search observations", context(files));
    expect(message.content).toContain("Other.md · 第 2 行");
    expect(message.content).toContain("Clash.md · 第 2 行");
    const index = buildVaultIndex([{ ...files[0], content: message.content }, ...files.slice(1)]);
    expect(index.outlinks.get(files[0].path)).toMatchObject([{ target: "Topic.md", resolved: true }]);
  });

  it("uses local evidence without dispatching the conversation to an injected model tool", async () => {
    const kernel = new NoteAgentKernel({ tools: [{ name: "search_notes", description: "model only", run() {
      throw new Error("unexpected tool call");
    } }] });
    const { message } = await kernel.run("潮汐锁定是什么？", context());
    expect(message.content).toContain("第 10 行");
  });

  it("does not invent a pending task when called without an index", async () => {
    const text = await new OfflineModelProvider().generate({
      system: "", messages: [{ id: "1", role: "user", content: "echo marker", createdAt: "" }]
    });
    expect(text).toContain("离线");
    expect(text).not.toMatch(/echo marker|已接收任务|我会/);
  });
});

describe("offline note connections", () => {
  const question = "[[A]] 和 [[B]] 有什么联系？";
  const notes = [
    { path: "A.md", content: "# 起点\n[[A]] [[绕路]]\n原始记录见 [[中转#观察|当天观测]]。" },
    { path: "绕路.md", content: "[[中转]]" },
    { path: "中转.md", content: "[[A]]" },
    { path: "实验/B.md", content: "---\r\ntags: [记录]\r\n---\r\n# 结论\r\n\r\n依据 [对照](../中转.md#观察)。" }
  ];

  it("finds the shortest route through cycles and cites each actual source, even when walking backwards", async () => {
    const { message, diffs, toolCalls } = await agent.run(question, context(notes, ""));
    expect(message.content).toMatch(/^离线模式 · 最短.*2/);
    expect(message.content).toContain("[[/A|起点]] → [[/中转|中转]] ← [[/实验/B|结论]]");
    expect(message.content).toContain("[[/A|起点]] · 第 3 行: 原始记录见");
    expect(message.content).toContain("[[/实验/B|结论]] · 第 6 行: 依据");
    expect(message.content).not.toContain("绕路");
    expect(scanMarkdownLinks(message.content).map((link) => link.raw)).toEqual([
      "/A|起点", "/中转|中转", "/实验/B|结论", "/A|起点", "/实验/B|结论"
    ]);
    expect(toolCalls).toEqual(["build_graph"]);
    expect(diffs).toEqual([]);
  });

  it.each([
    "请问 [[B]] 与 [[中转]] 如何关联？", "[[实验/B.md]]和[[中转]]之间有什么关系",
    "How are [[B]] and [[中转]] connected?", "How does [[结论]] relate to [[中转]]?",
    "What's the relationship between [[/实验/b|alias]] and [[中转#观察]]?"
  ])("answers a direct link in the selected locale: %s", async (input) => {
    const { message } = await agent.run(input, { ...context(notes), locale: "en" });
    expect(message.content).toMatch(/^Offline · Shortest.*1 link\b/);
    expect(message.content).toContain("[[/实验/B|结论]] → [[/中转|中转]]");
    expect(message.content).toContain("[[/实验/B|结论]] · Line 6:");
  });

  it("isolates the real source span from code examples and adjacent private links", async () => {
    const ctx = context([
      { path: "A.md", content: "" }, { path: "B.md", content: "" },
      { path: "Hub.md", content: "`[[A]]`\n[[private/hidden]] 见 [[A]] [[secret|不可见]]\n另见 [[B]]" },
      { path: "private/hidden.md", content: "" }
    ]);
    const { message } = await agent.run("How is [[A]] connected to [[B]]?", { ...ctx, locale: "en" });
    expect(message.content).toContain("[[/A|A]] ← [[/Hub|Hub]] → [[/B|B]]");
    expect(message.content).toContain("[[/Hub|Hub]] · Line 2: 见");
    expect(message.content).toContain("[[/Hub|Hub]] · Line 3: 另见");
    expect(message.content).not.toMatch(/hidden|private|secret|不可见/);
  });

  it("does not follow unresolved, excluded or case-colliding bridges or infer paths from prose and code", async () => {
    const ctx = context([
      { path: "A.md", content: "B #shared [[Missing]] [[private/hidden]] [[CLASH]] [[Twin]]\n~~~\n[[B]]\n~~~" },
      { path: "B.md", content: "A #shared [[Missing]]" },
      ...["private/hidden", "Clash", "clash", "X/Twin", "Y/Twin"].map((name) => ({
        path: name + ".md", content: "[[B]] hidden marker"
      }))
    ]);
    const { message } = await agent.run(question, ctx);
    expect(message.content).toMatch(/未找到.*路径/);
    expect(message.content).not.toMatch(/→|←|hidden|private|Twin|CLASH|shared|第 \d+ 行/);
    expect((await agent.run("[[hidden]] 和 [[B]] 有什么联系", ctx)).message.content).not.toMatch(/hidden|private/);
  });

  it("requires a full path for duplicate filenames or titles, even in the current folder", async () => {
    const ctx = context([
      { path: "A.md", content: "# 重名\n[[B]]" }, { path: "X/A.md", content: "# 重名" },
      { path: "B.md", content: "" }, { path: "private/A.md", content: "# 重名" }
    ]);
    for (const input of [question, "[[重名]] 和 [[B]] 如何关联？"]) {
      const { message } = await agent.run(input, ctx);
      expect(message.content).toMatch(/同名.*路径/);
      expect(message.content).toContain("X/A");
      expect(message.content).not.toMatch(/private|→|←|第 \d+ 行/);
    }
    expect((await agent.run("[[/A]] 和 [[B]] 如何关联", ctx)).message.content).toContain("[[/A|重名]] → [[/B|B]]");
    expect((await agent.run("[[X/A]] 和 [[B]] 如何关联", ctx)).message.content).toMatch(/未找到.*路径/);
    expect((await agent.run("[[B]] 和 [[b.md]] 如何关联", ctx)).message.content).toContain("同一篇");
    expect((await agent.run("[[Missing]] 和 [[B]] 如何关联", ctx)).message.content).toMatch(/未找到.*笔记/);
  });

  it("leaves explicit searches, other questions, attachments and model routing alone", async () => {
    const ctx = context(notes);
    for (const input of ["/search " + question, "比较 [[A]] 和 [[B]]", "[[A]] 和 [[B]] 和 [[中转]] 有什么联系",
      "Find notes about [[A]] and [[B]]", "How are [[A]] and [[B]] connected? Explain the theory."]) {
      expect((await agent.run(input, ctx)).toolCalls).toEqual(["search_notes"]);
    }
    const attached = await agent.run(question, {
      ...ctx, attachments: [{ id: "1", kind: "text", name: "sample.txt", content: "附件原文", size: 8 }]
    });
    expect(attached.message.content).toContain("离线模式只读");
    expect(attached.toolCalls).toEqual([]);
    const online = new NoteAgentKernel({ provider: {
      name: "stub", async generate() { return "model"; },
      async generateTurn({ messages }) { return { content: messages.at(-1)!.content, toolCalls: [] }; }
    } });
    expect((await online.run(question, ctx)).message.content).toBe(question);
    const simple = new NoteAgentKernel({ provider: { name: "stub", async generate() { return "model"; } } });
    expect((await simple.run(question, ctx)).message.content).toBe("model");
  });
});

describe("offline shortcuts and model tools", () => {
  it.each([
    ["请帮我推荐一些相关链接", "suggest_links"], ["Please summarize this note", "summarize_note"],
    ["为当前笔记生成 MOC", "create_moc"], ["显示当前笔记的关系图谱", "build_graph"]
  ])("keeps the existing shortcut for %s", async (input, tool) => {
    const answer = await agent.run(input, context());
    expect(answer.toolCalls).toEqual([tool]);
    expect(answer.message.content).toMatch(/^离线/);
  });

  it("presents safe immediate links, backlinks and unresolved links, keeping build_graph JSON intact", async () => {
    const ctx = context([...library, { path: "secret.md", content: "[[Home]]" }]);
    const { message, toolCalls } = await agent.run("/graph", ctx);
    expect(toolCalls).toEqual(["build_graph"]);
    expect(message.content).toMatch(/离线[\s\S]*出链[\s\S]*\[\[\/研究\/观测\|观测记录\]\]/);
    expect(message.content).toMatch(/反链[\s\S]*\[\[\/备忘\|备忘\]\]/);
    expect(message.content).toMatch(/未解析[\s\S]*未归档/);
    expect(message.content).not.toMatch(/secret|"nodes"|"edges"/);
    const raw = await builtInTools.find((tool) => tool.name === "build_graph")!.run("", ctx);
    expect(JSON.parse(raw)).toMatchObject({ center: "Home.md", edges: expect.any(Array) });
  });

  it("reports missing notes and empty graphs without showing fabricated links", async () => {
    expect((await agent.run("/graph", context([]))).message.content).toMatch(/不存在|未选择/);
    const { message } = await agent.run("/graph", { ...context([{ path: "A.md", content: "# A" }]), locale: "en" });
    expect(message.content).toMatch(/offline[\s\S]*no .*links/i);
  });

  it("keeps model requests and offline attachment precedence separate from note retrieval", async () => {
    const ctx = context();
    const online = new NoteAgentKernel({ provider: { name: "stub", async generate() { return "model answer"; } } });
    expect((await online.run("/search 潮汐锁定", ctx)).message.content).toBe("model answer");
    const { message } = await agent.run("查找 潮汐锁定", {
      ...ctx, attachments: [{ id: "1", kind: "text", name: "sample.txt", content: "潮汐锁定附件原文", size: 8 }]
    });
    expect(message.content).toContain("潮汐锁定附件原文");
    expect(message.content).not.toContain("观测记录");
  });

  it("keeps search text and graph JSON unchanged inside the model tool loop", async () => {
    const kernel = new NoteAgentKernel({
      provider: {
        name: "stub",
        async generate() { return ""; },
        async generateTurn({ messages }) {
          if (messages.at(-1)?.role === "tool") {
            expect(messages.at(-2)?.content).toBe("- 研究/观测.md: 序言");
            expect(JSON.parse(messages.at(-1)!.content)).toMatchObject({ center: "Home.md", nodes: expect.any(Array) });
            return { content: "done", toolCalls: [] };
          }
          return { content: "", toolCalls: [
            { id: "a", name: "search_notes", arguments: JSON.stringify({ query: "潮汐锁定" }) },
            { id: "b", name: "build_graph", arguments: "{}" }
          ] };
        }
      }
    });
    const { message } = await kernel.run("find notes", context());
    expect(message.content).toBe("done");
  });
});
