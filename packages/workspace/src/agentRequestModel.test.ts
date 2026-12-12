import { describe, expect, it } from "vitest";
import { agentMutationApprovalFor, requestedTarget } from "./agentRequestModel";

const notes = (...paths: string[]) => paths.map((path) => ({ path, content: "" }));
const files = notes("A.md", "AA.md", "B.md", "项目/周报.md");

function canDelete(message: string, path: string, snapshot = files, current = "B.md") {
  return agentMutationApprovalFor(message).delete && requestedTarget(message, path, current, snapshot);
}

describe("explicit note deletion", () => {
  it.each([
    "删除 A.md", "删除A.md", "请删除文件 A.md。", "删除笔记 A.md", "删除 `A.md`",
    "Delete A.md", "Please delete the note A.md.", "Remove file \"A.md\""
  ])("authorizes only the named file: %s", (message) => {
    expect(files.filter(({ path }) => canDelete(message, path)).map(({ path }) => path)).toEqual(["A.md"]);
  });

  it.each([
    "删除 A.md 的第二段", "删除 A.md中的链接", "别删除 A.md", "保留 B.md，删除 A.md",
    "撤销刚才对 A.md 的删除", "如果删除 A.md 会怎样", "删除文件夹 A.md", "删除目录A.md",
    "删除 A.md，保留 B.md", "删除 A.md 或 B.md", "删除 A.md，然后总结 B.md",
    "删除 A.md？", "他说“删除 A.md”", "删除 A.md.bak", "删除当前笔记的第二段",
    "Delete the second paragraph of A.md", "Delete A.md's second paragraph", "Don't delete A.md",
    "Keep B.md, delete A.md", "Undo the deletion of A.md", "What if I delete A.md?",
    "Delete the folder A.md", "Delete A.md from the list", "Delete A.md and keep B.md",
    "Delete A.md or B.md", "Delete A.md?", "Delete A.md\nSummarize B.md", "Delete ../A.md",
    "Delete A.md and missing", "Delete \"A.md", "Delete A.md; don't delete B.md"
  ])("rejects non-deletions and mixed requests in full: %s", (message) => {
    expect(agentMutationApprovalFor(message).delete).toBe(false);
  });

  it.each(["删除A.md，保留B.md", "删除A.md或B.md", "删除A.md中的B.md"])(
    "does not reinterpret compact instructions as filenames: %s", (message) => {
      const snapshot = notes("A.md", "B.md", "保留B.md", "A.md或B.md", "A.md中的B.md");
      expect(snapshot.some(({ path }) => canDelete(message, path, snapshot))).toBe(false);
    }
  );

  it.each(["删除 A.md、B.md", "删除A.md和B.md", "删除 A.md，删除 B.md", "Delete A.md and B.md", "Delete A.md; remove B.md."])(
    "binds a simple list to its exact targets: %s", (message) => {
      expect(files.filter(({ path }) => canDelete(message, path)).map(({ path }) => path)).toEqual(["A.md", "B.md"]);
    }
  );

  it("does not let a partial name or absent path borrow a unique match", () => {
    expect(canDelete("删除 AA.md", "A.md")).toBe(false);
    expect(canDelete("删除 旧A.md", "A.md")).toBe(false);
    expect(canDelete("Delete A.md", "other/A.md")).toBe(false);
    expect(canDelete("Delete other/A.md", "other/A.md")).toBe(false);
    expect(canDelete("删除 周报.md", "项目/周报.md")).toBe(true);
  });

  it("matches quoted paths with spaces and does not fall back to a different folder", () => {
    const snapshot = notes("My Notes/A.md", "other/A.md");
    expect(canDelete('Delete "My Notes/A.md"', "My Notes/A.md", snapshot)).toBe(true);
    expect(canDelete("请删除 “My Notes/A.md”", "other/A.md", snapshot)).toBe(false);
    expect(canDelete("删除 项目/周报.md", "旧项目/周报.md", notes("旧项目/周报.md"))).toBe(false);
  });

  it("requires the complete path for duplicate basenames, even for the current note", () => {
    const duplicates = notes("A.md", "one/A.md", "two/A.md", "old/one/A.md");
    for (const { path } of duplicates) {
      expect(canDelete("删除 A.md", path, duplicates, path)).toBe(false);
      expect(canDelete("Delete one\\A.md", path, duplicates)).toBe(path === "one/A.md");
    }
    expect(canDelete("删除 one/A.md", "one/A.md", notes("one/A.md", "one/a.md"))).toBe(false);
  });

  it("does not authorize part of an ambiguous list", () => {
    const duplicates = notes("A.md", "one/B.md", "two/B.md");
    expect(canDelete("Delete A.md and B.md", "A.md", duplicates)).toBe(false);
    expect(canDelete("删除 A.md、缺失.md", "A.md")).toBe(false);
  });

  it.each(["删除这个笔记文件", "删除当前笔记", "Delete the current note", "Remove this file"])(
    "keeps explicit current-note references bound to the current path: %s", (message) => {
      expect(canDelete(message, "B.md")).toBe(true);
      expect(canDelete(message, "A.md")).toBe(false);
    }
  );

  it("preserves creation and explicit restoration", () => {
    expect(agentMutationApprovalFor("请创建一个项目计划文档")).toEqual({ create: true, delete: false, restore: false });
    expect(agentMutationApprovalFor("撤回刚才删除的文档")).toEqual({ create: false, delete: false, restore: true });
    expect(agentMutationApprovalFor("Restore A.md")).toEqual({ create: false, delete: false, restore: true });
    expect(requestedTarget("Restore A.md", "A.md", "", files)).toBe(true);
    expect(requestedTarget("Restore the note A", "A.md", "", files)).toBe(true);
    expect(requestedTarget("恢复 项目/周报.md", "项目/周报.md", "", files)).toBe(true);
  });
});
