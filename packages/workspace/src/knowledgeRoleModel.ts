import { normalizeTagKey, noteLinkSpans, type ParsedNote, type VaultIndex } from "@knowledge-agent/core";

export type KnowledgeDomainKind = "project" | "topic" | "method" | "archive";
export type KnowledgeNoteRole = "question" | "evidence" | "decision" | "output" | "reference";
export type KnowledgeRelationBasis = "explicit-link" | "shared-tag";

export interface KnowledgeContribution {
  path: string;
  title: string;
  role: KnowledgeNoteRole;
  score: number;
  structural: number;
  projectUse: number;
  evidence: number;
  uniqueness: number;
  explanation: string;
}

export interface KnowledgeDomain {
  id: string;
  label: string;
  kind: KnowledgeDomainKind;
  notePaths: string[];
  importance: number;
  confidence: number;
  contributions: KnowledgeContribution[];
}

export interface KnowledgeDomainRelation {
  source: string;
  target: string;
  strength: number;
  basis: KnowledgeRelationBasis;
  evidenceCount: number;
}

export interface KnowledgeNoteRelation {
  source: string;
  target: string;
  basis: KnowledgeRelationBasis;
  confidence: number;
}

export interface KnowledgeRoleModel {
  domains: KnowledgeDomain[];
  domainRelations: KnowledgeDomainRelation[];
  noteRelations: KnowledgeNoteRelation[];
}

const PROJECT_PATTERN = /项目|工程|产品|发布|版本|计划|路线|\b(?:projects?|products?|apps?|github|roadmap|releases?)\b/i;
const METHOD_PATTERN = /方法|流程|工具|算法|模型|框架|教程|规范|\b(?:methods?|workflows?|algorithms?|tutorials?)\b/i;
const ARCHIVE_PATTERN = /归档|附件|素材|摘录|草稿|临时|待整理|收件箱|\b(?:clippings?|archives?|inbox|drafts?)\b/i;
const QUESTION_PATTERN = /问题|疑问|挑战|瓶颈|为什么|假设|\b(?:questions?|problems?|challenges?|hypothes[ie]s|why)\b/i;
const EVIDENCE_PATTERN = /证据|实验|数据|研究|论文|文献|资料|验证|\b(?:evidence|experiments?|data|research|papers?|stud(?:y|ies)|validation)\b/i;
const DECISION_PATTERN = /决策|方案|选择|计划|路线|取舍|设计|\b(?:decisions?|plans?|designs?|proposals?|trade[ -]?offs?)\b/i;
const OUTPUT_PATTERN = /成果|结论|发布|版本|总结|完成|交付|\b(?:outputs?|deliverables?|results?|releases?|conclusions?|summar(?:y|ies))\b/i;
const AI_PATTERN = /智能体|大模型|提示词|自动化|\b(?:ai|aigc|agents?|deepseek)\b/i;
const THINKING_PATTERN = /思维|理论|定理|哲学|认知|第一性|系统论|意义|原则/i;
const RESEARCH_PATTERN = /读书|阅读|文献|论文|书籍|研究|摘录|实验|数据|\b(?:reading|research|papers?|experiments?|data)\b/i;
const LOG_PATTERN = /日志|日记|复盘|周报|月报|过程记录/i;
const SAFETY_PATTERN = /安全|密码|账号|账户|权限|隐私|\b(?:secrets?|tokens?|security|privacy)\b/i;

// Domain and tag graphs are undirected. Preserve the actual direction(s) for article scores.
export function linkedDocumentPairs(index: VaultIndex, participants: ReadonlyMap<string, unknown>) {
  const pairs = new Map<string, { source: string; target: string; reciprocal: boolean }>();
  for (const [path, edges] of index.outlinks) {
    if (!participants.has(path)) continue;
    for (const { source, target, resolved } of edges) {
      if (!resolved || source === target || !participants.has(target)) continue;
      const key = pairKey(source, target);
      const previous = pairs.get(key);
      if (previous) {
        if (previous.source !== source) previous.reciprocal = true;
      } else {
        pairs.set(key, { source, target, reciprocal: false });
      }
    }
  }
  return pairs.values();
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

// Link destinations, aliases and fragments describe the target, not the author's role.
export function noteSignalText(note: ParsedNote): string {
  let start = 0;
  const parts: string[] = [];
  for (const link of noteLinkSpans(note)) {
    parts.push(note.content.slice(start, link.start));
    start = link.end;
  }
  parts.push(note.content.slice(start));
  const body = parts.join(" ").replace(/^\uFEFF?---[ \t]*\r?\n(?:.*\r?\n)*?---[ \t]*(?:\r?\n|$)/, "");
  return `${note.path}\n${note.tags.join(" ")}\n${body}`;
}

interface Article {
  note: ParsedNote;
  domain: string;
  tags: Set<string>;
  role: KnowledgeNoteRole;
  project: boolean;
  neighbours: number;
  incoming: number;
  outgoing: number;
  projectReferences: number;
  evidenceLinks: number;
}

interface TagPosting {
  label: string;
  count: number;
  preview: Article[];
}

export function buildKnowledgeRoleModel(index: VaultIndex): KnowledgeRoleModel {
  const tags = new Map<string, TagPosting>();
  const articles = new Map<string, Article>();
  for (const note of index.notes) {
    const ids = new Set<string>();
    for (const label of note.tags) {
      const id = normalizeTagKey(label);
      if (!id || ids.has(id)) continue;
      ids.add(id);
      const posting = tags.get(id) ?? { label, count: 0, preview: [] };
      posting.count++;
      tags.set(id, posting);
    }
    const text = noteSignalText(note);
    const domain = explicitDomainFor(note) || inferSemanticDomain(text);
    articles.set(note.path, {
      note, domain: domain ?? "", tags: ids, role: classifyNoteRole(note, text),
      project: PROJECT_PATTERN.test(text) || PROJECT_PATTERN.test(domain ?? ""),
      neighbours: 0, incoming: 0, outgoing: 0, projectReferences: 0, evidenceLinks: 0
    });
  }

  const grouped = new Map<string, Article[]>();
  for (const article of articles.values()) {
    if (!article.domain) {
      let primary: TagPosting | undefined;
      for (const id of article.tags) {
        const tag = tags.get(id)!;
        if (!primary || tag.count > primary.count) primary = tag;
      }
      article.domain = primary?.label || cleanFolderLabel(topLevelFolder(article.note.path)) || "未分类";
    }
    const group = grouped.get(article.domain) ?? [];
    group.push(article);
    grouped.set(article.domain, group);
  }

  const domainRelations = new Map<string, KnowledgeDomainRelation>();
  const noteRelations = new Map<string, KnowledgeNoteRelation>();
  const domainLinks = new Map<string, number>();
  let maxDegree = 1;
  for (const { source, target, reciprocal } of linkedDocumentPairs(index, articles)) {
    const from = articles.get(source)!;
    const to = articles.get(target)!;
    recordReference(from, to);
    if (reciprocal) recordReference(to, from);
    from.neighbours++;
    to.neighbours++;
    maxDegree = Math.max(maxDegree, from.neighbours, to.neighbours);
    noteRelations.set(pairKey(source, target), { source, target, basis: "explicit-link", confidence: 1 });
    domainLinks.set(from.domain, (domainLinks.get(from.domain) ?? 0) + 1);
    if (from.domain === to.domain) continue;
    domainLinks.set(to.domain, (domainLinks.get(to.domain) ?? 0) + 1);
    const key = pairKey(from.domain, to.domain);
    const relation = domainRelations.get(key);
    if (relation) {
      relation.evidenceCount++;
      relation.strength = round(Math.min(1, 0.14 * (relation.evidenceCount + 1)));
    } else {
      const [a, b] = [from.domain, to.domain].sort(compareText);
      domainRelations.set(key, { source: a, target: b, basis: "explicit-link", evidenceCount: 1, strength: 0.28 });
    }
  }

  const domains: KnowledgeDomain[] = [];
  let maxImportance = 1;
  for (const [id, group] of grouped) {
    const contributions = group.map((article) => buildContribution(article, tags, maxDegree)).sort(compareContributions);
    const importance = round(contributions.reduce((sum, item) => sum + item.score, 0) / Math.sqrt(group.length));
    maxImportance = Math.max(maxImportance, importance);
    domains.push({
      id, label: id, kind: classifyDomain(id),
      notePaths: group.map(({ note }) => note.path),
      importance,
      confidence: round(Math.min(1, 0.42 + (domainLinks.get(id) ?? 0) * 0.06 + group.length * 0.035)),
      contributions
    });
  }
  for (const domain of domains) domain.importance = round(domain.importance / maxImportance);
  addSharedTagRelations(domains, articles, tags, noteRelations);
  return {
    domains: domains.sort((a, b) => b.importance - a.importance || compareText(a.label, b.label)),
    domainRelations: [...domainRelations.values()],
    noteRelations: [...noteRelations.values()]
  };
}

function recordReference(from: Article, to: Article) {
  from.outgoing++;
  to.incoming++;
  if (from.project) to.projectReferences++;
  if (to.role === "evidence") from.evidenceLinks++;
}

const compareText = new Intl.Collator("zh-CN").compare;

// Log scaling keeps a single verified neighbour visible even next to a high-degree hub.
export function relativeGraphWeight(count: number, maximum: number): number {
  return round(Math.log1p(count) / Math.log1p(Math.max(1, maximum)));
}

export function compareContributions(left: KnowledgeContribution, right: KnowledgeContribution): number {
  return right.score - left.score || compareText(left.title, right.title) || compareText(left.path, right.path);
}

function explicitDomainFor(note: ParsedNote): string | null {
  const value = note.frontmatter.domain;
  if (typeof value === "string") return value.trim() || null;
  if (Array.isArray(value)) return String(value[0] ?? "").trim() || null;
  return null;
}

function buildContribution(article: Article, tags: Map<string, TagPosting>, maxDegree: number): KnowledgeContribution {
  const { note, role, incoming, outgoing } = article;
  const structural = relativeGraphWeight(article.neighbours, maxDegree);
  const projectUse = round(Math.min(1, article.projectReferences / 4 + (article.project ? 0.35 : 0)));
  const evidence = round(Math.min(1, (role === "evidence" ? 0.68 : 0) + article.evidenceLinks * 0.07));
  let rarity = 0;
  for (const id of article.tags) rarity += 1 / tags.get(id)!.count;
  const uniqueness = round(rarity / Math.max(1, article.tags.size));
  const score = round(structural * 0.38 + projectUse * 0.27 + evidence * 0.2 + uniqueness * 0.15);
  const label = { question: "问题", evidence: "证据", decision: "决策", output: "成果", reference: "参考" }[role];
  return {
    path: note.path, title: note.title, role, score, structural, projectUse, evidence, uniqueness,
    explanation: `${label}；被 ${incoming} 篇文档引用，链接到 ${outgoing} 篇文档。`
  };
}

// DomainRootMap renders the top 12 contributions. Never form a vault-wide clique for a popular tag.
const TAG_PREVIEW_SIZE = 12;

function addSharedTagRelations(
  domains: KnowledgeDomain[],
  articles: Map<string, Article>,
  tags: Map<string, TagPosting>,
  relations: Map<string, KnowledgeNoteRelation>
) {
  if (!tags.size) return;
  const ranked = domains.flatMap((domain) => domain.contributions).sort(compareContributions);
  for (const item of ranked) {
    const article = articles.get(item.path)!;
    for (const id of article.tags) {
      const { preview } = tags.get(id)!;
      if (preview.length >= TAG_PREVIEW_SIZE) continue;
      for (const other of preview) {
        const key = pairKey(item.path, other.note.path);
        if (relations.has(key)) continue;
        // A second shared tag may be too popular to include both in its own preview.
        let shared = 0;
        const [small, large] = article.tags.size < other.tags.size
          ? [article.tags, other.tags] : [other.tags, article.tags];
        for (const tag of small) {
          if (!large.has(tag)) continue;
          shared++;
          if (shared === 3) break;
        }
        relations.set(key, {
          source: other.note.path, target: item.path, basis: "shared-tag",
          confidence: round(0.42 + shared * 0.12)
        });
      }
      preview.push(article);
    }
  }
}

function classifyDomain(id: string): KnowledgeDomainKind {
  if (PROJECT_PATTERN.test(id)) return "project";
  if (id === "方法与工作流") return "method";
  if (id === "资料与归档" || id === "日志与复盘") return "archive";
  return "topic";
}

function classifyNoteRole(note: ParsedNote, text: string): KnowledgeNoteRole {
  const declared = note.frontmatter.role ?? note.frontmatter["角色"] ?? note.frontmatter.document_type;
  const title = note.title.includes("[") ? "" : note.title;
  for (const signal of [String(declared ?? ""), title, text]) {
    if (QUESTION_PATTERN.test(signal)) return "question";
    if (DECISION_PATTERN.test(signal)) return "decision";
    if (OUTPUT_PATTERN.test(signal)) return "output";
    if (EVIDENCE_PATTERN.test(signal)) return "evidence";
    if (/参考|\breferences?\b/i.test(signal)) return "reference";
  }
  return "reference";
}

function topLevelFolder(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length > 1 ? parts[0] : "未分类";
}

function inferSemanticDomain(content: string): string | null {
  if (SAFETY_PATTERN.test(content)) return "安全与权限";
  if (AI_PATTERN.test(content)) return "AI 与智能体";
  if (PROJECT_PATTERN.test(content)) return "项目与产品";
  if (THINKING_PATTERN.test(content)) return "思维与理论";
  if (METHOD_PATTERN.test(content)) return "方法与工作流";
  if (RESEARCH_PATTERN.test(content)) return "研究与阅读";
  if (LOG_PATTERN.test(content)) return "日志与复盘";
  if (ARCHIVE_PATTERN.test(content)) return "资料与归档";
  return null;
}

function cleanFolderLabel(folder: string): string {
  return folder.replace(/^\d+[\s._-]*/, "").trim();
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
