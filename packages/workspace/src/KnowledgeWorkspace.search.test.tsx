/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { buildSafetyManifest } from "@knowledge-agent/core";
import { KnowledgeWorkspace, type LoadedVault } from "./KnowledgeWorkspace";

vi.mock("./TagKnowledgeMap", () => ({ TagKnowledgeMap: () => null }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

it("takes a full-text result to the exact source line in both reading and editing modes", async () => {
  const files = [
    { path: "Home.md", content: "# Home" },
    { path: "Long.md", content: ["---", "author: Lin", "---", "# Long", "First", "second paragraph",
      "", "> - Target list item", "", "~~~js", "alpha();", "epsilon();", "~~~", "", "| x | y |", "| --- | --- |",
      "| 23 | resultcell |"].join("\r\n") }
  ];
  const vault: LoadedVault = {
    files, sourceKind: "desktop", sourceName: "search", safetyManifest: buildSafetyManifest(files.map(({ path }) => path))
  };
  const write = vi.fn();
  render(<KnowledgeWorkspace adapter={{ canOpenVault: true, loadInitialVault: () => vault,
    openVault: async () => vault, writeChanges: write }} />);
  await screen.findByTitle("Home.md");
  async function jump(query: string, line: number) {
    fireEvent.keyDown(window, { key: "f", ctrlKey: true, shiftKey: true });
    const input = await screen.findByRole("textbox", { name: "全库搜索" });
    fireEvent.change(input, { target: { value: query } });
    const option = await screen.findByRole("option", { name: new RegExp("第 " + line + " 行") });
    expect(option.textContent).toContain("Long.md");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(input.isConnected).toBe(true);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input.isConnected).toBe(false));
  }
  for (const [query, line] of [["Target", 8], ["epsilon", 12], ["resultcell", 17], ["second", 6]] as const) {
    await jump(query, line);
    await waitFor(() => expect(document.activeElement?.getAttribute("data-source-line")).toBe(String(line)));
    expect(document.activeElement?.textContent).toContain(query);
  }
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  await jump("epsilon", 12);
  const source = document.querySelector<HTMLTextAreaElement>(".markdown-input")!;
  await waitFor(() => expect(document.activeElement).toBe(source));
  expect(source.value.slice(source.selectionStart, source.selectionEnd)).toBe("epsilon();");
  expect(write).not.toHaveBeenCalled();
});
