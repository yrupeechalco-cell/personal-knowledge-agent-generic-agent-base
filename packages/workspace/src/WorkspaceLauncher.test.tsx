/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LanguageProvider } from "@knowledge-agent/ui";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLauncher } from "./WorkspaceLauncher";
import type { WorkspaceLauncherItem } from "./workspaceLauncherModel";

afterEach(() => cleanup());

const items: WorkspaceLauncherItem[] = [
  { id: "graph", kind: "command", label: "打开关系图谱", shortcut: "Ctrl+G" },
  { id: "search", kind: "command", label: "全库搜索" }
];

describe("WorkspaceLauncher", () => {
  it("toggles link filters in each search branch while keeping quoted text and keyboard focus", () => {
    const original = 'content:"has:broken OR draft" OR [status:"ready OR done"]';
    function Search() {
      const [query, setQuery] = useState(original);
      return <WorkspaceLauncher items={[]} mode="search" onClose={vi.fn()} onQueryChange={setQuery}
        onSelect={vi.fn()} open query={query} />;
    }
    render(<LanguageProvider initialLocale="zh-CN"><Search /></LanguageProvider>);

    const input = screen.getByRole("textbox", { name: "全库搜索" }) as HTMLInputElement;
    const broken = screen.getByRole("button", { name: "断链", pressed: false });
    fireEvent.click(broken);
    expect(input.value).toBe('content:"has:broken OR draft" has:broken OR [status:"ready OR done"] has:broken');
    expect(document.activeElement).toBe(input);
    expect(broken.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(broken);
    expect(input.value).toBe(original);

    fireEvent.change(input, { target: { value: "tag:#work -is:isolated" } });
    fireEvent.click(screen.getByRole("button", { name: "孤立笔记", pressed: false }));
    fireEvent.click(screen.getByRole("button", { name: "未被引用" }));
    expect(input.value).toBe("tag:#work is:isolated is:unreferenced");
    fireEvent.change(input, { target: { value: "IS:ISOLATED" } });
    fireEvent.click(screen.getByRole("button", { name: "孤立笔记", pressed: true }));
    expect(input.value).toBe("");
  });

  it("offers English link filters even before typing, only in vault search", () => {
    const onQueryChange = vi.fn();
    const launcher = (mode: "search" | "notes") => (
      <LanguageProvider initialLocale="en">
        <WorkspaceLauncher items={[]} mode={mode} onClose={vi.fn()} onQueryChange={onQueryChange}
          onSelect={vi.fn()} open query="" />
      </LanguageProvider>
    );
    const { rerender } = render(launcher("search"));
    for (const [label, query] of [["Broken links", "has:broken"], ["Unreferenced", "is:unreferenced"], ["Isolated notes", "is:isolated"]]) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(onQueryChange).toHaveBeenLastCalledWith(query);
    }
    rerender(launcher("notes"));
    expect(screen.queryByRole("button", { name: "Broken links" })).toBeNull();
  });

  it("supports keyboard selection and modifier semantics", () => {
    const onSelect = vi.fn();

    render(
      <LanguageProvider initialLocale="zh-CN">
        <WorkspaceLauncher
          items={items}
          mode="commands"
          onClose={vi.fn()}
          onQueryChange={vi.fn()}
          onSelect={onSelect}
          open
          query=""
        />
      </LanguageProvider>
    );

    const input = screen.getByRole("textbox", { name: "命令面板" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, shiftKey: true });

    expect(onSelect).toHaveBeenCalledWith(items[1], {
      createExact: true,
      openInNewTab: true
    });
  });

  it("closes with Escape and from the backdrop", () => {
    const onClose = vi.fn();
    const { container } = render(
      <LanguageProvider initialLocale="zh-CN">
        <WorkspaceLauncher
          items={items}
          mode="notes"
          onClose={onClose}
          onQueryChange={vi.fn()}
          onSelect={vi.fn()}
          open
          query=""
        />
      </LanguageProvider>
    );

    fireEvent.keyDown(screen.getByRole("textbox", { name: "快速切换" }), { key: "Escape" });
    fireEvent.mouseDown(container.querySelector(".workspace-launcher-backdrop") as HTMLElement);

    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
