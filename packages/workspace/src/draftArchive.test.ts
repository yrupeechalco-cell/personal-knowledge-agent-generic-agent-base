import { unzipSync, strFromU8 } from "three/examples/jsm/libs/fflate.module.js";
import { expect, it } from "vitest";
import { archiveDrafts, draftSelection } from "./draftArchive";

it("exports only the draft versions of allowed Markdown, keeping paths and original bytes", async () => {
  const files = draftSelection([
    { path: "课程/索引.md", kind: "modified", after: "\uFEFF# 索引\r\n", before: "old" },
    { path: "论文/索引.md", kind: "created", after: "" },
    { path: "removed.md", kind: "deleted", before: "deleted file" },
    { path: "secret.md", kind: "created", after: "blocked" },
    { path: "skip.md", kind: "modified", after: "excluded" }
  ], (path) => path === "skip.md");
  expect(files).toHaveLength(2);
  const output = unzipSync(await archiveDrafts(files));
  expect(Object.keys(output)).toEqual(["课程/索引.md", "论文/索引.md"]);
  expect([...output["课程/索引.md"]]).toEqual([...new TextEncoder().encode("\uFEFF# 索引\r\n")]);
  expect(strFromU8(output["论文/索引.md"])).toBe("");
});

it("rejects unsafe extraction names and ambiguous Windows paths instead of overwriting", async () => {
  for (const path of ["/a.md", "folder/../b.md", "x//note.md", "x\\b.md", "x:y.md", "COM1.md", "a./b.md", "test.pdf"]) {
    expect(draftSelection([{ path, kind: "created", after: "" }])).toEqual([]);
  }
  await expect(archiveDrafts([{ path: "B.md", after: "" }, { path: "b.MD", after: "2" }])).rejects.toThrow();
  await expect(archiveDrafts([{ path: "B.md", after: "" }, { path: "b.md/test.md", after: "2" }])).rejects.toThrow();
});
