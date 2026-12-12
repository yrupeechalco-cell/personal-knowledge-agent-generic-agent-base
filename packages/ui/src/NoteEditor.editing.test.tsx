/**
 * @vitest-environment jsdom
 */
import { parseNote } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteEditor } from "./NoteEditor";

afterEach(cleanup);

function edit(initial: string) {
  const changed = vi.fn();
  function Draft() {
    const [content, setContent] = useState(initial);
    return <NoteEditor
      mode="edit"
      note={parseNote({ path: "Draft.md", content })}
      onChange={(value) => { changed(value); setContent(value); }}
      onModeChange={() => undefined}
    />;
  }
  render(<Draft />);
  const editor = screen.getByLabelText<HTMLTextAreaElement>("Markdown 编辑器");
  function select(start = editor.value.length, end = start) {
    fireEvent.select(editor, { target: { selectionStart: start, selectionEnd: end } });
  }
  function input(value: string, caret = value.length, inputType = "insertText") {
    fireEvent.input(editor, { inputType, target: { value, selectionStart: caret, selectionEnd: caret } });
  }
  select();
  return { editor, changed, select, input };
}

describe("textarea source fidelity", () => {
  it("keeps the BOM and every untouched line ending when typing, replacing and deleting", () => {
    const source = "\uFEFF一\r\n二\n三\r\n四\n";
    const { editor, changed, input } = edit(source);
    const pos = editor.value.indexOf("三");
    input(editor.value.replace("三", "新三"), pos + 1);
    expect(changed).toHaveBeenLastCalledWith(source.replace("三", "新三"));
    expect(editor.selectionStart).toBe(pos + 1);
    input(editor.value.replace("二\n新", "改"), editor.value.indexOf("二") + 1);
    expect(changed).toHaveBeenLastCalledWith("\uFEFF一\r\n改三\r\n四\n");
    input("重写");
    expect(changed).toHaveBeenLastCalledWith("\uFEFF重写");
  });

  it("uses the edited line's ending for pasted lines and the previous ending at EOF", () => {
    const { editor, changed, input } = edit("a\nb\r\nc\nd\r\ne");
    input("a\nb1\n2\n3\nc\nd\ne", 8);
    expect(changed).toHaveBeenLastCalledWith("a\nb1\r\n2\r\n3\r\nc\nd\r\ne");
    input(editor.value + "\nf");
    expect(changed).toHaveBeenLastCalledWith("a\nb1\r\n2\r\n3\r\nc\nd\r\ne\r\nf");
  });

  it("disambiguates deletion between adjacent identical blank lines by the caret", () => {
    const { changed, input } = edit("a\r\n\n\r\nb");
    input("a\n\nb", 2);
    expect(changed).toHaveBeenLastCalledWith("a\r\n\r\nb");
  });

  it("restores the original separators through native undo and redo of line joins", () => {
    const { changed, input } = edit("\uFEFFA\r\nB\nC");
    input("AB\nC", 1, "deleteContentBackward");
    input("ABC", 2, "deleteContentBackward");
    input("AB\nC", 3, "historyUndo");
    expect(changed).toHaveBeenLastCalledWith("\uFEFFAB\nC");
    input("A\nB\nC", 2, "historyUndo");
    expect(changed).toHaveBeenLastCalledWith("\uFEFFA\r\nB\nC");
    input("AB\nC", 1, "historyRedo");
    expect(changed).toHaveBeenLastCalledWith("\uFEFFAB\nC");
    input("A\nB\nC", 2, "historyUndo");
    expect(changed).toHaveBeenLastCalledWith("\uFEFFA\r\nB\nC");
  });

  it("remembers the source style after temporarily removing the last newline", () => {
    const { changed, input } = edit("A\r\nB");
    input("AB", 1, "deleteContentBackward");
    input("AB\n", 3, "insertLineBreak");
    expect(changed).toHaveBeenLastCalledWith("AB\r\n");
  });

  it("does not duplicate the file BOM when a pasted document also has one", () => {
    const { changed, input } = edit("\uFEFF旧\r\n内容");
    input("\uFEFF新\n内\uFEFF容", 6, "insertFromPaste");
    expect(changed).toHaveBeenLastCalledWith("\uFEFF新\r\n内\uFEFF容");
  });

  it("strips only an incoming file signature before the browser records paste history", () => {
    const { editor, changed, select } = edit("\uFEFF原文\r\n尾");
    select(0, editor.value.length);
    const paste = (text: string) => fireEvent.paste(editor, { clipboardData: { getData: () => text } });
    expect(paste("普通文本")).toBe(true);
    expect(paste("\uFEFF新\r\n正文")).toBe(false);
    expect(changed).toHaveBeenCalledExactlyOnceWith("\uFEFF新\r\n正文");
    expect(editor.value).toBe("新\n正文");
  });

  it("inserts a multiline slash command at textarea offsets with a caret inside the block", () => {
    const { editor, changed, select } = edit("\uFEFF甲\r\n乙\r\n/code\r\n尾\n");
    select(editor.value.indexOf("/code") + 5);
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(false);
    expect(changed).toHaveBeenCalledExactlyOnceWith("\uFEFF甲\r\n乙\r\n```\r\n\r\n```\r\n尾\n");
    expect(editor.selectionStart).toBe(editor.value.indexOf("\n\n") + 1);
    expect(editor.selectionEnd).toBe(editor.selectionStart);
  });

  it("keeps the BOM on a first-line mouse command and restores the wikilink caret", () => {
    const { editor, changed, select } = edit("\uFEFF/link\r\n尾");
    select(editor.value.indexOf("/link") + 5);
    fireEvent.mouseDown(screen.getByRole("option", { name: /双向链接/ }));
    expect(changed).toHaveBeenCalledExactlyOnceWith("\uFEFF[[]]\r\n尾");
    expect(editor.selectionStart).toBe(editor.value.indexOf("]]"));
  });

  it("keeps a dismissed command closed across keyup and leaves Enter native", () => {
    const { editor, changed } = edit("标题\r\n/h2");
    fireEvent.keyDown(editor, { key: "Escape" });
    fireEvent.keyUp(editor, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("Markdown Enter", () => {
  it.each([
    ["- 复习", "\n- "],
    ["+ [X] 完成", "\n+ [ ] "],
    ["  * [ ] 练习", "\n  * [ ] "],
    ["009) [x] 读", "\n010) [ ] "],
    ["9. 读", "\n10. "],
    ["1. 父\r\n    - 子", "\r\n    - "],
    ["- 父\n\t+ 子", "\n\t+ "],
    ["- `示例`", "\n- "],
    ["~~~\n- 示例\n~~~\n- 正文", "\n- "],
    ["> > 引用", "\n> > "],
    ["> 3. [x] 读", "\n> 4. [ ] "],
    ["\uFEFF- 开头", "\n- "]
  ])("continues %j", (line, addition) => {
    const { editor, changed } = edit(line);
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(false);
    expect(changed).toHaveBeenCalledExactlyOnceWith(line + addition);
    expect(editor.selectionStart).toBe(editor.value.length);
  });

  it.each([
    ["- ", ""],
    ["+ [ ] ", ""],
    ["3) ", ""],
    ["> ", ""],
    ["> > ", "> "],
    [">> ", ">"],
    ["> - [ ] ", "> "],
    ["1. 父\r\n   - [ ] ", "1. 父\r\n2. "]
  ])("exits just the innermost empty marker in %j", (line, expected) => {
    const { editor, changed } = edit(line);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(changed).toHaveBeenCalledExactlyOnceWith(expected);
    expect(editor.selectionStart).toBe(editor.value.length);
  });

  it("continues in the middle of a mixed file without touching the next line", () => {
    const { editor, changed, select } = edit("甲\n- 任务\r\n下一行\n");
    select(editor.value.indexOf("务") + 1);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(changed).toHaveBeenCalledExactlyOnceWith("甲\n- 任务\r\n- \r\n下一行\n");
    expect(editor.selectionStart).toBe(editor.value.indexOf("下一行") - 1);
  });

  it.each([
    "正文", "-无空格", "- - -", "    - 代码", "\t- 代码", "    /h2",
    "````md\r\n```\r\n- 代码", "~~~\n> 示例", "> ```md", "> ~~~\n> - 代码",
    "- ```md\n  - 代码", "- `未结束", "1. 例子\n    ~~~\n    - 代码",
    "- ```md\n  /h2", ">   ~~~md", ">```\n> - 示例", "- ``开头只有一个结尾`"
  ])("leaves literal or non-list input %j to the browser", (line) => {
    const { editor, changed } = edit(line);
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("does not continue YAML sequences in frontmatter", () => {
    const { editor, select, changed } = edit("\uFEFF---\r\ntags:\r\n  - 示例\r\n---\r\n正文");
    select(editor.value.indexOf("示例") + 2);
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("does not move or split the text to the right of the caret in a task", () => {
    const { editor, select, changed } = edit("- [ ] 保留文字");
    select(editor.value.indexOf("文字"));
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("keeps the IME result and resumes continuation on the next ordinary Enter", () => {
    const { editor, changed, input } = edit("甲\r\n- 读");
    fireEvent.compositionStart(editor);
    input("甲\n- 读shu");
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    input("甲\n- 读书");
    fireEvent.compositionEnd(editor, { data: "书" });
    expect(changed).toHaveBeenLastCalledWith("甲\r\n- 读书");
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(changed).toHaveBeenLastCalledWith("甲\r\n- 读书\r\n- ");
  });

  it.each(["/h2", "- 中文"])("leaves IME, modified Enter and selected text alone in %s", (line) => {
    const { editor, changed, select } = edit(line);
    for (const modifier of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { ctrlKey: true }]) {
      expect(fireEvent.keyDown(editor, { key: "Enter", ...modifier })).toBe(true);
    }
    fireEvent.compositionStart(editor);
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    fireEvent.compositionEnd(editor);
    select(line.length - 1, line.length);
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });
});
