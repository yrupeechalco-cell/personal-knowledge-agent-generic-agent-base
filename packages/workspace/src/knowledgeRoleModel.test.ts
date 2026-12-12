import { describe, expect, it } from "vitest";
import { buildVaultIndex, type NoteFile } from "@knowledge-agent/core";
import { buildKnowledgeRoleModel } from "./knowledgeRoleModel";

describe("buildKnowledgeRoleModel", () => {
  it("separates storage hierarchy from evidence-backed knowledge roles", () => {
    const files: NoteFile[] = [
      { path: "造车项目/整车目标.md", content: "# 整车目标\n\n决策依赖 [[润滑研究]] 和 [[道路实验]]。 #项目" },
      { path: "发动机/润滑研究.md", content: "# 润滑研究\n\n实验数据支持高温润滑方案。 #发动机" },
      { path: "验证/道路实验.md", content: "# 道路实验\n\n验证 [[润滑研究]] 的结论。 #发动机 #实验" },
      { path: "方法/实验规范.md", content: "# 实验规范\n\n道路实验方法。 #实验" }
    ];

    const model = buildKnowledgeRoleModel(buildVaultIndex(files));
    const project = model.domains.find((domain) => domain.id === "项目与产品");
    const research = model.domains.find((domain) => domain.id === "研究与阅读");

    expect(model.domains.length).toBeGreaterThanOrEqual(3);
    expect(project?.kind).toBe("project");
    expect(research?.contributions.some((contribution) => contribution.role === "evidence")).toBe(true);
    expect(model.domainRelations.some((relation) => relation.basis === "explicit-link")).toBe(true);
    expect(model.noteRelations.some((relation) => relation.basis === "shared-tag")).toBe(true);
  });

  it("uses tags as provisional domains when a tiny fixture vault has no useful folders", () => {
    const model = buildKnowledgeRoleModel(
      buildVaultIndex([
        { path: "Fixture/A.md", content: "# A\n#甲" },
        { path: "Fixture/B.md", content: "# B\n#乙" },
        { path: "Fixture/C.md", content: "# C\n#丙" }
      ])
    );

    expect(model.domains.map((domain) => domain.id).sort()).toEqual(["丙", "乙", "甲"]);
  });

  it("does not mistake AI notes containing app terms for a project domain", () => {
    const model = buildKnowledgeRoleModel(
      buildVaultIndex([{ path: "研究/多Agent工作流.md", content: "# 多 Agent 工作流\n\n让 Agent 操作 app 知识界面。" }])
    );

    expect(model.domains[0]).toMatchObject({ id: "AI 与智能体", kind: "topic" });
  });

  it("honors an explicit frontmatter domain before heuristic classification", () => {
    const model = buildKnowledgeRoleModel(
      buildVaultIndex([
        {
          path: "03-重要性度量/PageRank.md",
          content: "---\ndomain: 重要性度量\ntags: [中心性, 算法]\n---\n# PageRank\n\n项目中的递归影响力算法。"
        }
      ])
    );

    expect(model.domains[0]).toMatchObject({ id: "重要性度量" });
  });

  it("scores distinct resolved neighbours, not repeated links, fragments or missing destinations", () => {
    const build = (body: string) => buildKnowledgeRoleModel(buildVaultIndex([
      { path: "A.md", content: `---\ndomain: 甲\n---\n# A\n#Topic\n${body}` },
      { path: "B.md", content: "---\ndomain: 乙\n---\n# B\n#topic" },
      { path: "C.md", content: "# C\n[[#实验]] [same](#part) [[C]] [[Missing]]" }
    ]));
    const model = build("[[B]] ![[B]] [[B#数据]] [B](B.md) [[A]] [[#标题]] [[Missing]]");
    expect(model).toEqual(build("[[B]]"));
    expect(model.noteRelations).toEqual([{ source: "A.md", target: "B.md", basis: "explicit-link", confidence: 1 }]);
    expect(model.domainRelations).toMatchObject([{ basis: "explicit-link", evidenceCount: 1 }]);
    const articles = model.domains.flatMap((domain) => domain.contributions);
    expect(articles.find((item) => item.path === "B.md")?.explanation).toContain("1 篇");
    expect(articles.find((item) => item.path === "C.md")).toMatchObject({
      role: "reference", structural: 0, projectUse: 0, evidence: 0
    });
  });

  it("preserves incoming and outgoing signals but counts a mutual document pair once per undirected edge", () => {
    const model = buildKnowledgeRoleModel(buildVaultIndex([
      { path: "A.md", content: "---\ndomain: 甲\n---\n# A\n[[B]] [[B]]" },
      { path: "B.md", content: "---\ndomain: 乙\n---\n# B\n[[A]]" }
    ]));
    expect(model.domainRelations).toMatchObject([{ evidenceCount: 1 }]);
    expect(model.noteRelations).toHaveLength(1);
    for (const article of model.domains.flatMap((domain) => domain.contributions)) {
      expect(article.explanation).toMatch(/1 篇.*1 篇/);
      expect(article.structural).toBe(1);
    }
  });

  it("normalizes tag identities, merging shared tags and prioritizing a reverse explicit link", () => {
    const model = buildKnowledgeRoleModel(buildVaultIndex([
      { path: "A.md", content: "# A\n#Shared #Other" },
      { path: "B.md", content: "# B\n#shared #other" },
      { path: "C.md", content: "# C\n#shared\n[[A]]" }
    ]));
    expect(model.domains).toHaveLength(1);
    expect(model.domainRelations).toEqual([]);
    expect(model.noteRelations).toHaveLength(3);
    expect(model.noteRelations[0]).toMatchObject({ source: "C.md", target: "A.md", basis: "explicit-link" });
    expect(model.noteRelations).toContainEqual({ source: "A.md", target: "B.md", basis: "shared-tag", confidence: 0.66 });
  });

  it.each([
    ["Questions", "question"], ["Evidence", "evidence"], ["Decision", "decision"], ["Deliverables", "output"],
    ["问题", "question"], ["实验数据", "evidence"], ["方案选择", "decision"], ["交付成果", "output"],
    ["Happy reagent database", "reference"]
  ])("recognizes %s without treating substrings as role or project signals", (title, role) => {
    const model = buildKnowledgeRoleModel(buildVaultIndex([{ path: "A.md", content: `# ${title}` }]));
    expect(model.domains[0].contributions[0]).toMatchObject({ role, projectUse: 0 });
    if (role === "reference") expect(model.domains[0].id).toBe("未分类");
  });

  it("uses explicit role and title before incidental mentions or link labels", () => {
    const model = buildKnowledgeRoleModel(buildVaultIndex([
      { path: "A.md", content: "---\nrole: output\n---\n# 研究数据\n[[B]]" },
      { path: "B.md", content: "# Decision\n参考实验数据。" },
      { path: "C.md", content: "# 记录\n[[B|项目决策]] [[#实验结果]]" }
    ]));
    const articles = model.domains.flatMap((domain) => domain.contributions);
    expect(Object.fromEntries(articles.map(({ path, role }) => [path, role]))).toEqual({
      "A.md": "output", "B.md": "decision", "C.md": "reference"
    });
    expect(articles.find((article) => article.path === "C.md")?.projectUse).toBe(0);
  });

  it("accounts for project use and evidence links only when the other endpoint supports it", () => {
    const model = buildKnowledgeRoleModel(buildVaultIndex([
      { path: "A.md", content: "# Project\n[[B]] [[B#Part]] [[C]]" },
      { path: "B.md", content: "# Evidence" },
      { path: "C.md", content: "# Reference\n[[D]]" },
      { path: "D.md", content: "# Plain" }
    ]));
    const items = model.domains.flatMap((domain) => domain.contributions);
    const articles = Object.fromEntries(items.map((item) => [item.path, item]));
    expect(articles["A.md"]).toMatchObject({ projectUse: 0.35, evidence: 0.07 });
    expect(articles["B.md"]).toMatchObject({ projectUse: 0.25, evidence: 0.68 });
    expect(articles["C.md"]).toMatchObject({ projectUse: 0.25, evidence: 0 });
    expect(articles["D.md"]).toMatchObject({ projectUse: 0, evidence: 0 });
    for (const { score, structural, projectUse, evidence, uniqueness } of items) {
      expect(score).toBeCloseTo(0.38 * structural + 0.27 * projectUse + 0.2 * evidence + 0.15 * uniqueness, 2);
    }
  });
});
