/**
 * @vitest-environment jsdom
 */
import { parseNote } from "@knowledge-agent/core";
import { LanguageProvider } from "@knowledge-agent/ui";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BasesView, type BasesViewProps } from "./BasesView";
import { DEFAULT_BASE_VIEW_SETTINGS, baseViewStorageKey, savedBaseViewsStorageKey } from "./basesModel";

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

function nameView(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "视图名称" }), { target: { value } });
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

  it("saves independent views per vault and restores the whole selection after an empty load", () => {
    const view = props();
    const { rerender } = render(<BasesView {...view} />);
    select("排序字段", "category");
    fireEvent.click(button("切换排序方向"));
    fireEvent.click(button("列"));
    fireEvent.click(screen.getByRole("checkbox", { name: "来源" }));
    fireEvent.click(button("列"));
    select("文档类型", "Paper");
    select("资料分类", "History");
    select("标签", "map");
    select("整理状态", "source");
    fireEvent.change(screen.getByLabelText("筛选数据库"), { target: { value: "index" } });
    fireEvent.click(button("视图"));
    nameView("  待补来源  ");
    fireEvent.click(button("保存当前视图"));
    fireEvent.click(button("视图"));

    fireEvent.click(button("清除筛选"));
    select("排序字段", "title");
    fireEvent.click(button("切换排序方向"));
    fireEvent.click(button("列"));
    fireEvent.click(button("恢复默认列"));
    fireEvent.click(button("视图"));
    nameView("全部");
    fireEvent.click(button("保存当前视图"));
    const savedKey = savedBaseViewsStorageKey(view.sourceKind, view.sourceName);
    const saved = window.localStorage.getItem(savedKey);
    expect(saved).not.toMatch(/Old map|Atlas|\.md|frontmatter|content/);
    for (const other of [{ sourceKind: "web" }, { sourceName: "Synthetic B" }]) {
      rerender(<BasesView {...view} {...other} />);
      fireEvent.click(button("视图"));
      expect(screen.queryByRole("button", { name: "待补来源" })).toBeNull();
    }
    rerender(<BasesView {...view} notes={[]} />);
    rerender(<BasesView {...view} />);
    fireEvent.click(button("视图"));
    fireEvent.click(button("待补来源"));
    expect(screen.getByDisplayValue("index")).toBeTruthy();
    expect(screen.getByText("1 / 3 篇笔记")).toBeTruthy();
    expect(button("Index")).toBeTruthy();
    expect(headers()).not.toContain("来源");
    expect(screen.getByRole("columnheader", { name: "资料分类" }).getAttribute("aria-sort")).toBe("descending");
    for (const [name, value] of [["文档类型", "Paper"], ["资料分类", "History"], ["标签", "map"], ["整理状态", "source"]]) {
      expect(screen.getByRole<HTMLSelectElement>("combobox", { name }).value).toBe(value);
    }
    fireEvent.click(button("清除筛选"));
    fireEvent.click(button("视图"));
    fireEvent.click(button("全部"));
    expect(headers()).toContain("来源");
    expect(screen.getByRole("columnheader", { name: "标题" }).getAttribute("aria-sort")).toBe("ascending");
    expect(window.localStorage.getItem(savedKey)).toBe(saved);
    expect(view.onPropertyChange).not.toHaveBeenCalled();
  });

  it("rejects blank or duplicate names and confirms deletion without changing the live settings", () => {
    const view = props();
    const { unmount } = render(<BasesView {...view} />);
    select("标签", "index");
    fireEvent.click(button("视图"));
    nameView("  ");
    expect(button("保存当前视图").hasAttribute("disabled")).toBe(true);
    nameView("Maps");
    fireEvent.click(button("保存当前视图"));
    fireEvent.click(button("视图"));
    fireEvent.click(button("清除筛选"));
    fireEvent.click(button("视图"));
    nameView(" maps ");
    expect(screen.getByRole("alert").textContent).toContain("已存在");
    expect(button("保存当前视图").hasAttribute("disabled")).toBe(true);
    fireEvent.click(button("Maps"));
    expect(screen.getByText("1 / 3 篇笔记")).toBeTruthy();
    fireEvent.click(button("视图"));
    fireEvent.click(button("删除视图：Maps"));
    fireEvent.click(button("取消"));
    fireEvent.click(button("删除视图：Maps"));
    fireEvent.click(button("确认删除"));
    unmount();
    render(<BasesView {...view} />);
    fireEvent.click(button("视图"));
    expect(screen.queryByRole("button", { name: "Maps" })).toBeNull();
    expect(screen.getByText("1 / 3 篇笔记")).toBeTruthy();
  });

  it("does not overwrite damaged storage or claim success when a write fails", () => {
    const view = props();
    const key = savedBaseViewsStorageKey(view.sourceKind, view.sourceName);
    window.localStorage.setItem(key, "{invalid");
    render(<BasesView {...view} />);
    fireEvent.click(button("视图"));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(window.localStorage.getItem(key)).toBe("{invalid");
    fireEvent.click(button("视图"));
    window.localStorage.removeItem(key);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    fireEvent.click(button("视图"));
    nameView("Maps");
    fireEvent.click(button("保存当前视图"));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Maps" })).toBeNull();
    expect(screen.getByDisplayValue("Maps")).toBeTruthy();
  });

  it("does not replace a view created in another window while naming a new one", () => {
    const view = props();
    const key = savedBaseViewsStorageKey(view.sourceKind, view.sourceName);
    render(<BasesView {...view} />);
    fireEvent.click(button("视图"));
    nameView("Maps");
    const other = JSON.stringify([{ name: "Maps", settings: { ...DEFAULT_BASE_VIEW_SETTINGS, query: "other" } }]);
    window.localStorage.setItem(key, other);
    fireEvent.click(button("保存当前视图"));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(window.localStorage.getItem(key)).toBe(other);
  });

  it("repairs stale options on use without dropping them from other saved views", () => {
    const view = props();
    const settings = {
      ...DEFAULT_BASE_VIEW_SETTINGS, sortKey: "score", visibleProperties: ["score", "summary"],
      filters: { ...DEFAULT_BASE_VIEW_SETTINGS.filters, tag: "study" }
    };
    window.localStorage.setItem(savedBaseViewsStorageKey(view.sourceKind, view.sourceName),
      JSON.stringify([{ name: "Study", settings }]));
    const { rerender } = render(<BasesView {...view} />);
    fireEvent.click(button("视图"));
    fireEvent.click(button("Study"));
    expect(headers()).toEqual(["标题", "路径", "标签", "一句话简介"]);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "排序字段" }).value).toBe("title");
    expect(screen.getByText("3 / 3 篇笔记")).toBeTruthy();
    fireEvent.click(button("视图"));
    nameView("Other");
    fireEvent.click(button("保存当前视图"));
    fireEvent.click(button("视图"));
    const added = parseNote({ path: "New.md", content: "---\nscore: 1\n---\n# New\n#study" });
    rerender(<BasesView {...view} notes={[...notes, added]} />);
    fireEvent.click(button("视图"));
    fireEvent.click(button("Study"));
    expect(screen.getByRole("columnheader", { name: "score" }).getAttribute("aria-sort")).toBe("ascending");
    expect(screen.getByText("1 / 4 篇笔记")).toBeTruthy();
  });

  it("allows local views in English read-only mode and closes the menu with Escape", () => {
    const view = props();
    render(<LanguageProvider initialLocale="en"><BasesView {...view} readOnly /></LanguageProvider>);
    select("Tags", "index");
    fireEvent.click(button("Views"));
    const input = screen.getByRole("textbox", { name: "View name" });
    fireEvent.change(input, { target: { value: "Reading" } });
    fireEvent.click(button("Save current view"));
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(button("Views"));
    expect(screen.queryByRole("button", { name: "Reading" })).toBeNull();
    select("Tags", "");
    fireEvent.click(button("Views"));
    fireEvent.click(button("Reading"));
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Tags" }).value).toBe("index");
    expect(view.onPropertyChange).not.toHaveBeenCalled();
  });
});
