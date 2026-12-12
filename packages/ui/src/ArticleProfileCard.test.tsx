/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseNote } from "@knowledge-agent/core";
import { ArticleProfileCard } from "./ArticleProfileCard";

afterEach(cleanup);

function edit() {
  fireEvent.click(screen.getByRole("button", { name: "编辑资料卡" }));
}

function field(name: string | RegExp) {
  return screen.getByRole<HTMLInputElement | HTMLTextAreaElement>("textbox", { name });
}

function saveButton() {
  return screen.getByRole<HTMLButtonElement>("button", { name: "保存资料卡" });
}

describe("ArticleProfileCard", () => {
  it("shows article metadata and reuses tags as keywords", () => {
    const note = parseNote({
      path: "Research/Test.md",
      content: "---\nsummary: \"一句话简介\"\ntags: [知识库, 分类]\ndocument_type: \"论文\"\ncreated: \"2026-07-24\"\n---\n# Test"
    });
    render(<ArticleProfileCard note={note} readOnly />);

    expect(screen.getByText("一句话简介")).toBeTruthy();
    expect(screen.getByText("论文")).toBeTruthy();
    expect(screen.getByText("#知识库")).toBeTruthy();
    expect(screen.getByText("#分类")).toBeTruthy();
  });

  it("keeps the excerpt display-only and saves only explicit values in the seven-field profile", () => {
    const onSave = vi.fn();
    const note = parseNote({ path: "Test.md", content: "# Test\n\n正文第一句。" });
    render(<ArticleProfileCard note={note} onSave={onSave} />);

    expect(screen.getByText(note.excerpt)).toBeTruthy();
    edit();
    expect(screen.getAllByRole<HTMLInputElement>("textbox").map((input) => input.value)).toEqual(Array(7).fill(""));
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(field("作者"), { target: { value: "  Ann  " } });
    expect(screen.getByText("1/7 项已填写")).toBeTruthy();
    fireEvent.click(saveButton());

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      summary: "", documentType: "", category: "", source: "", author: "Ann", created: "", published: ""
    });
  });

  it("drops the draft when switching between notes with the same filename", () => {
    const first = parseNote({ path: "A/Test.md", content: "---\nauthor: Ann\n---\n# Test" });
    const second = parseNote({ path: "B/Test.md", content: "---\nauthor: Bo\n---\n# Test" });
    const onSave = vi.fn();
    const { rerender } = render(<ArticleProfileCard note={first} onSave={onSave} />);
    edit();
    fireEvent.change(field("作者"), { target: { value: "Draft A" } });
    const oldSave = saveButton();

    rerender(<ArticleProfileCard note={second} onSave={onSave} />);
    fireEvent.click(oldSave);
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.getByText("Bo")).toBeTruthy();
    edit();
    expect(field("作者").value).toBe("Bo");
    fireEvent.change(field("来源"), { target: { value: "Source B" } });
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ author: "Bo", source: "Source B" }));
    rerender(<ArticleProfileCard note={first} onSave={onSave} />);
    edit();
    expect(field("作者").value).toBe("Ann");
  });

  it("merges local changes including clears into the latest profile for the same path", () => {
    const path = "Test.md";
    const first = parseNote({ path, content: "---\ndescription: Old\nauthors: [Ann, Bo]\ncreated_at: 2025/1/2\n---\n# Test" });
    const latest = parseNote({ path, content: "---\ndescription: Remote\nauthors: [Cy, Di]\ncreated_at: 2025/1/2\nurl: Updated\ntags: [new]\n---\n# Changed" });
    const onSave = vi.fn();
    const { rerender } = render(<ArticleProfileCard note={first} onSave={onSave} />);
    edit();
    expect(field("录入日期").value).toBe("2025-01-02");
    fireEvent.change(field(/一句话简介/), { target: { value: "Local" } });
    fireEvent.change(field("录入日期"), { target: { value: "" } });
    fireEvent.change(field("作者"), { target: { value: "Temporary" } });
    fireEvent.change(field("作者"), { target: { value: "Ann / Bo" } });

    rerender(<ArticleProfileCard note={latest} onSave={onSave} />);
    expect(field("作者").value).toBe("Cy / Di");
    expect(field("来源").value).toBe("Updated");
    expect(field(/一句话简介/).value).toBe("Local");
    expect(field("录入日期").value).toBe("");
    expect(screen.getByText("#new")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("一句话简介");
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith({
      summary: "Local", documentType: "", category: "", source: "Updated", author: "Cy / Di", created: "", published: ""
    });
  });

  it("honors an explicit clear after a concurrent edit and lets resolved fields follow later updates", () => {
    const note = (author: string, source: string) => parseNote({
      path: "Test.md",
      content: `---\nauthor: "${author}"\nsource: "${source}"\n---\n# Test`
    });
    const onSave = vi.fn();
    const { rerender } = render(<ArticleProfileCard note={note("", "")} onSave={onSave} />);
    edit();
    fireEvent.change(field("作者"), { target: { value: "Ann" } });
    fireEvent.change(field("来源"), { target: { value: "Draft" } });
    rerender(<ArticleProfileCard note={note("Ann", "Remote")} onSave={onSave} />);
    fireEvent.change(field("来源"), { target: { value: "" } });
    expect(field("来源").value).toBe("");

    rerender(<ArticleProfileCard note={note("Bo", "Remote")} onSave={onSave} />);
    expect(field("作者").value).toBe("Bo");
    fireEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ author: "Bo", source: "" }));
  });

  it.each(["readOnly", "no callback"])("discards the draft when editing becomes unavailable: %s", (reason) => {
    const note = parseNote({ path: "Test.md", content: "# Test" });
    const onSave = vi.fn();
    const { rerender } = render(<ArticleProfileCard note={note} onSave={onSave} />);
    edit();
    fireEvent.change(field("来源"), { target: { value: "Unsaved" } });
    rerender(<ArticleProfileCard note={note} readOnly={reason === "readOnly"} onSave={reason === "readOnly" ? onSave : undefined} />);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    rerender(<ArticleProfileCard note={note} onSave={onSave} />);
    edit();
    expect(field("来源").value).toBe("");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("cancels with Escape or the button, restores focus and reopens the latest values", () => {
    const note = parseNote({ path: "Test.md", content: "# Test" });
    const latest = parseNote({ path: note.path, content: "---\nsummary: Updated\n---\n# Test" });
    const onSave = vi.fn();
    const { rerender } = render(<ArticleProfileCard note={note} onSave={onSave} />);
    edit();
    const summary = field("一句话简介");
    expect(document.activeElement).toBe(summary);
    fireEvent.change(summary, { target: { value: "Draft" } });
    rerender(<ArticleProfileCard note={latest} onSave={onSave} />);
    fireEvent.keyDown(summary, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "编辑资料卡" }));
    edit();
    expect(field("一句话简介").value).toBe("Updated");
    fireEvent.change(field("文档类型"), { target: { value: "文章" } });
    fireEvent.click(screen.getByRole("button", { name: "取消编辑资料卡" }));
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
    expect(onSave).not.toHaveBeenCalled();
  });

  it.each(["ctrlKey", "metaKey"])("saves once with %s+Enter but not for unchanged, multiline or composing input", (modifier) => {
    const note = parseNote({ path: "Test.md", content: "---\nsummary: Original\n---\n# Test" });
    const onSave = vi.fn();
    render(<ArticleProfileCard note={note} onSave={onSave} />);
    edit();
    const summary = field(/一句话简介/);
    const shortcut = { key: "Enter", [modifier]: true };
    fireEvent.change(summary, { target: { value: " Original " } });
    fireEvent.keyDown(summary, shortcut);
    expect(saveButton().disabled).toBe(true);
    fireEvent.change(summary, { target: { value: "Updated" } });
    fireEvent.keyDown(summary, { key: "Enter" });
    fireEvent.keyDown(summary, { ...shortcut, isComposing: true });
    fireEvent.keyDown(summary, { key: "Escape", isComposing: true });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(summary, shortcut);
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ summary: "Updated" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "编辑资料卡" }));
  });
});
