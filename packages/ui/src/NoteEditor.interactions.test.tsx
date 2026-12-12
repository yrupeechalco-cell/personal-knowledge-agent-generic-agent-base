/**
 * @vitest-environment jsdom
 */
import { buildVaultIndex, getNote, parseNote } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteEditor } from "./NoteEditor";

afterEach(cleanup);

function renderStudyNote(lines: string[]) {
  const index = buildVaultIndex([
    { path: "Lab/Study.md", content: lines.join("\r\n") },
    { path: "Lab/Topic.md", content: "## Part 1\nLocal topic" },
    { path: "Topic.md", content: "# Root topic" }
  ]);
  const select = vi.fn();
  const { container } = render(
    <NoteEditor
      index={index}
      mode="preview"
      note={getNote(index, "Lab/Study.md")}
      readOnly
      onChange={() => undefined}
      onModeChange={() => undefined}
      onSelectGraphNode={select}
    />
  );
  return { article: container.querySelector("article.markdown-preview")!, select };
}

describe("Markdown study notes", () => {
  it("defaults to more space for writing and remembers independent reader and editor preferences", () => {
    const props = { note: parseNote({ path: "Study.md", content: "# Lesson\nEssay" }), onChange: vi.fn(), onModeChange: vi.fn() };
    const { rerender } = render(<NoteEditor {...props} mode="preview" />);
    const field = () => document.querySelector<HTMLElement>(".note-details")!;
    expect(field().hidden).toBe(false);
    rerender(<NoteEditor {...props} mode="edit" />);
    expect(field().hidden).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText("Markdown 编辑器"));
    fireEvent.click(screen.getByRole("button", { name: "展开资料和标签" }));
    rerender(<NoteEditor {...props} mode="preview" />);
    fireEvent.click(screen.getByRole("button", { name: "收起资料和标签" }));
    rerender(<NoteEditor {...props} mode="edit" />);
    expect(field().hidden).toBe(false);
    rerender(<NoteEditor {...props} mode="preview" />);
    expect(field().hidden).toBe(true);
  });

  it("returns to each note's own selection and scroll without stealing focus from an active search", () => {
    const positions = new Map();
    const props = { positions, onChange: vi.fn(), onModeChange: vi.fn() };
    const a = parseNote({ path: "A.md", content: "# Long\nStudy notes\n".repeat(20) });
    const b = parseNote({ path: "B.md", content: "Study notes" });
    const show = (note: typeof a, mode: "edit" | "preview") => (
      <><input aria-label="find" /><NoteEditor {...props} mode={mode} note={note} /></>
    );
    const { rerender } = render(show(a, "preview"));
    const viewer = () => document.querySelector<HTMLElement>(".note-editor")!;
    const input = () => document.querySelector<HTMLTextAreaElement>(".markdown-input")!;
    viewer().scrollTop = 215;
    rerender(show(a, "edit"));
    expect(viewer().scrollTop).toBe(0);
    input().setSelectionRange(40, 52, "backward");
    input().scrollTop = 340;
    const find = screen.getByLabelText("find");
    find.focus();
    rerender(show(b, "edit"));
    expect(document.activeElement).toBe(find);
    expect(input().scrollTop).toBe(0);
    rerender(show(a, "preview"));
    expect(viewer().scrollTop).toBe(215);
    rerender(show(a, "edit"));
    expect([input().selectionStart, input().selectionEnd, input().selectionDirection, input().scrollTop])
      .toEqual([40, 52, "backward", 340]);
    expect(document.activeElement).toBe(find);
    rerender(<NoteEditor {...props} positions={new Map()} mode="edit" note={a} />);
    expect(input().scrollTop).toBe(0);
    expect(input().selectionStart).toBe(0);
  });

  it("can collapse the article details and mini graph without losing in-progress profile edits", () => {
    const note = parseNote({ path: "Study.md", content: "# Lesson\nEssay" });
    render(<NoteEditor mode="preview" note={note} onChange={vi.fn()} onModeChange={vi.fn()}
      onProfileSave={vi.fn()} onSelectGraphNode={vi.fn()}
      miniGraph={{ center: "Study.md", nodes: [{ id: "Study.md", label: "Study", resolved: true, direction: "center", depth: 0 }], edges: [] }}
    />);
    const collapse = screen.getByRole("button", { name: "收起资料和标签" });
    const card = document.querySelector(".article-profile")!;
    fireEvent.click(card.querySelector("button")!);
    const field = card.querySelector("textarea")!;
    fireEvent.change(field, { target: { value: "草稿摘要" } });
    fireEvent.click(collapse);
    expect(card.closest("[hidden]")).not.toBeNull();
    expect(screen.getByText("Essay")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "展开资料和标签" }));
    expect(field.value).toBe("草稿摘要");
    fireEvent.click(screen.getByRole("button", { name: "收起关系小图" }));
    expect(screen.queryByLabelText("当前笔记关系小图")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开关系小图" }));
    expect(screen.getByLabelText("当前笔记关系小图")).toBeTruthy();
  });

  it("keeps cell boundaries, source offsets and alignment across escaped pipes and aliases", () => {
    const { article, select } = renderStudyNote([
      "\uFEFF---", "title: hidden", "---", "## 对照",
      "| 概念 | 例子 | 注解 |",
      "| :--- | :---: | ---: |",
      "| 甲\\|乙 [[Topic|同名]] | `a|b` | [[../Topic|同名]][^a] |",
      "| [[Topic|同名]] | [[Topic|同名]] | [章节](Topic.md#Part%201) |",
      "## 结论", "[^a]: 参见", "  [[../Topic|附注]]"
    ]);
    expect(article.textContent).not.toContain("hidden");
    expect([...article.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual(["概念", "例子", "注解"]);
    expect([...article.querySelectorAll("thead th")].map((th) => th.getAttribute("data-align")))
      .toEqual(["left", "center", "right"]);
    const rows = article.querySelectorAll("tbody tr");
    expect(rows).toHaveLength(2);
    expect(rows[0].children).toHaveLength(3);
    expect(rows[0].children[0].textContent).toContain("甲|乙");
    expect(rows[0].children[1].textContent).toBe("a|b");
    expect(rows[0].children[2].querySelector("sup button")?.getAttribute("title")).toBe("参见 [[../Topic|附注]]");
    expect(article.querySelector('h2[data-outline-line="9"]')?.textContent).toBe("结论");
    article.querySelectorAll(".wikilink-with-preview button").forEach((link) => fireEvent.click(link));
    expect(select.mock.calls).toEqual([
      ["Lab/Topic.md"], ["Topic.md"], ["Lab/Topic.md"], ["Lab/Topic.md"], ["Lab/Topic.md", "Part 1"], ["Topic.md"]
    ]);
  });

  it("requires a matching delimiter row and accepts tables without outer pipes", () => {
    const { article } = renderStudyNote([
      "读 | 写", "--- | --- | ---", "", "反例 | 说明", "abc | ---", "",
      "名称 | 单位", "--- | ---", "长度 | 米", "表外文字"
    ]);
    expect(article.querySelectorAll("table")).toHaveLength(1);
    expect(article.querySelector("tbody")?.textContent).toBe("长度米");
    expect(article.querySelectorAll("tbody td")).toHaveLength(2);
    expect(article.textContent).toContain("反例 | 说明");
    expect(article.textContent).toContain("表外文字");
  });

  it("stops a table at a footnote definition and an unclosed quoted fence at the end of its quote", () => {
    const { article } = renderStudyNote([
      "问题 | 结论", "--- | ---", "比较[^a] | 相等", "[^a]: 甲 | 乙",
      "> ~~~txt", "> [^a] 示例", "## 下一节"
    ]);
    expect(article.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(article.querySelector("td sup button")?.getAttribute("title")).toBe("甲 | 乙");
    expect(article.querySelector("blockquote pre code")?.textContent).toBe("[^a] 示例");
    expect(article.querySelector('[data-outline-line="7"]')?.textContent).toBe("下一节");
  });

  it("renders fenced examples literally and resumes the outline and footnotes after the matching fence", () => {
    const example = [
      "  # 示例", "- [x] [[Topic]]", "> [^a]", "[^fake]: 不收录",
      "| A | B |", "| --- | --- |", "```", "~~~", "<img src='https://example.test/x'>"
    ];
    const { article } = renderStudyNote([
      "````ts demo", ...example, "`````", "## 真标题", "说明[^a] `[^a]`", "[^a]: 正文脚注",
      "~~~", "# 未闭合", "[^b]: 示例"
    ]);
    const blocks = article.querySelectorAll("pre > code");
    expect(blocks).toHaveLength(2);
    expect(blocks[0].textContent).toBe(example.join("\n"));
    expect(blocks[1].textContent).toBe("# 未闭合\n[^b]: 示例");
    expect(article.querySelector("pre code :not(span[data-source-line]), table, blockquote, input, img")).toBeNull();
    expect(blocks[0].children).toHaveLength(example.length);
    expect(blocks[0].querySelector('[data-source-line="10"]')?.textContent).toBe(example[8]);
    expect(article.querySelectorAll("[data-outline-line]")).toHaveLength(1);
    expect(article.querySelector('[data-outline-line="12"]')?.textContent).toBe("真标题");
    expect(article.querySelectorAll(".footnote-reference")).toHaveLength(1);
    expect(article.querySelectorAll(".markdown-footnotes li")).toHaveLength(1);
  });

  it("keeps headings and links visible with an unmatched frontmatter opener", () => {
    const { article, select } = renderStudyNote(["---", "draft: true", "## 要点", "[[Topic|复习]]"]);
    expect(article.textContent).toContain("draft: true");
    expect(article.querySelector('[data-outline-line="3"]')?.textContent).toBe("要点");
    fireEvent.click(screen.getByRole("button", { name: "复习" }));
    expect(select.mock.calls).toEqual([["Lab/Topic.md"]]);
  });

  it("checks only the selected task in the original text, including nested and quoted tasks", () => {
    const content = ["---", "title: Tasks", "---", "- [ ] Same", "  1. [ ]   Same", "> - [X] Done", "~~~", "- [ ] Same", "~~~"].join("\r\n");
    const note = parseNote({ path: "Tasks.md", content });
    const change = vi.fn();
    const { container } = render(<NoteEditor mode="preview" note={note} onChange={change} onModeChange={vi.fn()} />);
    const checks = container.querySelectorAll<HTMLInputElement>(".markdown-task input");
    expect(checks).toHaveLength(3);
    fireEvent.click(checks[1]);
    expect(change).toHaveBeenCalledWith(content.replace("1. [ ]", "1. [x]"));
    fireEvent.click(checks[2]);
    expect(change).toHaveBeenLastCalledWith(content.replace("[X]", "[ ]"));
  });

  it("groups quotes and lists, preserving local links and read-only tasks", () => {
    const { article, select } = renderStudyNote([
      "> 引用 [[Topic|原文]]", "> 第二行[^1]", ">", "> ```md", "> # 示例[^1]", "> ```",
      "3. 读 [根笔记](../Topic.md)", "4. 练习", "- [X] ![[Topic|笔记]]", "- [ ] 订正", "- 小结",
      "1) 复习", "2) 总结", "", "[^1]: 来源"
    ]);
    expect(article.querySelectorAll("blockquote")).toHaveLength(1);
    expect(article.querySelector("blockquote")?.textContent).toContain("第二行");
    expect(article.querySelector("blockquote code")?.textContent).toBe("# 示例[^1]");
    expect(article.querySelectorAll("blockquote sup")).toHaveLength(1);
    expect(article.querySelectorAll("article > ol > li")).toHaveLength(4);
    expect(article.querySelector("ol")?.start).toBe(3);
    expect(article.querySelectorAll("article > ul > li")).toHaveLength(3);
    expect([...article.querySelectorAll<HTMLInputElement>('li input[type="checkbox"]')]
      .map(({ checked, disabled }) => [checked, disabled])).toEqual([[true, true], [false, true]]);
    expect(article.querySelector("li .embedded")).toBeTruthy();
    article.querySelectorAll(".wikilink-with-preview button").forEach((link) => fireEvent.click(link));
    expect(select.mock.calls).toEqual([["Lab/Topic.md"], ["Topic.md"], ["Lab/Topic.md"]]);
  });

  it("keeps indented tasks and examples with their numbered step", () => {
    const { article, select } = renderStudyNote([
      "2. 阅读", "   - [x] [[Topic|复习]]", "   - [ ] 订正[^a]",
      "3. 示例", "   ~~~txt", "   开头", "", "   # 标题 [^a]", "   ~~~",
      "## 小结", "[^a]: 说明"
    ]);
    expect(article.querySelectorAll("article > ol")).toHaveLength(1);
    expect(article.querySelectorAll("ol > li:first-child > ul > li")).toHaveLength(2);
    expect(article.querySelector("ol > li:last-child > pre code")?.textContent).toBe("开头\n\n# 标题 [^a]");
    expect(article.querySelector('[data-outline-line="10"]')?.textContent).toBe("小结");
    expect(article.querySelectorAll("li sup")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "复习" }));
    expect(select.mock.calls).toEqual([["Lab/Topic.md"]]);
  });

  it("never turns raw HTML or remote Markdown into resources or active links", () => {
    const { article } = renderStudyNote([
      "> <script>example()</script>", "* ![图](https://example.test/img)",
      "+ <iframe src='https://example.test'></iframe>", "",
      "| A | B |", "| --- | --- |", "| <img src=x> | [链接](https://example.test/n.md) |"
    ]);
    expect(article.querySelectorAll("ul li")).toHaveLength(2);
    expect(article.querySelector("a, button, img, iframe, script, [src], [href]")).toBeNull();
    expect(article.textContent).toContain("<img src=x>");
  });
});

describe("NoteEditor interactions", () => {
  it.each([true, false])("preserves new concepts but never retries a rejected indexed link (index prop: %s)", (passIndex) => {
    const onSelectGraphNode = vi.fn();
    const index = buildVaultIndex([
      { path: "Lab/Home.md", content: "[[New]] [[Shared]] [[Common]] [bad](Topic.md) ![[../Topic]]" },
      { path: "A/Shared.md", content: "# Common" },
      { path: "B/Shared.md", content: "# Common" },
      { path: "Topic.md", content: "" }
    ]);
    const resolveNote = vi.fn(() => getNote(index, "Topic.md"));
    const { container } = render(
      <NoteEditor
        index={passIndex ? index : undefined}
        mode="preview"
        note={getNote(index, "Lab/Home.md")}
        onChange={() => undefined}
        onModeChange={() => undefined}
        onSelectGraphNode={onSelectGraphNode}
        resolveNote={resolveNote}
      />
    );
    container.querySelectorAll(".markdown-preview button").forEach((button) => fireEvent.click(button));
    expect(onSelectGraphNode.mock.calls).toEqual([["New"], ["Topic.md"]]);
    expect(resolveNote.mock.calls).toEqual(passIndex ? [] : [["Topic.md"]]);
  });

  it("uses the indexed destination and heading for Markdown, local and embedded links", () => {
    const onSelectGraphNode = vi.fn();
    const index = buildVaultIndex([
      { path: "Lab/Home.md", content: [
        "---", "tags: [demo]", "---", "## 本节",
        "[回到这里](#本节) [兄弟](Topic.md#Part%201) [[#本节|当前]]",
        "- ![[../Topic#图|查看]] [[Topic|同级]]",
        "正文[^a]", "[^a]: [附注](../Topic.md)"
      ].join("\r\n") },
      { path: "Lab/Topic.md", content: "## Part 1\nSibling preview" },
      { path: "Topic.md", content: "## 图\nRoot preview" }
    ]);
    const { container } = render(
      <NoteEditor
        index={index}
        mode="preview"
        note={getNote(index, "Lab/Home.md")}
        onChange={() => undefined}
        onModeChange={() => undefined}
        onSelectGraphNode={onSelectGraphNode}
      />
    );

    const links = container.querySelectorAll(".wikilink-with-preview.resolved");
    expect(links).toHaveLength(6);
    expect(links[1].textContent).toContain("Sibling preview");
    expect(links[3].classList.contains("embedded")).toBe(true);
    expect(links[3].textContent).toContain("Root preview");
    for (const label of ["回到这里", "兄弟", "当前", "查看", "同级", "附注"]) {
      fireEvent.click(screen.getByRole("button", { name: new RegExp(label) }));
    }
    expect(onSelectGraphNode.mock.calls).toEqual([
      ["Lab/Home.md", "本节"], ["Lab/Topic.md", "Part 1"], ["Lab/Home.md", "本节"],
      ["Topic.md", "图"], ["Lab/Topic.md"], ["Topic.md"]
    ]);
  });

  it("does not activate examples, external links, ambiguous names or missing relative targets", () => {
    const onSelectGraphNode = vi.fn();
    const index = buildVaultIndex([
      { path: "Lab/Home.md", content: [
        "```", "[[A/Shared]] [root](/Topic.md)", "```",
        "`[[A/Shared]]` <!-- [[A/Shared]] --> %% [[A/Shared]] %%",
        "[external](https://example.test/Topic.md) ![[//host/Topic.md]]",
        "[[Shared]] ![[./Missing]] [relative](Topic.md) [[A/Shared]]"
      ].join("\n") },
      { path: "Topic.md", content: "" },
      { path: "A/Shared.md", content: "" },
      { path: "B/Shared.md", content: "" }
    ]);
    const { container } = render(
      <NoteEditor
        index={index}
        mode="preview"
        note={getNote(index, "Lab/Home.md")}
        onChange={() => undefined}
        onModeChange={() => undefined}
        onSelectGraphNode={onSelectGraphNode}
        resolveNote={() => getNote(index, "Topic.md")}
      />
    );

    const buttons = container.querySelectorAll(".markdown-preview button");
    expect(buttons).toHaveLength(4);
    buttons.forEach((button) => fireEvent.click(button));
    expect(onSelectGraphNode.mock.calls).toEqual([["A/Shared.md"]]);
  });

  it("opens resolved wikilinks and exposes a page preview", () => {
    const onSelectGraphNode = vi.fn();
    const page = parseNote({ path: "Topic.md", content: "# Topic\n\nA useful linked note." });
    const note = parseNote({ path: "Home.md", content: "# Home\n\nRead [[Topic|this topic]]." });

    render(
      <NoteEditor
        mode="preview"
        note={note}
        onChange={() => undefined}
        onModeChange={() => undefined}
        onSelectGraphNode={onSelectGraphNode}
        resolveNote={(target) => target === "Topic" ? page : undefined}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "this topic" }));
    expect(onSelectGraphNode).toHaveBeenCalledWith("Topic.md");
    expect(screen.getByRole("tooltip").textContent).toContain("A useful linked note.");
  });

  it("applies a slash command from the keyboard", () => {
    function Harness() {
      const [content, setContent] = useState("/");
      return (
        <NoteEditor
          mode="edit"
          note={parseNote({ path: "Draft.md", content })}
          onChange={setContent}
          onModeChange={() => undefined}
        />
      );
    }

    render(<Harness />);
    const editor = screen.getByLabelText("Markdown 编辑器");
    fireEvent.select(editor, { target: { selectionStart: 1, selectionEnd: 1 } });
    expect(screen.getByRole("listbox", { name: "斜杠命令" })).toBeTruthy();
    fireEvent.keyDown(editor, { key: "Enter" });
    expect((editor as HTMLTextAreaElement).value).toBe("# ");
  });
});
