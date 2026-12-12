import { buildVaultIndex, type NoteFile } from "@knowledge-agent/core";
import { describe, expect, it, vi } from "vitest";
import { buildKnowledgeRoleModel } from "./knowledgeRoleModel";
import { buildTagKnowledgeModel, buildTagRootDomain, domainNodeWeight, globalNodeScale, placeTagLabels, relationLineOpacity } from "./tagKnowledgeModel";

describe("tag knowledge model", () => {
  const files: NoteFile[] = [
    { path: "数学/导数.md", content: "---\ntags: [导数, 函数最值, 求导方法]\n---\n# 导数\n\n参见 [[闭区间题目]]。" },
    { path: "数学/闭区间题目.md", content: "---\ntags: [函数最值, 区间端点, 错题证据]\n---\n# 闭区间题目" },
    { path: "项目/优化案例.md", content: "---\ntags: [导数, 模型优化]\n---\n# 优化案例\n\n项目应用。" }
  ];

  it("uses editable tags as graph nodes and document co-occurrence as evidence", () => {
    const model = buildTagKnowledgeModel(buildVaultIndex(files));
    expect(model.nodes.map((node) => node.label)).toContain("导数");
    expect(model.nodes.map((node) => node.label)).not.toContain("数学");
    expect(model.relations.some((relation) => new Set([relation.source, relation.target]).has("函数最值") && new Set([relation.source, relation.target]).has("导数"))).toBe(true);
  });

  it("preserves source and application perspectives without changing tag identity", () => {
    const model = buildTagKnowledgeModel(buildVaultIndex(files));
    const derivative = model.nodes.find((node) => node.label === "导数");
    expect(derivative?.documentPaths).toHaveLength(2);
    expect(derivative?.dominantSource).toBe("数学");
    expect(domainNodeWeight(derivative!, "application")).toBeGreaterThan(0);
    expect(model.sourceCount).toBe(2);
  });

  it("keeps base node size and relation brightness independent from the active domain", () => {
    const model = buildTagKnowledgeModel(buildVaultIndex(files));
    const derivative = model.nodes.find((node) => node.label === "导数")!;
    const scale = globalNodeScale(derivative);

    for (const domain of ["classification", "context", "application", "source"] as const) {
      expect(globalNodeScale(derivative)).toBe(scale);
      expect(domainNodeWeight(derivative, domain)).toBeGreaterThanOrEqual(0);
    }
    expect(globalNodeScale({ ...derivative, weight: 1 }) - globalNodeScale({ ...derivative, weight: 0 })).toBeLessThanOrEqual(0.28);
    expect(relationLineOpacity(0)).toBe(0.05);
    expect(relationLineOpacity(1)).toBe(0.25);
  });

  it("builds a drill-down root from the documents behind a tag", () => {
    const index = buildVaultIndex(files);
    const tagModel = buildTagKnowledgeModel(index);
    const roleModel = buildKnowledgeRoleModel(index);
    const derivative = tagModel.nodes.find((node) => node.label === "导数")!;
    const root = buildTagRootDomain(derivative, roleModel);

    expect(root.label).toBe("导数");
    expect(root.notePaths).toEqual(expect.arrayContaining(["数学/导数.md", "项目/优化案例.md"]));
    expect(root.contributions.map((item) => item.path)).toEqual(expect.arrayContaining(root.notePaths));
  });

  it("preserves explicit tags without a word segmenter and counts only participating sources", () => {
    const index = buildVaultIndex([...files, { path: "Unrelated/Empty.md", content: "# Empty" }]);
    const segmenter = vi.spyOn(Intl, "Segmenter", "get");
    try {
      segmenter.mockReturnValue(undefined as unknown as typeof Intl.Segmenter);
      const model = buildTagKnowledgeModel(index);
      expect(model.nodes.find((node) => node.label === "导数")?.documentPaths).toHaveLength(2);
      expect(model.sourceCount).toBe(2);
    } finally {
      segmenter.mockRestore();
    }
  });

  it("keeps the scene bounded without dropping searchable tags from the list", () => {
    const index = buildVaultIndex(Array.from({ length: 90 }, (_, i) => ({
      path: `S/Doc${i}.md`, content: `---\ntags: [Tag${i}]\n---\n# Doc${i}`
    })));
    expect(buildTagKnowledgeModel(index).nodes).toHaveLength(84);
    expect(buildTagKnowledgeModel(index, "list").nodes).toHaveLength(90);
  });

  it("places dense labels by priority, avoiding overlays, each other and clipped edges", () => {
    const candidates = [
      { id: "low", x: 100, y: 80, width: 148, priority: 0.2 },
      { id: "focused", x: 100, y: 80, width: 148, priority: Infinity },
      { id: "offscreen", x: -10, y: 100, width: 70, priority: 1 },
      { id: "edge", x: 5, y: 130, width: 100, priority: 0.8 }
    ];
    const positions = placeTagLabels(candidates, 240, 180, [{ left: 0, top: 0, right: 240, bottom: 70 }]);
    expect([...positions.keys()]).toEqual(["focused", "edge"]);
    expect(positions.get("edge")!.x).toBeGreaterThanOrEqual(50);
    expect(positions.get("edge")!.y - positions.get("focused")!.y).toBeGreaterThanOrEqual(16);
  });
});
