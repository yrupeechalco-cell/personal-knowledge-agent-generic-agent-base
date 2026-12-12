/**
 * @vitest-environment jsdom
 */
import { parseNote } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileTree } from "./FileTree";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const note = (path: string) => parseNote({ path, content: "" });
const notes = ["A/B/1.md", "A/B/2.md", "A/3.md", "C/4.md", "Last.md"].map(note);
const tabStops = () => Array.from(document.querySelectorAll('.file-tree button[tabindex="0"]'));

function key(key: string) {
  fireEvent.keyDown(document.activeElement!, { key });
}

describe("FileTree interactions", () => {
  it("labels identical sibling titles with their filenames, not unrelated titles in other folders", () => {
    const group = ["A/One.md", "A/Two.md", "B/Only.md"].map((path) => parseNote({ path, content: "# 复习笔记\n#学习" }));
    const onSelect = vi.fn();
    const { rerender } = render(<FileTree notes={group} currentPath="" onSelect={onSelect} />);
    const second = screen.getByRole("treeitem", { name: /Two\.md/ });
    expect(second.textContent).toContain("#学习");
    expect(screen.getByRole("treeitem", { name: /One\.md/ })).toBeTruthy();
    expect(screen.queryByRole("treeitem", { name: /Only\.md/ })).toBeNull();
    fireEvent.click(second);
    expect(onSelect).toHaveBeenCalledWith("A/Two.md");
    rerender(<FileTree notes={group.slice(1)} currentPath="A/Two.md" onSelect={onSelect} />);
    expect(second.textContent).not.toContain("Two.md");
  });

  it("moves one tab stop in visible order, including nested parents, Home and End", () => {
    const onSelect = vi.fn();
    render(<FileTree notes={notes} currentPath="" onSelect={onSelect} />);
    const a = screen.getByTitle("A");
    const b = screen.getByTitle("A/B");
    expect(tabStops()).toEqual([a]);
    a.focus();
    key("ArrowDown");
    expect(document.activeElement).toBe(b);
    key("ArrowRight");
    expect(document.activeElement).toBe(screen.getByTitle("A/B/1.md"));
    key("ArrowDown");
    expect(document.activeElement).toBe(screen.getByTitle("A/B/2.md"));
    key("ArrowLeft");
    expect(document.activeElement).toBe(b);
    key("ArrowLeft");
    expect(b.getAttribute("aria-expanded")).toBe("false");
    key("ArrowDown");
    expect(document.activeElement).toBe(screen.getByTitle("A/3.md"));
    key("ArrowUp");
    expect(document.activeElement).toBe(b);
    key("ArrowRight");
    expect(b.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(b);
    key("End");
    key("ArrowDown");
    expect(document.activeElement).toBe(screen.getByTitle("Last.md"));
    expect(onSelect).not.toHaveBeenCalled();
    key("Enter");
    expect(onSelect.mock.calls).toEqual([["Last.md"]]);
    key("Home");
    key("ArrowUp");
    expect(document.activeElement).toBe(a);
    expect(tabStops()).toEqual([a]);
  });

  it("keeps animated descendants inert and moves focus out before folding the current branch", () => {
    render(<FileTree notes={notes} currentPath="A/B/1.md" onSelect={vi.fn()} />);
    const a = screen.getByTitle("A");
    const current = screen.getByTitle("A/B/1.md");
    current.focus();
    fireEvent.click(a);
    const wrapper = current.closest(".tree-folder-children-wrap.collapsed");
    expect(wrapper?.getAttribute("aria-hidden")).toBe("true");
    expect(wrapper?.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(a);
    expect(tabStops()).toEqual([a]);
    key("ArrowDown");
    expect(document.activeElement).toBe(screen.getByTitle("C"));
    key("ArrowUp");
    key("Enter");
    expect(a.getAttribute("aria-expanded")).toBe("true");
    key("ArrowRight");
    expect(document.activeElement).toBe(screen.getByTitle("A/B"));
  });

  it("reveals an external selection within the sidebar even after expansion, without stealing focus", () => {
    const title = "长标题".repeat(100);
    const path = 'A/B/[special] "link".md';
    const items = [...notes, { ...note(path), title, frontmatter: { summary: "Summary" } }];
    const view = (currentPath: string) => (
      <>
        <input />
        <FileTree notes={items} currentPath={currentPath} onSelect={vi.fn()} />
      </>
    );
    const { rerender } = render(view("Last.md"));
    const folder = screen.getByTitle("A");
    const child = screen.getByTitle("A/B");
    fireEvent.click(child);
    fireEvent.click(folder);
    const input = screen.getByRole("textbox");
    input.focus();
    const target = screen.getByText(title).closest("button")!;
    expect(target.title).toContain(title);
    expect(target.title).toContain(path);
    expect(target.title).toContain("Summary");
    const tree = target.closest<HTMLElement>(".file-tree")!;
    vi.spyOn(tree, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 50, 180, 120));
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 800, 180, 30));
    rerender(view(path));
    expect(folder.getAttribute("aria-expanded")).toBe("true");
    expect(child.getAttribute("aria-expanded")).toBe("true");
    expect(target.getAttribute("aria-current")).toBe("page");
    expect(tabStops()).toEqual([target]);
    expect(tree.scrollTop).toBe(660);
    expect(document.activeElement).toBe(input);
    vi.mocked(target.getBoundingClientRect).mockReturnValue(new DOMRect(0, 200, 180, 30));
    fireEvent.transitionEnd(folder.nextElementSibling!, { propertyName: "grid-template-rows" });
    expect(tree.scrollTop).toBe(720);
    rerender(view(path));
    expect(tree.scrollTop).toBe(720);
    expect(document.activeElement).toBe(input);
  });

  it("respects manual folds and restores the current item after filtering or empty results", () => {
    const view = (items: typeof notes) => <FileTree notes={items} currentPath="A/B/1.md" onSelect={vi.fn()} />;
    const { rerender } = render(view(notes));
    const folder = screen.getByTitle("A");
    fireEvent.click(folder);
    rerender(view([...notes]));
    expect(folder.getAttribute("aria-expanded")).toBe("false");
    rerender(view([notes[4]]));
    expect(tabStops()).toEqual([screen.getByTitle("Last.md")]);
    rerender(view([]));
    expect(tabStops()).toEqual([]);
    rerender(view(notes));
    expect(screen.getByTitle("A").getAttribute("aria-expanded")).toBe("true");
    expect(tabStops()).toEqual([screen.getByTitle("A/B/1.md")]);
  });

  it("does not try to expand an inert ancestor outside the tree", () => {
    render(<section inert><FileTree notes={notes} currentPath="Last.md" onSelect={vi.fn()} /></section>);
    expect(tabStops()).toEqual([screen.getByTitle("Last.md")]);
  });

  it("defers a selection made in a hidden sidebar until it can be measured", () => {
    let resize: (() => void) | undefined;
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect = disconnect;
    });
    const view = (path: string) => <FileTree notes={notes} currentPath={path} onSelect={vi.fn()} />;
    const { rerender } = render(view(""));
    const tree = screen.getByRole("tree");
    const target = screen.getByTitle("Last.md");
    rerender(view("Last.md"));
    expect(tree.scrollTop).toBe(0);
    vi.spyOn(tree, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 180, 180));
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 30000, 180, 30));
    resize?.();
    expect(tree.scrollTop).toBe(29850);
    expect(disconnect).toHaveBeenCalled();
  });

  it("skips row work on unrelated renders with fresh callbacks for 1,000 notes", () => {
    let reads = 0;
    const items = Array.from({ length: 1000 }, (_, i) => {
      const item = note(`Group${i % 20}/Note${i}.md`);
      return {
        ...item,
        get path() { reads++; return item.path; },
        get title() { reads++; return item.title; },
        get frontmatter() { reads++; return item.frontmatter; }
      };
    });
    const old = vi.fn();
    const { container, rerender } = render(
      <FileTree notes={items} currentPath="" onSelect={old} onFolderContextMenu={old} onNoteContextMenu={old} />
    );
    expect(container.querySelectorAll(".tree-note")).toHaveLength(1000);
    expect(reads).toBeGreaterThan(1000);
    const select = vi.fn();
    const folderMenu = vi.fn();
    const noteMenu = vi.fn();
    reads = 0;
    for (let i = 0; i < 5; i++) {
      rerender(
        <FileTree notes={items} currentPath="" onSelect={(path) => select(path)}
          onFolderContextMenu={(folder) => folderMenu(folder.path)} onNoteContextMenu={(item) => noteMenu(item)} />
      );
    }
    expect(reads).toBe(0);
    const folder = screen.getByTitle("Group19");
    const last = screen.getByTitle("Group19/Note999.md");
    folder.focus();
    key("End");
    expect(document.activeElement).toBe(last);
    expect(reads).toBe(0);
    fireEvent.contextMenu(folder);
    fireEvent.contextMenu(last);
    fireEvent.click(last);
    expect(folderMenu).toHaveBeenCalledWith("Group19");
    expect(noteMenu).toHaveBeenCalledWith(items[999]);
    expect(select).toHaveBeenCalledWith("Group19/Note999.md");
    expect(old).not.toHaveBeenCalled();
  });
});
