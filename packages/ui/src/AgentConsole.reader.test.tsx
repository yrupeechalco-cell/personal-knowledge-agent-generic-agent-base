/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildVaultIndex } from "@knowledge-agent/core";
import { AgentConsole } from "./AgentConsole";

afterEach(cleanup);

const index = buildVaultIndex([
  { path: "Course/Unit.md", content: "# Unit\n## Part one\nA result." },
  { path: "Else/Unit.md", content: "other" },
  { path: "Only.md", content: "# Unique" },
  { path: ".obsidian/hidden.md", content: "secret" }
]);

function renderAnswer(content: string) {
  const open = vi.fn();
  const { container } = render(<AgentConsole
    messages={[
      { id: "1", role: "user", content: "[[Only]] **raw question**", createdAt: "" },
      { id: "2", role: "assistant", content, createdAt: "" }
    ]}
    index={index} onOpenCitation={open} diffs={[]} input="" running={false}
    onInputChange={vi.fn()} onRun={vi.fn()} onApply={vi.fn()} />);
  return { answer: container.querySelector(".agent-message.assistant")!, open };
}

describe("agent answers", () => {
  it("renders structure, resolves exact local references and follows the cited line", () => {
    const { answer, open } = renderAnswer([
      "## **复习**", "", "1. [[/Course/Unit|课文]] · 第 3 行: A result.",
      "2. [[Only]] · Line 1: Unique", "", "| 项目 | 来源 |", "| --- | --- |",
      "| 示例 | [段落](Course/Unit.md#Part%20one) |", "", "~~~ts", "const a = '[[Only]]';", "~~~"
    ].join("\n"));
    expect(answer.querySelector("h2 strong")?.textContent).toBe("复习");
    expect(answer.querySelectorAll("ol li")).toHaveLength(2);
    expect(answer.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(answer.querySelector("pre code")?.textContent).toBe("const a = '[[Only]]';");
    expect(answer.querySelectorAll("button")).toHaveLength(3);
    expect(screen.getByText("[[Only]] **raw question**")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "课文" }));
    fireEvent.click(screen.getByRole("button", { name: "Only" }));
    fireEvent.click(screen.getByRole("button", { name: "段落" }));
    expect(open.mock.calls).toEqual([["Course/Unit.md", undefined, 3], ["Only.md", undefined, 1], ["Course/Unit.md", "Part one", undefined]]);
  });

  it("never executes external, ambiguous, missing, embedded or quoted links", () => {
    const { answer } = renderAnswer([
      "[[Unit]] [[Missing]] [[../Only]] [[/.obsidian/hidden]] ![[Only]] `[[Only]]`",
      "![tracking](https://example.test/fake.png) [click](javascript:alert(1)) <img src=x> <script>evil()</script>",
      "- [ ] This cannot update a source note"
    ].join("\n"));
    expect(answer.querySelector("img, script, iframe, a, button, input:enabled")).toBeNull();
    expect(answer.textContent).toContain("Missing");
    expect(answer.textContent).toContain("<img src=x>");
  });

  it("preserves examples starting with frontmatter instead of hiding them as metadata", () => {
    const { answer } = renderAnswer("---\nauthor: Test\n---\nHere is **an example**.");
    expect(answer.textContent).toContain("author: Test");
    expect(answer.querySelector("strong")?.textContent).toBe("an example");
  });
});
