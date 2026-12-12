import { describe, expect, it } from "vitest";
import { applyWrittenChanges, reconcileDiskSnapshot, retainPendingEdits } from "./workspacePersistence";

const note = (path: string, content: string) => ({ path, content });

describe("disk snapshot reconciliation", () => {
  it("keeps the pre-operation write guard for a conflicting draft, not the external text", () => {
    const before = [note("A.md", "original"), note("B.md", "b"), note("C.md", "c")];
    const current = [note("A.md", "mine"), note("B.md", "new b"), note("C.md", "c")];
    const disk = [note("A.md", "external"), note("B.md", "b"), note("C.md", "new c")];

    const { files, base, conflicts } = reconcileDiskSnapshot(disk, before, current);

    expect(files).toEqual([current[0], current[1], disk[2]]);
    expect(base).toEqual([before[0], disk[1], disk[2]]);
    expect(conflicts).toEqual(["A.md"]);
    expect(disk[0].content).toBe("external");
    expect(applyWrittenChanges(base, [{ kind: "modified", path: "B.md", before: "b", after: "new b" }]))
      .toEqual([before[0], current[1], disk[2]]);
  });

  it("keeps a new draft create-only when a restore creates the same path", () => {
    const disk = [note("Restored.md", "restored")];
    const current = [note("Restored.md", "")];
    expect(reconcileDiskSnapshot(disk, [], current)).toEqual({
      files: current, base: [], conflicts: ["Restored.md"]
    });
  });

  it("guards edits against external deletion and deletions against external edits", () => {
    const before = [note("A.md", ""), note("B.md", "b")];
    const current = [note("A.md", "mine")];
    const disk = [note("B.md", "external")];
    const result = reconcileDiskSnapshot(disk, before, current);
    expect(result.files).toEqual(current);
    expect(result.base).toEqual(expect.arrayContaining(before));
    expect(result.base).toHaveLength(2);
    expect(result.conflicts.sort()).toEqual(["A.md", "B.md"]);
  });

  it("accepts identical edits, creations and deletions without leaving pending changes", () => {
    const before = [note("A.md", "a"), note("B.md", "b")];
    const current = [note("A.md", "same"), note("C.md", "new")];
    const disk = current.map((file) => ({ ...file, modifiedAt: "disk" }));
    expect(reconcileDiskSnapshot(disk, before, current)).toEqual({ files: disk, base: disk, conflicts: [] });
  });

  it("combines independent additions and removals, including a pending deletion after a move", () => {
    const before = [note("A.md", "a"), note("B.md", "b")];
    const disk = [note("Moved.md", "a"), note("External.md", "external")];
    const current = [before[1], note("New.md", "mine")];
    expect(reconcileDiskSnapshot(disk, before, current, [{ from: "A.md", to: "Moved.md" }])).toEqual({
      files: [disk[1], current[1]], base: disk, conflicts: []
    });
  });

  it("moves a draft and its old guard together and detects a concurrent backlink rewrite", () => {
    const before = [note("Old/A.md", "a"), note("Index.md", "[[Old/A]]")];
    const current = [note("Old/A.md", "mine"), note("Index.md", "[[Old/A]] plus text")];
    const disk = [note("New/A.md", "external"), note("Index.md", "[[New/A]]")];
    const moves = [{ from: "Old\\A.md", to: "New/A.md" }];
    const result = reconcileDiskSnapshot(disk, before, current, moves);
    expect(result.files).toEqual([note("New/A.md", "mine"), current[1]]);
    expect(result.base).toEqual([note("New/A.md", "a"), before[1]]);
    expect(result.conflicts.sort()).toEqual(["Index.md", "New/A.md"]);
    expect(retainPendingEdits(disk, before, current, moves)).toEqual(result.files);
    expect(before[0].path).toBe("Old/A.md");
    expect(current[0].path).toBe("Old/A.md");
  });

  it("carries an edit across a case-only rename and accepts a clean backlink rewrite", () => {
    const before = [note("A.md", "a"), note("Index.md", "[[A]]")];
    const disk = [note("a.md", "a"), note("Index.md", "[[a]]")];
    const current = [note("A.md", "mine"), before[1]];
    expect(reconcileDiskSnapshot(disk, before, current, [{ from: "A.md", to: "a.md" }])).toEqual({
      files: [note("a.md", "mine"), disk[1]], base: disk, conflicts: []
    });
  });

  it("retains both local drafts if a new draft occupies the move destination", () => {
    const before = [note("A.md", "a")];
    const disk = [note("B.md", "a")];
    const current = [note("A.md", "edited"), note("B.md", "new")];
    const result = reconcileDiskSnapshot(disk, before, current, [{ from: "A.md", to: "B.md" }]);
    expect(result.files).toEqual(expect.arrayContaining(current));
    expect(result.base).toEqual(before);
    expect(result.conflicts.sort()).toEqual(["A.md", "B.md"]);
  });

  it("protects the whole occupied move chain but still moves unrelated drafts", () => {
    const before = [note("A.md", "a"), note("B.md", "b"), note("D.md", "d")];
    const current = [note("A.md", "one"), note("B.md", "two"), note("C.md", "three"), note("D.md", "four")];
    const disk = [note("B.md", "a"), note("C.md", "b"), note("E.md", "d")];
    const result = reconcileDiskSnapshot(disk, before, current, [
      { from: "A.md", to: "B.md" }, { from: "B.md", to: "C.md" }, { from: "D.md", to: "E.md" }
    ]);
    expect(result.files).toEqual(expect.arrayContaining([...current.slice(0, 3), note("E.md", "four")]));
    expect(result.base).toEqual(expect.arrayContaining([before[0], before[1], disk[2]]));
    expect(result.conflicts.sort()).toEqual(["A.md", "B.md", "C.md"]);
  });

  it("does not remove a case-distinct sibling when replaying a local deletion", () => {
    const before = [note("A.md", "upper")];
    const disk = [before[0], note("a.md", "external")];
    expect(retainPendingEdits(disk, before, [])).toEqual([disk[1]]);
    expect(reconcileDiskSnapshot(disk, before, [])).toEqual({
      files: [disk[1]], base: disk, conflicts: []
    });
  });

  it("does not collapse case-distinct bases when another note is saved", () => {
    const base = [note("A.md", "upper"), note("a.md", "lower"), note("B.md", "old")];
    expect(applyWrittenChanges(base, [{ kind: "modified", path: "B.md", after: "new" }]))
      .toEqual([base[0], base[1], note("B.md", "new")]);
  });
});
