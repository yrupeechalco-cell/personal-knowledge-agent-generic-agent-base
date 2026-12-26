import { expect, it } from "vitest";
import { mergeDraft } from "./mergeDraft";

it("preserves byte-level line endings, blank lines and a BOM in nonoverlapping changes", () => {
  expect(mergeDraft("\uFEFFa\r\nb\r\nc", "\uFEFFa\r\nadd\r\nb\r\nc", "\uFEFFa\r\nb\r\nnew\n"))
    .toBe("\uFEFFa\r\nadd\r\nb\r\nnew\n");
  expect(mergeDraft("a\nb\nc\n", "a\nb\nc\nextra", "b\nc\n")).toBe("b\nc\nextra");
});
it("does not guess about concurrent edits to one line, two insertions in one gap or overlapping ranges", () => {
  expect(mergeDraft("a\nb", "x\nb", "y\nb")).toBeUndefined();
  expect(mergeDraft("b", "x\nb", "y\nb")).toBeUndefined();
  expect(mergeDraft("a\nb\nc", "x\nb\ny", "a\nx\nc")).toBeUndefined();
  expect(mergeDraft("a", "a", "b")).toBeUndefined();
  expect(mergeDraft("a", "", "b")).toBeUndefined();
});
