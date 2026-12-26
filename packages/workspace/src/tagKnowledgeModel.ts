import { classifyKnowledgeTag, normalizeTagKey, noteLinkSpans, type KnowledgeTagKind, type VaultIndex } from "@knowledge-agent/core";
import {
  compareContributions, linkedDocumentPairs, noteSignalText, relativeGraphWeight,
  type KnowledgeContribution, type KnowledgeDomain, type KnowledgeDomainKind, type KnowledgeRoleModel
} from "./knowledgeRoleModel";

export type KnowledgeViewDomain = "classification" | "context" | "application" | "source";
export type TagKnowledgeRelationBasis = "co-occurrence" | "explicit-link";

export interface TagKnowledgeNode {
  id: string;
  label: string;
  kind: KnowledgeTagKind;
  weight: number;
  centrality: number;
  application: number;
  documentPaths: string[];
  dominantSource: string;
}

export interface TagKnowledgeRelation {
  source: string;
  target: string;
  strength: number;
  // One unit per co-tagged document, plus one per distinct linked pair.
  evidenceCount: number;
  explicitCount: number;
  basis: TagKnowledgeRelationBasis;
  documentPaths: string[];
}

export interface TagKnowledgeModel {
  nodes: TagKnowledgeNode[];
  relations: TagKnowledgeRelation[];
  sourceCount: number;
  untaggedPaths: string[];
}

interface MutableNode {
  id: string;
  label: string;
  kind: KnowledgeTagKind;
  application: number;
  documentPaths: Set<string>;
  sources: Map<string, number>;
}

interface MutableRelation {
  source: string;
  target: string;
  evidenceCount: number;
  explicitCount: number;
  documentPaths: Set<string>;
}

const APPLICATION_PATTERN = /应用|实践|项目|工程|案例|实现|部署|使用|解决|产品|实验|\b(?:applications?|projects?|practice|implementations?|deployment|experiments?)\b/i;
const MAX_TAG_NODES = 84;
const MAX_RELATIONS = 240;
const compareText = new Intl.Collator("zh-CN").compare;

export function buildTagKnowledgeModel(index: VaultIndex, view: "scene" | "list" = "scene"): TagKnowledgeModel {
  const nodes = new Map<string, MutableNode>();
  const relations = new Map<string, MutableRelation>();
  const tagsByPath = new Map<string, Set<string>>();
  const sources = new Set<string>();
  const untaggedPaths: string[] = [];

  // One vote per tagged article. Suggested terms and repeated inline tags are not graph evidence.
  for (const note of index.notes) {
    const ids = new Set<string>();
    const source = topLevelSource(note.path);
    const application = note.tags.length > 0 && APPLICATION_PATTERN.test(noteSignalText(note));
    for (const label of note.tags) {
      const id = normalizeTagKey(label);
      if (!id || ids.has(id)) continue;
      ids.add(id);
      let node = nodes.get(id);
      if (!node) {
        node = {
          id, label, kind: classifyKnowledgeTag(label), application: 0,
          documentPaths: new Set(), sources: new Map()
        };
        nodes.set(id, node);
      }
      node.documentPaths.add(note.path);
      if (application) node.application++;
      node.sources.set(source, (node.sources.get(source) ?? 0) + 1);
    }
    if (ids.size === 0) {
      untaggedPaths.push(note.path);
      continue;
    }
    sources.add(source);
    tagsByPath.set(note.path, ids);
  }

  const rankedMutableNodes = [...nodes.values()]
    .sort((a, b) => b.documentPaths.size - a.documentPaths.size || compareText(a.label, b.label))
    .slice(0, view === "scene" ? MAX_TAG_NODES : undefined);
  // Prune before expanding any tag pairs, never truncate the tags of a list article.
  if (rankedMutableNodes.length < nodes.size) {
    const visible = new Set(rankedMutableNodes.map((node) => node.id));
    for (const [path, ids] of tagsByPath) {
      for (const id of ids) if (!visible.has(id)) ids.delete(id);
      if (!ids.size) tagsByPath.delete(path);
    }
  }
  for (const [path, ids] of tagsByPath) {
    if (ids.size < 2) continue;
    const tags = [...ids];
    for (let i = 0; i < tags.length; i++) {
      for (let j = i + 1; j < tags.length; j++) {
        addRelation(relations, tags[i], tags[j], path);
      }
    }
  }

  for (const { source, target } of linkedDocumentPairs(index, tagsByPath)) {
    const from = tagsByPath.get(source)!;
    const to = tagsByPath.get(target)!;
    for (const a of from) {
      for (const b of to) {
        // Both documents can contain both tags. Count the unordered tag pair just once.
        if (a === b || (a > b && from.has(b) && to.has(a))) continue;
        addRelation(relations, a, b, source, target);
      }
    }
  }

  const visibleRelations = [...relations.values()]
    .sort((a, b) => Number(b.explicitCount > 0) - Number(a.explicitCount > 0)
      || relationRawWeight(b) - relationRawWeight(a)
      || compareText(a.source, b.source) || compareText(a.target, b.target))
    .slice(0, view === "scene" ? MAX_RELATIONS : undefined);
  const maxDocuments = rankedMutableNodes[0]?.documentPaths.size ?? 1;
  const maxApplication = rankedMutableNodes.reduce((max, node) => Math.max(max, node.application), 1);
  const maxRelationWeight = visibleRelations.reduce((max, relation) => Math.max(max, relationRawWeight(relation)), 1);
  const degree = new Map<string, number>();
  let maxDegree = 1;
  for (const relation of visibleRelations) {
    degree.set(relation.source, (degree.get(relation.source) ?? 0) + relationRawWeight(relation));
    degree.set(relation.target, (degree.get(relation.target) ?? 0) + relationRawWeight(relation));
    maxDegree = Math.max(maxDegree, degree.get(relation.source)!, degree.get(relation.target)!);
  }

  return {
    nodes: rankedMutableNodes.map((node) => ({
      id: node.id,
      label: node.label,
      kind: node.kind,
      weight: relativeGraphWeight(node.documentPaths.size, maxDocuments),
      centrality: relativeGraphWeight(degree.get(node.id) ?? 0, maxDegree),
      application: relativeGraphWeight(node.application, maxApplication),
      documentPaths: [...node.documentPaths].sort(compareText),
      dominantSource: dominantSource(node.sources)
    })),
    relations: visibleRelations.map((relation) => ({
      source: relation.source,
      target: relation.target,
      strength: relativeGraphWeight(relationRawWeight(relation), maxRelationWeight),
      evidenceCount: relation.evidenceCount,
      explicitCount: relation.explicitCount,
      basis: relation.explicitCount > 0 ? "explicit-link" : "co-occurrence",
      documentPaths: [...relation.documentPaths].sort(compareText)
    })),
    sourceCount: sources.size,
    untaggedPaths
  };
}

export type TagLabelRect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

export function placeTagLabels(
  candidates: Array<{ id: string; x: number; y: number; width: number; priority: number }>,
  width: number,
  height: number,
  overlays: readonly TagLabelRect[]
) {
  const occupied = [...overlays];
  const placed = new Map<string, { x: number; y: number }>();
  const limit = Math.max(12, Math.min(28, Math.round(width / 34)));
  candidates.sort((a, b) => b.priority - a.priority);
  for (const point of candidates) {
    if (placed.size >= limit) break;
    if (point.x < 0 || point.x > width || point.y < 0 || point.y > height) continue;
    const halfWidth = point.width / 2 + 4;
    if (halfWidth * 2 > width) continue;
    const x = Math.max(halfWidth, Math.min(width - halfWidth, point.x));
    for (const y of [point.y + 18, point.y - 18]) {
      const box = { left: x - halfWidth, right: x + halfWidth, top: y - 10, bottom: y + 10 };
      if (box.top < 0 || box.bottom > height) continue;
      if (occupied.some((other) => box.left < other.right && box.right > other.left
        && box.top < other.bottom && box.bottom > other.top)) continue;
      placed.set(point.id, { x, y });
      occupied.push(box);
      break;
    }
  }
  return placed;
}

export function domainNodeWeight(node: TagKnowledgeNode, domain: KnowledgeViewDomain): number {
  if (domain === "context") return round(node.weight * 0.42 + node.centrality * 0.58);
  if (domain === "application") return round(node.weight * 0.35 + node.application * 0.65);
  if (domain === "source") return round(Math.min(1, 0.25 + Math.sqrt(node.documentPaths.length) * 0.24));
  return node.weight;
}

export function tagConnections(model: TagKnowledgeModel, onlyId?: string) {
  const byId = new Map(model.nodes.map((node) => [node.id, node]));
  type LinkSummary = Pick<TagKnowledgeRelation, "basis" | "explicitCount" | "evidenceCount"> & { label: string };
  const related = new Map<string, LinkSummary[]>();
  function connect(id: string, other: string, { basis, explicitCount, evidenceCount }: TagKnowledgeRelation) {
    if (onlyId !== undefined && id !== onlyId) return;
    const neighbor = byId.get(other);
    const links = related.get(id) ?? [];
    if (!neighbor) return;
    links.push({ label: neighbor.label, basis, explicitCount, evidenceCount });
    related.set(id, links);
  }
  for (const relation of model.relations) {
    connect(relation.source, relation.target, relation);
    connect(relation.target, relation.source, relation);
  }
  return related;
}

export function tagRelationshipRows(model: TagKnowledgeModel, roles: KnowledgeRoleModel, domain: KnowledgeViewDomain) {
  const byPath = new Map<string, KnowledgeContribution>();
  for (const group of roles.domains) {
    for (const article of group.contributions) byPath.set(article.path, article);
  }
  const related = tagConnections(model);

  return [...model.nodes].sort((a, b) => {
    if (domain === "source") {
      const sourceOrder = compareText(a.dominantSource, b.dominantSource);
      if (sourceOrder) return sourceOrder;
    }
    if (domain === "classification" && a.kind !== b.kind) return a.kind.localeCompare(b.kind);
    return domainNodeWeight(b, domain) - domainNodeWeight(a, domain);
  }).map((node) => ({
    node,
    links: related.get(node.id) ?? [],
    articles: node.documentPaths.map((path) => byPath.get(path))
      .filter((item): item is KnowledgeContribution => Boolean(item))
      .sort(compareContributions)
  }));
}

// Look up exact references only on demand, never copy excerpts into every graph edge.
export function tagEvidence(index: VaultIndex, first: TagKnowledgeNode, second: TagKnowledgeNode) {
  const left = new Set(first.documentPaths);
  const right = new Set(second.documentPaths);
  const members = new Map([...left, ...right].map((path) => [path, true]));
  const rows: Array<{ path: string; target?: string; line?: number; excerpt?: string }> = [];
  function addLink(path: string, target: string) {
    const note = index.noteByPath.get(path.toLowerCase());
    if (!note || note.path !== path) return;
    const ref = noteLinkSpans(note).find((link) => link.resolvedPath === target);
    if (!ref) return;
    const start = note.content.lastIndexOf("\n", ref.start - 1) + 1;
    const end = note.content.indexOf("\n", ref.end);
    rows.push({
      path, target, line: note.content.slice(0, start).split("\n").length,
      excerpt: note.content.slice(Math.max(start, ref.start - 55), Math.min(end < 0 ? Infinity : end, ref.end + 55)).trim()
    });
  }
  for (const { source, target, reciprocal } of linkedDocumentPairs(index, members)) {
    if (!(left.has(source) && right.has(target)) && !(right.has(source) && left.has(target))) continue;
    addLink(source, target);
    if (reciprocal) addLink(target, source);
  }
  for (const path of left) if (right.has(path)) rows.push({ path });
  return rows;
}

export function globalNodeScale(node: TagKnowledgeNode): number {
  return round(0.88 + Math.sqrt(Math.max(0, Math.min(1, node.weight))) * 0.28);
}

export function relationLineOpacity(strength: number): number {
  return round(0.05 + Math.max(0, Math.min(1, strength)) * 0.2);
}

export function buildTagRootDomain(node: TagKnowledgeNode, roleModel: KnowledgeRoleModel): KnowledgeDomain {
  const paths = new Set(node.documentPaths);
  const contributions = new Map<string, KnowledgeContribution>();
  for (const domain of roleModel.domains) {
    for (const contribution of domain.contributions) {
      if (!paths.has(contribution.path)) continue;
      const current = contributions.get(contribution.path);
      if (!current || contribution.score > current.score) contributions.set(contribution.path, contribution);
    }
  }
  return {
    id: `tag:${node.id}`,
    label: node.label,
    kind: tagKindToDomainKind(node.kind),
    notePaths: [...node.documentPaths],
    importance: node.weight,
    confidence: round(Math.min(1, 0.45 + node.centrality * 0.42 + Math.min(0.13, node.documentPaths.length * 0.02))),
    contributions: [...contributions.values()].sort(compareContributions)
  };
}

function tagKindToDomainKind(kind: KnowledgeTagKind): KnowledgeDomainKind {
  if (kind === "method") return "method";
  if (kind === "evidence") return "archive";
  if (kind === "entity") return "project";
  return "topic";
}

function addRelation(
  relations: Map<string, MutableRelation>, a: string, b: string, path: string, linkedPath?: string
) {
  const key = a < b ? `${a}\0${b}` : `${b}\0${a}`;
  let current = relations.get(key);
  if (!current) {
    const [source, target] = [a, b].sort(compareText);
    current = { source, target, evidenceCount: 0, explicitCount: 0, documentPaths: new Set() };
    relations.set(key, current);
  }
  current.evidenceCount++;
  current.documentPaths.add(path);
  if (linkedPath !== undefined) {
    current.explicitCount++;
    current.documentPaths.add(linkedPath);
  }
}

function relationRawWeight(relation: MutableRelation): number {
  return relation.evidenceCount + relation.explicitCount * 1.6;
}

function dominantSource(sources: Map<string, number>): string {
  return [...sources.entries()].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]))[0]?.[0] ?? "根目录";
}

function topLevelSource(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 1 ? parts[0].replace(/^\d+[\s._-]*/, "") || parts[0] : "根目录";
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
