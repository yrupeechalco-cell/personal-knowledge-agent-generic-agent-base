/**
 * @vitest-environment jsdom
 */
import { buildVaultIndex, getNote, parseNote } from "@knowledge-agent/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteEditor } from "./NoteEditor";

afterEach(cleanup);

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
