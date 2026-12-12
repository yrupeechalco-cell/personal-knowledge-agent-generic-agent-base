import { buildVaultIndex, type VaultIndex } from "@knowledge-agent/core";
import { describe, expect, it } from "vitest";
import { noteLinkCompletion } from "./noteLinkCompletion";

const source = "Lab/Index.md";
const files = [
  { path: source, content: "# 索引\n## 当前标题\n## 当前标题" },
  { path: "Lab/Topic.md", content: "# 同名\n## 方法" },
  { path: "Topic.md", content: "# 同名\n## 方法" },
  { path: "Else/Topic.md", content: "# 同名\n## 方法" },
  { path: "Else/Report.md", content: "# 研究报告\n## Part 1" }
];
const index = buildVaultIndex(files);

function complete(before: string, after = "", vault = index) {
  return noteLinkCompletion(before + after, before.length, source, vault);
}

function insert(before: string, after: string) {
  const { start, end, choices } = complete(before, after)!;
  return before.slice(0, start) + choices[0].text + (before + after).slice(end);
}

function resolve(vault: VaultIndex, text: string) {
  const others = vault.notes.filter(note => note.path !== source);
  return buildVaultIndex([...others, { path: source, content: text }]).outlinks.get(source);
}

describe("noteLinkCompletion", () => {
  it("replaces the slash placeholder in UTF-16 coordinates and keeps the embed marker and following text", () => {
    const prefix = "前文\n\u{1f4dd} !";
    expect(complete(prefix + "[[", "]]后文 [[Topic]]")).toMatchObject({
      start: prefix.length, end: prefix.length + 4
    });
    expect(insert(prefix + "[[研", "]]后文 [[Topic]]")).toBe(prefix + "[[Report|研究报告]]后文 [[Topic]]");
    expect(insert("[[研", "]")).toBe("[[Report|研究报告]]");
    expect(insert("[[研", " 后文 [[Topic]]")).toBe("[[Report|研究报告]] 后文 [[Topic]]");
    expect(insert("[[研", "![[Topic#方法|保留]]")).toBe("[[Report|研究报告]]![[Topic#方法|保留]]");
    expect(insert("[[研", "\n[[Topic]]")).toBe("[[Report|研究报告]]\n[[Topic]]");
    expect(insert("[[Topic]] 紧接着 [[研", "究]]！")).toBe("[[Topic]] 紧接着 [[Report|研究报告]]！");
  });

  it("does not scan the vault outside a live, editable link", () => {
    const unreadable = new Proxy(index, { get() { throw new Error("Unexpected vault access"); } });
    for (const [before, after] of [
      ["ordinary text"], ["["], ["[[Topic]]"], ["[[old\ntext"], ["[[[Topic"], ["[[Topic|alias"],
      ["[[Topic", "|alt]]"], ["[[Topic", "#方法]]"], ["[[Topic#方", "|alt]]"],
      ["[[To", "pic|unfinished"], ["[[To", "pic#方法"],
      ["\\[["], ["\\![["], ["---\nkey: [[", "]]\n---\n"], ["    [["], ["~~~md [["],
      ["~~~~md\n~~~\n[["], ["> ```md\n> [["], ["- ~~~\n  [["], ["`[["],
      ["``a ` [[", "]]``"], ["`a\n[[", "]]`"], ["<!-- [[", "]] -->"]
    ]) {
      expect(complete(before, after, unreadable), before).toBeUndefined();
    }
    expect(noteLinkCompletion("[[", -1, source, unreadable)).toBeUndefined();
    expect(noteLinkCompletion("[[", 3, source, unreadable)).toBeUndefined();
    expect(complete("---\nx: y\n---\n~~~\n~~~\n> `done` \\\\[[")).toBeDefined();
    expect(complete("[[no such note")).toBeUndefined();
  });

  it("round trips every namesake, including the root file shadowed by a sibling", () => {
    const choices = complete("[[tOpIc")!.choices;
    expect(choices[0].detail).toBe("Lab/Topic.md");
    expect(choices.map(choice => choice.detail).sort()).toEqual(["Else/Topic.md", "Lab/Topic.md", "Topic.md"]);
    expect(choices.find(choice => choice.detail === "Topic.md")?.text).toBe("[[/Topic|同名]]");
    for (const { label, detail, text } of choices) {
      expect(label).toBe("同名");
      expect(resolve(index, text)).toMatchObject([{ resolved: true, target: detail, alias: label }]);
    }
    expect(complete("[[同名")!.choices).toEqual(choices);
    expect(complete("[[Topic.md")!.choices[0].detail).toBe("Lab/Topic.md");
    expect(complete("[[else/top")!.choices[0].detail).toBe("Else/Topic.md");
    expect(complete("[[/Topic")!.choices[0].detail).toBe("Topic.md");
  });

  it("completes fresh local headings and narrows remote headings by title, filename and path", () => {
    expect(complete("[[#当")?.choices.map(c => c.text)).toEqual(["[[#当前标题]]"]);
    expect(insert("## 新标题\n[[#新", "]]")).toBe("## 新标题\n[[#新标题]]");
    expect(resolve(index, complete("[[#当前")!.choices[0].text)).toMatchObject([
      { resolved: true, target: source, heading: "当前标题" }
    ]);
    for (const name of ["研究报告", "report", "Else/Report.md"]) {
      const choice = complete("[[" + name + "#par")!.choices[0];
      expect(choice.label).toBe("Part 1");
      expect(resolve(index, choice.text)).toMatchObject([
        { resolved: true, target: "Else/Report.md", heading: "Part 1" }
      ]);
    }
    const topics = complete("[[Topic#方")!.choices;
    expect(topics[0].detail).toBe("Lab/Topic.md");
    for (const { detail, text } of topics) {
      expect(resolve(index, "!" + text)).toMatchObject([{ target: detail, type: "embed", heading: "方法" }]);
    }
  });

  it("ranks relevant and frequently linked notes before loose matches and caps the list", () => {
    const vault = buildVaultIndex([
      ...Array.from({ length: 15 }, (_, i) => ({ path: "Z/Plan " + i + ".md", content: "[[Popular]]" })),
      ...Array.from({ length: 12 }, (_, i) => ({ path: "Plan/Other " + i + ".md", content: "" })),
      { path: "Z/Popular.md", content: "" }, { path: "Z/Plan.md", content: "" },
      { path: "A/Replan.md", content: "" }
    ]);
    expect(complete("[[", "", vault)!.choices[0].label).toBe("Popular");
    const matches = complete("[[PLAN", "", vault)!.choices;
    expect(matches).toHaveLength(8);
    expect(matches[0].label).toBe("Plan");
    expect(matches.every(c => c.label.startsWith("Plan"))).toBe(true);
    expect(complete("[[Plan/Oth", "", vault)?.choices).toHaveLength(8);
  });

  it("preserves literal Unicode, punctuation and unusual extensions without resolving via a shadowed title", () => {
    const vault = buildVaultIndex([
      { path: "A/Café 50% (一).md", content: "# C# 入门" },
      { path: "Lab/C++.md", content: "# Bad|alias]]" },
      { path: "A/Notes.md.md", content: "# C++" },
      { path: "A/Notes.md", content: "" },
      { path: "A/image.png.md", content: "" }
    ]);
    expect(complete("[[CAFE\u0301", "", vault)!.choices[0].label).toBe("C# 入门");
    for (const choice of complete("![[", "]]", vault)!.choices) {
      expect(resolve(vault, "!" + choice.text)).toMatchObject([
        { target: choice.detail, type: "embed", resolved: true }
      ]);
    }
    expect(complete("[[", "", vault)!.choices).toHaveLength(5);
  });

  it("rejects excluded paths and unrepresentable targets even in a permissive snapshot", () => {
    const vault = buildVaultIndex([
      ".hidden/A", "private/B", "../Outside", "C:/Root", "A#B", "A|B", "A]]B", "A\nB", "A\u202eB", "NUL",
      "Safe"
    ].map(name => ({ path: name + ".md", content: "## Keep\n## Bad|alias\n## Bad]]" })), { includeExcludedPaths: true });
    expect(complete("[[", "", vault)?.choices.map(c => c.text)).toEqual(["[[Safe]]"]);
    expect(complete("[[Safe#", "", vault)?.choices.map(c => c.text)).toEqual(["[[Safe#Keep]]"]);
    expect(complete("[[../", "", vault)).toBeUndefined();
  });
});
