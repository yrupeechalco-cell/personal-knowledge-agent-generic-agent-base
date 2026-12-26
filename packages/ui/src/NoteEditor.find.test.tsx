/**
 * @vitest-environment jsdom
 */
import { parseNote } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "./localization";
import { NoteEditor } from "./NoteEditor";

afterEach(cleanup);

function edit(initial: string) {
  const changed = vi.fn();
  function Draft() {
    const [content, setContent] = useState(initial);
    return <NoteEditor mode="edit" note={parseNote({ path: "Draft.md", content })}
      onModeChange={vi.fn()} onChange={(next) => { changed(next); setContent(next); }} />;
  }
  render(<Draft />);
  return { editor: screen.getByLabelText<HTMLTextAreaElement>("Markdown 编辑器"), changed };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const find = () => screen.getByLabelText<HTMLInputElement>("查找正文");
const replacement = () => screen.getByLabelText<HTMLInputElement>("替换为");
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const shortcut = (target: HTMLElement, key: string) => fireEvent.keyDown(target, { key, ctrlKey: true });

describe("in-note find and replace", () => {
  it("starts at the selected Chinese text, wraps in both directions and returns focus on Escape", () => {
    const { editor, changed } = edit("---\ntitle: 练习\n---\n练习一\n𠮷练习二");
    const first = editor.value.indexOf("练习一");
    const last = editor.value.indexOf("练习二");
    editor.setSelectionRange(last, last + 2);
    expect(shortcut(editor, "f")).toBe(false);
    expect(document.activeElement).toBe(find());
    expect(find().value).toBe("练习");
    expect(screen.getByRole("status").textContent).toBe("2 / 2");
    fireEvent.keyDown(find(), { key: "Enter" });
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([first, first + 2]);
    expect(document.activeElement).toBe(find());
    fireEvent.keyDown(find(), { key: "Enter", shiftKey: true });
    expect(editor.selectionStart).toBe(last);
    fireEvent.click(button("下一个"));
    expect(editor.selectionStart).toBe(first);
    fireEvent.click(button("上一个"));
    expect(editor.selectionStart).toBe(last);
    fireEvent.keyDown(find(), { key: "Escape" });
    expect(screen.queryByLabelText("查找正文")).toBeNull();
    expect(document.activeElement).toBe(editor);
    expect(editor.selectionStart).toBe(last);
    expect(changed).not.toHaveBeenCalled();
  });

  it("replaces literal punctuation and dollar signs once, skips the insertion and allows deletion", () => {
    const { editor, changed } = edit("题.* 题.* 题A");
    shortcut(editor, "f");
    type(find(), "题.*");
    shortcut(find(), "h");
    expect(find().value).toBe("题.*");
    type(replacement(), "$&题.*");
    fireEvent.keyDown(replacement(), { key: "Enter" });
    expect(changed).toHaveBeenCalledExactlyOnceWith("$&题.* 题.* 题A");
    expect(editor.selectionStart).toBe(editor.value.lastIndexOf("题.*"));
    type(replacement(), "");
    fireEvent.click(button("替换"));
    expect(changed).toHaveBeenLastCalledWith("$&题.*  题A");
    type(find(), "没有");
    expect(button("替换").disabled).toBe(true);
    type(find(), "");
    expect(button("全部替换").disabled).toBe(true);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("follows manual caret moves without hijacking typing, and supports F3 from the draft", () => {
    const { editor, changed } = edit("甲 甲 甲");
    shortcut(editor, "h");
    type(find(), "甲");
    type(replacement(), "乙");
    fireEvent.select(editor, { target: { selectionStart: 2, selectionEnd: 2 } });
    expect(screen.getByRole("status").textContent).toBe("2 / 3");
    expect(editor.selectionEnd).toBe(2);
    fireEvent.keyDown(editor, { key: "F3" });
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([4, 5]);
    fireEvent.keyDown(editor, { key: "F3", shiftKey: true });
    fireEvent.click(button("替换"));
    expect(changed).toHaveBeenCalledExactlyOnceWith("甲 乙 甲");
  });

  it("confirms the body count before one bulk edit, preserving BOM, metadata and mixed newlines", () => {
    const header = "\uFEFF--- \r\ntitle: 旧\ntags: [旧]\r\n---\t\r\n";
    const body = "旧\r\n甲\n旧旧\r\n乙\n旧";
    const { editor, changed } = edit(header + body);
    expect(shortcut(editor, "h")).toBe(false);
    type(find(), "旧");
    type(replacement(), "新$1");
    expect(screen.getByRole("status").textContent).toBe("1 / 4");
    fireEvent.click(button("全部替换"));
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(button("取消"));
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(button("全部替换"));
    fireEvent.click(button("确认替换 4 处"));
    expect(changed).toHaveBeenCalledExactlyOnceWith(header + "新$1\r\n甲\n新$1新$1\r\n乙\n新$1");
    expect(document.activeElement).toBe(editor);
    expect(button("全部替换").disabled).toBe(true);
  });

  it("discards stale confirmation when the draft or replacement changes", () => {
    const { editor, changed } = edit("aa aa aa");
    shortcut(editor, "h");
    type(find(), "aa");
    fireEvent.click(button("全部替换"));
    type(replacement(), "b");
    expect(screen.queryByRole("button", { name: /确认替换/ })).toBeNull();
    fireEvent.click(button("全部替换"));
    type(editor, "---\ntitle: aa\n---\naa");
    expect(screen.queryByRole("button", { name: /确认替换/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("1 / 1");
    fireEvent.click(button("替换"));
    expect(changed).toHaveBeenLastCalledWith("---\ntitle: aa\n---\nb");
  });

  it("leaves global search, modified keys and IME composition alone", () => {
    const { editor, changed } = edit("笔记 笔记");
    for (const modifier of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      expect(fireEvent.keyDown(editor, { key: "f", ctrlKey: true, ...modifier })).toBe(true);
    }
    fireEvent.compositionStart(editor);
    expect(shortcut(editor, "h")).toBe(true);
    expect(screen.queryByLabelText("查找正文")).toBeNull();
    fireEvent.compositionEnd(editor);
    fireEvent.keyDown(editor, { key: "h", metaKey: true });
    type(find(), "笔记");
    fireEvent.compositionStart(replacement());
    type(replacement(), "笔");
    expect(fireEvent.keyDown(replacement(), { key: "Enter" })).toBe(true);
    fireEvent.compositionEnd(replacement());
    expect(fireEvent.keyDown(find(), { key: "Enter", keyCode: 229 })).toBe(true);
    expect(editor.selectionStart).toBe(0);
    expect(changed).not.toHaveBeenCalled();
  });

  it("only offers the tool in editable drafts and resets it on note and mode changes", () => {
    const changed = vi.fn();
    const show = (path: string, mode: "edit" | "preview" = "edit", readOnly = false) => (
      <LanguageProvider initialLocale="en">
        <NoteEditor mode={mode} note={parseNote({ path, content: "Draft" })}
          readOnly={readOnly} onChange={changed} onModeChange={vi.fn()} />
      </LanguageProvider>
    );
    const { rerender } = render(show("A.md"));
    fireEvent.click(button("Find in note"));
    type(screen.getByLabelText("Find in body"), "Draft");
    fireEvent.click(button("Show replace"));
    expect(screen.getByLabelText("Replace with")).toBeTruthy();
    rerender(show("B.md"));
    expect(screen.queryByLabelText("Find in body")).toBeNull();
    shortcut(screen.getByLabelText("Markdown editor"), "h");
    rerender(show("B.md", "edit", true));
    expect(screen.queryByLabelText("Replace with")).toBeNull();
    expect(screen.queryByRole("button", { name: "Find in note" })).toBeNull();
    expect(shortcut(screen.getByRole("main"), "h")).toBe(true);
    rerender(show("B.md", "preview"));
    expect(screen.queryByRole("button", { name: "Find in note" })).toBeNull();
    rerender(show("B.md"));
    expect(screen.queryByLabelText("Find in body")).toBeNull();
    expect(changed).not.toHaveBeenCalled();
  });
});
