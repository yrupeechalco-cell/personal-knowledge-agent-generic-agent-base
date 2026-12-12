/** @vitest-environment jsdom */
import { buildVaultIndex, getNote } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { NoteEditor } from "./NoteEditor";

afterEach(cleanup);

const notes = [
  { path: "History/主题.md", content: "# 主题\n## 来源" },
  { path: "Study/主题.md", content: "# 主题\n## 推导" }
];

function setup() {
  function Example() {
    const [content, setContent] = useState("\uFEFF# 文章\r\n");
    const index = buildVaultIndex([{ path: "Home.md", content }, ...notes]);
    return <>
      <NoteEditor mode="edit" index={index} note={getNote(index, "Home.md")}
        onChange={setContent} onModeChange={() => undefined} />
      <output data-testid="target">{index.outlinks.get("Home.md")?.[0]?.target}</output>
      <output data-testid="raw">{content}</output>
    </>;
  }
  render(<Example />);
  const editor = screen.getByLabelText<HTMLTextAreaElement>("Markdown 编辑器");
  const type = (s: string) => fireEvent.input(editor, {
    target: { value: "# 文章\n" + s, selectionStart: 5 + s.length, selectionEnd: 5 + s.length }
  });
  const key = (key: string) => fireEvent.keyDown(editor, { key });
  return { editor, type, key };
}

describe("link picker in a note", () => {
  it("disambiguates a keyboard choice by path, keeps the file format and positions the caret outside", () => {
    const { editor, type, key } = setup();
    type("参见 [[主题");
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(key("ArrowDown")).toBe(false);
    expect(document.getElementById(editor.getAttribute("aria-activedescendant")!)).toBe(options[1]);
    const expected = notes.find(({ path }) => options[1].textContent!.includes(path))!.path;
    expect(key("Enter")).toBe(false);
    expect(screen.getByTestId("target").textContent).toBe(expected);
    expect(screen.getByTestId("raw").textContent?.startsWith("\uFEFF# 文章\r\n参见 [[")).toBe(true);
    expect(editor.value.endsWith("]]")).toBe(true);
    expect(editor.selectionStart).toBe(editor.value.length);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps composition and Escape native to the text instead of accepting a completion", () => {
    const { editor, type, key } = setup();
    fireEvent.compositionStart(editor);
    type("[[主题");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(key("Enter")).toBe(true);
    fireEvent.compositionEnd(editor);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(key("Escape")).toBe(false);
    fireEvent.keyUp(editor, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.value.endsWith("[[主题")).toBe(true);
    expect(key("Tab")).toBe(true);
  });

  it("also completes /link without duplicating brackets and dismisses when leaving the field", () => {
    const { type, key, editor } = setup();
    type("/link");
    key("Enter");
    const option = screen.getAllByRole("option").find((entry) => entry.textContent!.includes("Study/主题.md"))!;
    fireEvent.mouseDown(option);
    fireEvent.click(option);
    expect(editor.value.split("]]")).toHaveLength(2);
    expect(screen.getByTestId("target").textContent).toBe("Study/主题.md");
    type("[[主题");
    fireEvent.blur(editor);
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
