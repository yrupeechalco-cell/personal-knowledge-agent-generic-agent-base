import { buildVaultIndex, type NoteFile } from "@knowledge-agent/core";
import { describe, expect, it, vi } from "vitest";
import { buildKnowledgeRoleModel } from "./knowledgeRoleModel";
import {
  buildTagKnowledgeModel, buildTagRootDomain, domainNodeWeight, globalNodeScale, placeTagLabels, relationLineOpacity,
  tagRelationshipRows
} from "./tagKnowledgeModel";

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

  it("counts each co-tagged document and linked document pair once, even with both tag orders", () => {
    const model = buildTagKnowledgeModel(buildVaultIndex([
      { path: "A.md", content: "# A\n#Red #Blue #red\n[[B]] [[B#Part]] [again](B.md) [[#Part]]" },
      { path: "B.md", content: "# B\n#blue #red\n[[A]] [[B]]" }
    ]), "list");
    expect(model.nodes).toHaveLength(2);
    expect(model.relations).toEqual([{
      source: "blue", target: "red", basis: "explicit-link", evidenceCount: 3, explicitCount: 1,
      strength: 1, documentPaths: ["A.md", "B.md"]
    }]);
  });

  it("keeps untagged paths accessible without inventing tags or turning self anchors into explicit edges", () => {
    const index = buildVaultIndex([
      { path: "S/A.md", content: "# A\n#Red #Blue\n[[#Part]] [part](#Part) [[A]] [[Missing]] [[B]]" },
      { path: "Other/B.md", content: "# B\n[[A]]" }
    ]);
    const model = buildTagKnowledgeModel(index, "list");
    expect(model.relations).toMatchObject([{ basis: "co-occurrence", evidenceCount: 1, documentPaths: ["S/A.md"] }]);
    expect(model).toMatchObject({ sourceCount: 1, untaggedPaths: ["Other/B.md"] });
    expect(model.nodes).toHaveLength(2);
    const empty = buildTagKnowledgeModel(buildVaultIndex([{ path: "Plain.md", content: "# Nothing" }]), "list");
    expect(empty).toMatchObject({ sourceCount: 0, nodes: [], relations: [], untaggedPaths: ["Plain.md"] });
  });

  it("retains late tags and every list relation beyond the scene edge budget", () => {
    const tags = Array.from({ length: 24 }, (_, i) => `T${i}`);
    const index = buildVaultIndex([
      { path: "A.md", content: `---\ntags: [${tags.join(", ")}]\n---\n# A\n[[B]]` },
      { path: "B.md", content: "# B\n#Left #Right" }
    ]);
    const scene = buildTagKnowledgeModel(index);
    const model = buildTagKnowledgeModel(index, "list");
    expect(scene.relations).toHaveLength(240);
    expect(model.relations).toHaveLength(24 * 23 / 2 + 1 + 24 * 2);
    expect(model.relations.filter((relation) => relation.basis === "explicit-link")).toHaveLength(48);
    expect(scene.relations.filter((relation) => relation.basis === "explicit-link")).toHaveLength(48);
    expect(model.relations).toContainEqual(expect.objectContaining({
      source: "right", target: "t9", basis: "explicit-link", documentPaths: ["A.md", "B.md"]
    }));
  });

  it("orders explicit neighbours ahead of popular co-occurrences and keeps drill-down rankings identical", () => {
    const index = buildVaultIndex([
      ...Array.from({ length: 6 }, (_, i) => ({
        path: `S/${i}.md`, content: `---\ndomain: ${i % 2 ? "A" : "Z"}\n---\n# Same\n#Hot #Red #Blue #Green`
      })),
      { path: "S/Hub.md", content: "# Hub\n#Hot\n[[Peer]]" },
      { path: "S/Peer.md", content: "# Peer\n#Unique" }
    ]);
    const roles = buildKnowledgeRoleModel(index);
    const model = buildTagKnowledgeModel(index, "list");
    const row = tagRelationshipRows(model, roles, "context").find(({ node }) => node.id === "hot")!;
    expect(row.links[0]).toEqual({ label: "Unique", basis: "explicit-link", explicitCount: 1, evidenceCount: 1 });
    expect(model.relations.every(({ strength }) => strength > 0 && strength <= 1)).toBe(true);
    expect(row.articles.map((item) => item.path)).toEqual(["S/Hub.md", ...Array.from({ length: 6 }, (_, i) => `S/${i}.md`)]);
    expect(buildTagRootDomain(row.node, roles).contributions).toEqual(row.articles);
  });

  it("bounds hot-tag expansion for 1000 articles and a high-outdegree hub", () => {
    const count = 1000;
    const links = Array.from({ length: count - 1 }, (_, i) => `[[Doc${i + 1}]] [[Doc${i + 1}#Section]]`).join(" ");
    const index = buildVaultIndex(Array.from({ length: count }, (_, i) => ({
      path: `S/Doc${i}.md`,
      content: `---\ntags: [Hot, Shared, Topic${i}]\n---\n# Doc${i}\n${i === 0 ? links : ""}`
    })));

    // Only time the models; guard output size and evidence, not wall-clock speed.
    const start = performance.now();
    const roles = buildKnowledgeRoleModel(index);
    const roleEnd = performance.now();
    const scene = buildTagKnowledgeModel(index);
    const sceneEnd = performance.now();
    const list = buildTagKnowledgeModel(index, "list");
    const rows = tagRelationshipRows(list, roles, "context");
    const end = performance.now();
    const hot = list.relations.find(({ source, target }) => source === "hot" && target === "shared");
    console.info("1000 articles", {
      roleMs: Math.round(roleEnd - start), sceneMs: Math.round(sceneEnd - roleEnd), listMs: Math.round(end - sceneEnd),
      noteEdges: roles.noteRelations.length, tagEdges: list.relations.length, hotEvidence: hot?.evidenceCount
    });

    expect(roles.noteRelations.length).toBeLessThan(count * 10);
    expect(roles.noteRelations.filter((edge) => edge.basis === "explicit-link")).toHaveLength(count - 1);
    expect(scene.nodes).toHaveLength(84);
    expect(scene.relations).toHaveLength(240);
    expect(list.nodes).toHaveLength(count + 2);
    expect(list.relations).toHaveLength(1 + 2 * count + count - 1);
    expect(hot).toMatchObject({ basis: "explicit-link", evidenceCount: count + count - 1, explicitCount: count - 1 });
    expect(hot?.documentPaths).toHaveLength(count);
    expect(list.relations.every((edge) => edge.strength > 0 && edge.strength <= 1)).toBe(true);
    expect(list.nodes.every((node) => node.centrality > 0 && node.centrality <= 1)).toBe(true);
    const shared = rows.find(({ node }) => node.id === "shared")!;
    expect(shared.articles).toHaveLength(count);
    expect(shared.articles[0].path).toBe("S/Doc0.md");
    expect(shared.articles.every((article) => article.structural > 0)).toBe(true);
    expect(rows.find(({ node }) => node.id === "topic999")?.articles[0].path).toBe("S/Doc999.md");
  }, 15000);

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
