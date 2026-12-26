/**
 * @vitest-environment jsdom
 */
import { parseNote } from "@knowledge-agent/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoteTagCloud } from "./NoteTagCloud";
import { LanguageProvider } from "./localization";

afterEach(cleanup);

const note = parseNote({ path: "Page.md", content: "---\ntags: [知识存储, 分类]\n---\n# 知识存储\n\n分类整理。" });

describe("NoteTagCloud", () => {
  const topic = parseNote({
    path: "Topic.md",
    content: "---\ntags: [Keep]\n---\n# Prism\n采用迭代算法和搜索策略分析实验数据。 #保留"
  });

  it("selects candidates by cloud type, inspects sources and adds once in extraction order", async () => {
    const onTagsChange = vi.fn();
    const onExtract = async () => ({
      source: "model" as const,
      tags: ["#KEEP", "搜索策略", "Prism", "#保留", "prism", "迭代算法", "实验数据", "Invented"]
    });
    render(<NoteTagCloud note={topic} onExtract={onExtract} onTagsChange={onTagsChange} />);
    fireEvent.click(screen.getByLabelText("使用 Agent 拆解标签"));
    const all = await screen.findByRole("checkbox", { name: "全选" });
    const check = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
    expect(screen.getByText("加入 4 个标签")).toBeTruthy();
    expect(screen.queryByText("Invented")).toBeNull();
    fireEvent.click(all);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "加入 0 个标签" }).disabled).toBe(true);
    fireEvent.click(check("方法"));
    expect(check("搜索策略").checked).toBe(true);
    expect(check("迭代算法").checked).toBe(true);
    expect(check("Prism").checked).toBe(false);
    fireEvent.click(check("搜索策略"));
    expect(check("方法").indeterminate).toBe(true);
    fireEvent.click(check("显示出处"));
    expect(screen.getByText(/标题.*Prism/)).toBeTruthy();
    expect(screen.getAllByText(/正文.*采用迭代算法/).length).toBeGreaterThan(0);
    fireEvent.click(check("Prism"));
    expect(onTagsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("加入 2 个标签"));
    expect(onTagsChange).toHaveBeenCalledExactlyOnceWith([...topic.tags, "Prism", "迭代算法"]);
    expect(screen.queryByLabelText("候选标签")).toBeNull();
  });

  it("discards a selection on granularity change or explicit dismissal without writing", async () => {
    const onTagsChange = vi.fn();
    const onExtract = async () => ({ source: "fallback" as const, tags: ["Prism"] });
    render(
      <LanguageProvider initialLocale="en">
        <NoteTagCloud note={topic} onExtract={onExtract} onTagsChange={onTagsChange} />
      </LanguageProvider>
    );
    fireEvent.click(screen.getByLabelText("Extract tags with Agent"));
    fireEvent.click(await screen.findByLabelText("Show sources"));
    expect(screen.getByText(/Title.*Prism/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Tag extraction granularity"), { target: { value: "1" } });
    expect(screen.queryByLabelText("Suggested tags")).toBeNull();
    fireEvent.click(screen.getByLabelText("Extract tags with Agent"));
    fireEvent.click(await screen.findByText("Discard"));
    expect(onTagsChange).not.toHaveBeenCalled();
  });

  it("ignores a late extraction for a different note with identical text", async () => {
    let finish!: () => void;
    const pending = new Promise<{ source: "local"; tags: string[] }>((resolve) => {
      finish = () => resolve({ source: "local", tags: ["Prism"] });
    });
    const props = { onExtract: () => pending, onTagsChange: vi.fn() };
    const { rerender } = render(<NoteTagCloud note={topic} {...props} />);
    fireEvent.click(screen.getByLabelText("使用 Agent 拆解标签"));
    rerender(<NoteTagCloud note={{ ...topic, path: "Other.md" }} {...props} />);
    await act(async () => finish());
    expect(screen.queryByLabelText("候选标签")).toBeNull();
    expect(props.onTagsChange).not.toHaveBeenCalled();
  });

  it("closes review and edit controls when switching to read-only", async () => {
    const props = {
      note: topic, onTagsChange: vi.fn(),
      onExtract: async () => ({ source: "local" as const, tags: ["Prism"] })
    };
    const { rerender } = render(<NoteTagCloud {...props} />);
    fireEvent.click(screen.getByLabelText("编辑标签"));
    fireEvent.click(screen.getByLabelText("使用 Agent 拆解标签"));
    await screen.findByLabelText("候选标签");
    rerender(<NoteTagCloud {...props} readOnly />);
    expect(screen.queryByLabelText("候选标签")).toBeNull();
    expect(screen.queryByLabelText("删除标签 Keep")).toBeNull();
    rerender(<NoteTagCloud {...props} />);
    expect(screen.queryByLabelText("候选标签")).toBeNull();
    expect(props.onTagsChange).not.toHaveBeenCalled();
  });

  it("lets the user edit the exact tag set", () => {
    const onTagsChange = vi.fn();
    render(<NoteTagCloud note={note} onTagsChange={onTagsChange} />);

    fireEvent.click(screen.getByLabelText("编辑标签"));
    fireEvent.click(screen.getByLabelText("删除标签 分类"));
    expect(onTagsChange).toHaveBeenCalledWith(["知识存储"]);
  });

  it("passes the selected granularity to Agent extraction", () => {
    const onExtract = vi.fn();
    render(<NoteTagCloud note={note} onExtract={onExtract} />);

    fireEvent.change(screen.getByLabelText("标签拆解颗粒度"), { target: { value: "5" } });
    fireEvent.click(screen.getByLabelText("使用 Agent 拆解标签"));
    expect(onExtract).toHaveBeenCalledWith(5);
  });
});
