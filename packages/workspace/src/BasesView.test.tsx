/**
 * @vitest-environment jsdom
 */
import { parseNote } from "@knowledge-agent/core";
import { LanguageProvider } from "@knowledge-agent/ui";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BasesView, type BasesViewProps } from "./BasesView";
import { baseViewStorageKey } from "./basesModel";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const notes = [
  parseNote({
    path: "Atlas.md",
    content: "---\ntags: [map]\ntype: Paper\ndomain: History\nabstract: Old map\nurl: Atlas\n---\n# Atlas"
  }),
  parseNote({
    path: "Index.md",
    content: "---\ntags: [map, index]\ndocument_type: Paper\ncategory: History\n---\n# Index"
  }),
  parseNote({ path: "Draft.md", content: "# Draft" })
];

function props(): BasesViewProps {
  return {
    notes,
    sourceKind: "desktop",
    sourceName: "Synthetic A",
    onOpenNote: vi.fn(),
    onPropertyChange: vi.fn()
  };
}

function button(name: string) {
  return screen.getByRole("button", { name });
}

function headers() {
  return screen.getAllByRole("columnheader").map((header) => header.textContent);
}

function select(name: string, value: string) {
  fireEvent.change(screen.getByRole("combobox", { name }), { target: { value } });
}

describe("BasesView", () => {
  it("toggles from the actual default columns and remembers hiding the last one", () => {
    const view = props();
    const { unmount } = render(<BasesView {...view} />);
    fireEvent.click(button("列"));
    const checked = screen.getAllByRole("checkbox", { checked: true });
    expect(checked).toHaveLength(4);
    fireEvent.click(checked[0]);
    expect(screen.getAllByRole("checkbox", { checked: true })).toEqual(checked.slice(1));
    for (const checkbox of checked.slice(1)) fireEvent.click(checkbox);
    expect(headers()).toEqual(["标题", "路径", "标签"]);
    unmount();
    render(<BasesView {...view} />);
    expect(headers()).toEqual(["标题", "路径", "标签"]);
    fireEvent.click(button("列"));
    fireEvent.click(button("恢复默认列"));
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(4);
    fireEvent.keyDown(screen.getAllByRole("checkbox")[0], { key: "Escape" });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(document.activeElement).toBe(button("列"));
  });

  it("does not duplicate tags or legacy profile fields in the table or sort list", () => {
    render(<BasesView {...props()} />);
    expect(headers()).toEqual(["标题", "路径", "标签", "文档类型", "资料分类", "一句话简介", "来源"]);
    const options = within(screen.getByRole("combobox", { name: "排序字段" })).getAllByRole("option");
    expect(options.map((option) => option.getAttribute("value"))).toEqual([
      "title", "path", "tags", "document_type", "category", "summary", "source"
    ]);
  });

  it("never writes on a plain blur, even for arrays or missing properties", () => {
    const view = props();
    view.notes = [parseNote({ path: "List.md", content: "---\nitems: [one, two]\n---\n# List" }), notes[2]];
    render(<BasesView {...view} />);
    for (const input of screen.getAllByRole("textbox", { name: /items/ })) {
      fireEvent.focus(input);
      fireEvent.blur(input);
    }
    expect(view.onPropertyChange).not.toHaveBeenCalled();
  });

  it("can fill missing profile fields even if no note in the vault has them yet", () => {
    const view = props();
    render(<BasesView {...view} notes={[notes[2]]} />);
    select("整理状态", "document_type");
    const type = screen.getByRole("textbox", { name: "Draft · 文档类型" });
    fireEvent.change(type, { target: { value: "Note" } });
    fireEvent.blur(type);
    expect(view.onPropertyChange).toHaveBeenCalledExactlyOnceWith("Draft.md", "document_type", "Note");
    fireEvent.click(button("列"));
    fireEvent.click(screen.getByRole("checkbox", { name: "作者" }));
    expect(screen.getByRole("textbox", { name: "Draft · 作者" })).toBeTruthy();
  });

  it("cancels with Escape, respects IME composition and commits a changed alias under its canonical key", () => {
    const view = props();
    render(<BasesView {...view} />);
    const summary = screen.getByRole<HTMLInputElement>("textbox", { name: "Atlas · 一句话简介" });
    summary.focus();
    fireEvent.change(summary, { target: { value: "Discard" } });
    fireEvent.keyDown(summary, { key: "Enter", isComposing: true });
    expect(document.activeElement).toBe(summary);
    fireEvent.keyDown(summary, { key: "Escape" });
    expect(summary.value).toBe("Old map");
    expect(view.onPropertyChange).not.toHaveBeenCalled();
    summary.focus();
    fireEvent.change(summary, { target: { value: "Revised map" } });
    fireEvent.keyDown(summary, { key: "Enter" });
    expect(view.onPropertyChange).toHaveBeenCalledExactlyOnceWith("Atlas.md", "summary", "Revised map");
  });

  it("retains stacked filters per source through empty loads, clearing them without resetting the sort or columns", () => {
    const view = props();
    const { rerender } = render(<BasesView {...view} />);
    select("排序字段", "category");
    fireEvent.click(button("列"));
    fireEvent.click(screen.getByRole("checkbox", { name: "来源" }));
    fireEvent.click(button("列"));
    select("文档类型", "Paper");
    select("资料分类", "History");
    select("标签", "map");
    select("整理状态", "source");
    fireEvent.change(screen.getByLabelText("筛选数据库"), { target: { value: "index" } });
    expect(screen.getByText("1 / 3 篇笔记")).toBeTruthy();
    expect(button("Index")).toBeTruthy();
    rerender(<BasesView {...view} sourceName="Synthetic B" />);
    expect(screen.getByText("3 / 3 篇笔记")).toBeTruthy();
    expect(headers()).toContain("来源");
    select("标签", "index");
    rerender(<BasesView {...view} notes={[]} />);
    expect(screen.getByText("暂无笔记")).toBeTruthy();
    rerender(<BasesView {...view} />);
    expect(screen.getByText("1 / 3 篇笔记")).toBeTruthy();
    expect(screen.getByDisplayValue("index")).toBeTruthy();
    expect(screen.getByDisplayValue("缺少来源")).toBeTruthy();
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "标签" }).value).toBe("map");
    select("整理状态", "tags");
    expect(screen.getByText("没有匹配的笔记")).toBeTruthy();
    fireEvent.click(button("清除筛选"));
    expect(screen.getByText("3 / 3 篇笔记")).toBeTruthy();
    expect(headers()).not.toContain("来源");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "排序字段" }).value).toBe("category");
    rerender(<BasesView {...view} sourceName="Synthetic B" />);
    expect(screen.getByText("1 / 3 篇笔记")).toBeTruthy();
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "标签" }).value).toBe("index");
  });

  it("supports read-only retrieval, localization and legacy automatic columns without writing notes", () => {
    const view = props();
    window.localStorage.setItem(baseViewStorageKey(view.sourceKind, view.sourceName), JSON.stringify({
      visibleProperties: [], sortKey: "domain"
    }));
    render(<LanguageProvider initialLocale="en"><BasesView {...view} readOnly /></LanguageProvider>);
    expect(screen.getByText("Read only")).toBeTruthy();
    expect(screen.getByText("Old map")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /Atlas/ })).toBeNull();
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort field" }).value).toBe("category");
    select("Tags", "map");
    fireEvent.click(button("Atlas"));
    expect(view.onOpenNote).toHaveBeenCalledWith("Atlas.md");
    expect(view.onPropertyChange).not.toHaveBeenCalled();
  });

  it("keeps the current view across data refreshes when storage is unavailable", () => {
    const view = props();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    const { rerender } = render(<BasesView {...view} />);
    select("标签", "map");
    rerender(<BasesView {...view} notes={[...notes, parseNote({ path: "X.md", content: "---\nx: 1\n---\n# X" })]} />);
    expect(screen.getByText("2 / 4 篇笔记")).toBeTruthy();
  });
});
