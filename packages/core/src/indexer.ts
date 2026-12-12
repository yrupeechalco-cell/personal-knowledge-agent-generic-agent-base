import { ensureMarkdownPath, isMarkdownFile, normalizePath, pathStem } from "./path";
import { parseNote, type NoteLinkSpan } from "./parser";
import { safetyDecisionForPath } from "./safety";
import type { GraphEdge, GraphNode, NoteFile, NoteGraph, ParsedLink, ParsedLinkEdge, ParsedNote, VaultIndex } from "./types";

interface LinkLookup {
  noteByPath: VaultIndex["noteByPath"];
  byStem: Map<string, string | undefined>;
  byTitle: Map<string, string | undefined>;
}

export function buildVaultIndex(files: NoteFile[], options: { includeExcludedPaths?: boolean } = {}): VaultIndex {
  const notes = files
    .filter((file) => isMarkdownFile(file.path))
    .filter((file) => options.includeExcludedPaths || safetyDecisionForPath(file.path).allowed)
    .map(parseNote)
    .sort((a, b) => a.path.localeCompare(b.path));

  const noteByPath = new Map(notes.map((note) => [note.path.toLowerCase(), note]));
  const lookup: LinkLookup = { noteByPath, byStem: new Map(), byTitle: new Map() };

  for (const note of notes) {
    const stem = pathStem(note.path);
    const title = note.title.toLowerCase();
    // A present key with no path is ambiguous, not a missing name.
    lookup.byStem.set(stem, lookup.byStem.has(stem) ? undefined : note.path);
    lookup.byTitle.set(title, lookup.byTitle.has(title) ? undefined : note.path);
  }

  const backlinks = new Map<string, ParsedLinkEdge[]>();
  const outlinks = new Map<string, ParsedLinkEdge[]>();
  const unresolvedLinks: ParsedLinkEdge[] = [];

  for (const note of notes) {
    const edges = note.links.map((link) => linkToEdge(note.path, link, lookup));
    outlinks.set(note.path, edges);
    for (const edge of edges) {
      if (!edge.resolved) {
        unresolvedLinks.push(edge);
        continue;
      }
      backlinks.set(edge.target, [...(backlinks.get(edge.target) ?? []), edge]);
    }
  }

  return { notes, noteByPath, backlinks, outlinks, unresolvedLinks };
}

export function getNote(index: VaultIndex, path: string): ParsedNote | undefined {
  return index.noteByPath.get(normalizePath(path).toLowerCase());
}

export function buildNoteGraph(index: VaultIndex, centerPath: string): NoteGraph {
  const center = normalizePath(centerPath);
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];

  addNode(nodes, center, 0, "center");
  const firstHop = [
    ...(index.outlinks.get(center) ?? []).map((edge) => ({ edge, direction: "out" as const })),
    ...(index.backlinks.get(center) ?? [])
      .filter((edge) => edge.source !== center)
      .map((edge) => ({ edge, direction: "back" as const }))
  ];

  for (const item of firstHop) {
    const target = item.direction === "out" ? item.edge.target : item.edge.source;
    addNode(nodes, target, 1, item.direction, item.edge.resolved);
    edges.push(toGraphEdge(item.edge));
    if (!item.edge.resolved || target === center) continue;

    const secondHop = index.outlinks.get(target) ?? [];
    for (const related of secondHop.slice(0, 6)) {
      if (!related.resolved || related.target === center) continue;
      addNode(nodes, related.target, 2, "related");
      edges.push(toGraphEdge(related));
    }
  }

  return { center, nodes: [...nodes.values()], edges };
}

export function buildVaultGraph(index: VaultIndex): NoteGraph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();

  for (const note of index.notes) {
    addNode(nodes, note.path, 1, "related");
  }

  for (const [source, outlinks] of index.outlinks) {
    for (const edge of outlinks) {
      if (!edge.resolved || !nodes.has(edge.target)) continue;
      const key = `${source}->${edge.target}`;
      if (!edges.has(key)) {
        edges.set(key, toGraphEdge(edge));
      }
    }
  }

  return { center: "", nodes: [...nodes.values()], edges: [...edges.values()] };
}

function linkToEdge(
  source: string,
  link: ParsedLink,
  lookup: LinkLookup
): ParsedLinkEdge {
  // Keep the same resolution on the freshly parsed span for preview and navigation.
  const { resolvedPath } = Object.assign(link, resolveLink(source, link, lookup));
  return {
    source,
    target: resolvedPath ?? link.target,
    resolved: Boolean(resolvedPath),
    type: link.type,
    raw: link.raw,
    alias: link.alias,
    heading: link.heading
  };
}

function resolveLink(source: string, link: ParsedLink, lookup: LinkLookup): Pick<NoteLinkSpan, "resolvedPath" | "unresolved"> {
  const target = normalizePath(link.target);
  if (!target) return link.heading ? { resolvedPath: source } : { unresolved: "path" };
  if (/(?:^|\/)\.{0,2}$/.test(target)) return { unresolved: "path" };

  // The parser normalizes away leading slashes; raw retains a vault-root reference.
  const rooted = /^[/\\]/.test(link.raw);
  const bare = !rooted && !target.includes("/") && link.type !== "markdown";
  const relative = !rooted && (bare || link.type === "markdown" || /^\.{1,2}\//.test(target));
  const parts = relative ? source.split("/").slice(0, -1) : [];
  for (const part of target.split("/")) {
    if (part === ".") continue;
    if (part === "..") {
      if (!parts.length) return { unresolved: "path" };
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const exact = lookup.noteByPath.get(ensureMarkdownPath(parts.join("/")).toLowerCase());
  if (exact) return { resolvedPath: exact.path };
  if (!bare) return { unresolved: "path" };

  const stem = pathStem(target);
  const names = lookup.byStem.has(stem) || isMarkdownFile(target) ? lookup.byStem : lookup.byTitle;
  const resolvedPath = names.get(stem);
  if (resolvedPath) return { resolvedPath };
  return { unresolved: names.has(stem) ? "ambiguous" : "missing-name" };
}

function addNode(
  nodes: Map<string, GraphNode>,
  id: string,
  depth: GraphNode["depth"],
  direction: GraphNode["direction"],
  resolved = true
): void {
  const existing = nodes.get(id);
  if (existing && existing.depth <= depth) {
    if (!existing.resolved && resolved) {
      nodes.set(id, { ...existing, resolved: true });
    }
    return;
  }
  nodes.set(id, { id, label: id.replace(/\.md$/i, "").split("/").pop() ?? id, resolved: existing?.resolved || resolved, depth, direction });
}

function toGraphEdge(edge: ParsedLinkEdge): GraphEdge {
  return {
    source: edge.source,
    target: edge.target,
    type: edge.type,
    resolved: edge.resolved
  };
}
