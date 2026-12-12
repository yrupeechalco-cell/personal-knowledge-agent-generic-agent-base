import { buildVaultIndex, type NoteFile } from "@knowledge-agent/core";
import { describe, expect, it } from "vitest";
import { NoteAgentKernel } from "./kernel";

const agent = new NoteAgentKernel();
const home = "Lab/Home.md";
const peer = { path: "Lab/Peer.md", content: "# Peer" };

function run(command: string, content: string, others: NoteFile[] = [peer], currentPath = home) {
  const files = [{ path: home, content }, ...others];
  return agent.run(command, { currentPath, files, index: buildVaultIndex(files) });
}

describe("offline note organization", () => {
  it("inserts after BOM and YAML, ignoring headings and links in comments and literal blocks", async () => {
    const yaml = "\uFEFF--- \t\r\n# comment\r\n## 相关链接\r\nmeta:\r\n  key: [[Hidden]]\r\n---\t\r\n";
    const body = [
      "    indented  ", "<!--", "# Example", "## 相关链接", "-->",
      "%%", "# Comment", "## 相关链接", "%%",
      "````md", "```", "# Code", "## 相关链接", "[[Hidden]]", "````",
      "~~~", "# More code", "## 相关链接", "~~~",
      "  正文 [[Peer]]  ", "", ""
    ].join("\r\n");
    const before = yaml + body;
    const { diffs } = await run("/organize", before, [peer, { path: "Hidden.md", content: "" }]);
    expect(diffs).toHaveLength(1);
    const after = yaml + "# Home\r\n\r\n" + body + "## 相关链接\r\n- [[Lab/Peer]]\r\n";
    expect(diffs[0]).toMatchObject({ path: home, before, after });
    expect((await run("/organize", after)).diffs).toEqual([]);
  });

  it.each([
    ["\uFEFF    first  \n\nlast  ", "\uFEFF# Home\n\n    first  \n\nlast  "],
    ["---\r\na: 1\r\n---", "---\r\na: 1\r\n---\r\n# Home"],
    ["## Home\n\n  body\n\n", "# Home\n\n## Home\n\n  body\n\n"]
  ])("keeps whitespace and the final newline of %j", async (before, after) => {
    expect((await run("/organize", before)).diffs[0]).toMatchObject({ before, after });
  });

  it("recognizes only real, complete related section headings", async () => {
    const before = "# Title\r\n正文 ## 相关链接\r\n## 相关链接说明\r\n[[Peer]]  ";
    const result = await run("/organize", before);
    expect(result.diffs[0].after).toBe(before + "\r\n\r\n## 相关链接\r\n- [[Lab/Peer]]");
    const organized = "# Home\n[[Peer]]\n## 相关链接 ###\n手工内容  ";
    const again = await run("/organize", organized);
    expect(again.diffs).toEqual([]);
    expect(again.message.content).not.toContain("不存在");
  });
});

describe.each(["/organize", "/moc"])("%s proposal integrity", (command) => {
  it("keeps only distinct resolved destinations, including a shadowed root note", async () => {
    const before = "# Home\n[[#Here]] [[Home]] [[Shared]] [[Missing]] [[/Topic]] [[Topic]] [again](Topic.md)";
    const others = [
      { path: "A/Shared.md", content: "" }, { path: "B/Shared.md", content: "" },
      { path: "Topic.md", content: "" }, { path: "Lab/Topic.md", content: "[[Home]]" },
      { path: "Inbox/Source.md", content: "[[Lab/Home]]" }
    ];
    const result = await run(command, before, others, "lab\\HOME.MD");
    expect(result.diffs).toHaveLength(1);
    const [diff] = result.diffs;
    expect(diff).toMatchObject({ path: home, before });
    expect(diff.after.startsWith(before)).toBe(true);
    const generated = diff.after.slice(before.length);
    const index = buildVaultIndex([{ path: home, content: generated }, ...others]);
    expect(index.unresolvedLinks).toEqual([]);
    const expected = ["Topic.md", "Lab/Topic.md"];
    if (command === "/moc") expected.push("Inbox/Source.md");
    expect(index.outlinks.get(home)?.map((edge) => edge.target)).toEqual(expected);
  });

  it("does not propose an empty section for missing, ambiguous or self-only links", async () => {
    const result = await run(command, "# Home\n[[#Here]] [[Home]] [[Shared]] [[Missing]]", [
      { path: "A/Shared.md", content: "" }, { path: "B/Shared.md", content: "" }
    ]);
    expect(result.diffs).toEqual([]);
    expect(result.safetyManifest).toBeUndefined();
  });

  it("keeps a double extension and skips colliding paths or names that change wiki targets", async () => {
    const before = "# Home\n[[Clash]] [read](A%23B.md) [[Report.md.md]]";
    const others = [
      { path: "Lab/Clash.md", content: "" }, { path: "lab/CLASH.md", content: "" },
      { path: "Lab/A#B.md", content: "" }, { path: "Lab/Report.md.md", content: "" },
      { path: "Lab/Report.md", content: "" }
    ];
    const [diff] = (await run(command, before, others)).diffs;
    const index = buildVaultIndex([{ path: home, content: diff.after.slice(before.length) }, ...others]);
    expect(index.outlinks.get(home)).toMatchObject([{ target: "Lab/Report.md.md", resolved: true }]);
  });

  it.each(["---\nkey: [[Peer]]", "# Home\n[[Peer]]\n~~~md\nexample", "# Home\n[[Peer]]\n<!-- open"])(
    "does not insert inside an unclosed block: %j", async (before) => {
      expect((await run(command, before)).diffs).toEqual([]);
    }
  );

  it("rejects missing, stale and case-colliding sources instead of replacing a file", async () => {
    const files = [{ path: home, content: "[[Peer]]" }, peer];
    const index = buildVaultIndex(files);
    const newer = [{ path: home, content: "new draft" }, peer];
    expect((await agent.run(command, { currentPath: home, files: newer, index })).diffs).toEqual([]);
    expect((await run(command, "[[Peer]]", [peer], "Other.md")).diffs).toEqual([]);
    expect((await run(command, "[[Peer]]", [peer, { path: "lab/HOME.md", content: "[[Peer]]" }])).diffs).toEqual([]);
  });
});

describe("offline MOC", () => {
  it("uses only backlinks when the source is empty, without overwriting a separate MOC file", async () => {
    const others = [
      { path: "Inbox/From.md", content: "[[Lab/Home]] [[Lab/Home#Heading]]" },
      { path: "Lab/Home MOC.md", content: "handwritten outline" }
    ];
    const result = await run("/moc", "", others);
    expect(result.diffs).toMatchObject([{
      path: home, before: "", after: "# Home MOC\n\n- [[Inbox/From|From]]"
    }]);
    expect(others[1].content).toBe("handwritten outline");
  });

  it("does not copy self-links or unresolved references from the original title", async () => {
    const before = "# [[#Heading]] and [[Missing]]\n[[Peer]]";
    const [diff] = (await run("/moc", before)).diffs;
    const index = buildVaultIndex([{ path: home, content: diff.after.slice(before.length) }, peer]);
    expect(index.outlinks.get(home)).toMatchObject([{ target: peer.path, resolved: true }]);
  });

  it("preserves CRLF and hard breaks, and leaves a previously generated outline alone", async () => {
    const before = "intro\r\n[[Peer]]  \r\n";
    const result = await run("/moc", before);
    expect(result.toolCalls).toEqual(["create_moc"]);
    const after = result.diffs[0].after;
    expect(after).toBe(before + "\r\n# Home MOC\r\n\r\n- [[Lab/Peer|Peer]]\r\n");
    expect((await run("/moc", after + "hand edits\r\n")).diffs).toEqual([]);
  });
});
