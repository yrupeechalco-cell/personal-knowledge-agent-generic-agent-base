import { normalizePath, pathStem, scanMarkdownLinks, type NoteLinkSpan, type VaultIndex } from "@knowledge-agent/core";
import { memo, useMemo } from "react";
import { renderBlocks } from "./MarkdownBlocks";
import { parseMarkdownPreview } from "./markdownPreview";

// Unlike a note, a chat has no parent folder. Only unique, existing targets
// are navigable. Re-index once per vault snapshot, not once per answer.
export function citationLookup(index: VaultIndex) {
  const names = new Map<string, string | null>();
  const paths = new Map<string, string | null>();
  for (const { path } of index.notes) {
    const stem = pathStem(path);
    names.set(stem, names.has(stem) ? null : path);
    const key = normalizePath(path).toLowerCase().replace(/\.md$/, "");
    paths.set(key, paths.has(key) ? null : path);
  }
  return (link: NoteLinkSpan) => {
    if (link.type === "embed" || !link.target || /(^|\/)\.\.?(\/|$)/.test(link.target)) return;
    const key = link.target.toLowerCase().replace(/\.md$/, "");
    const exact = link.raw.startsWith("/") || key.includes("/") || link.type === "markdown";
    return (exact ? paths : names).get(key) ?? undefined;
  };
}

interface AgentAnswerProps {
  content: string;
  lookup?: ReturnType<typeof citationLookup>;
  onOpen?(path: string, heading?: string, line?: number): void;
}

export const AgentAnswer = memo(function AgentAnswer({ content, lookup, onOpen }: AgentAnswerProps) {
  // Messages are data, not vault files. Leading YAML examples must remain visible.
  const { blocks, definitions } = useMemo(
    () => parseMarkdownPreview(content, scanMarkdownLinks(content), 0), [content]
  );
  return (
    <div className="agent-answer">
      {renderBlocks(blocks, {
        renderCitation(link, following) {
          const path = lookup?.(link);
          if (!path || !onOpen) return content.slice(link.start, link.end);
          const location = /^\s*·\s*(?:第\s*(\d+)\s*行|Line\s+(\d+)\b)/i.exec(following);
          const line = location && Number(location[1] || location[2]);
          return (
            <button
              type="button"
              className="agent-citation"
              title={path}
              onClick={() => onOpen(path, link.heading, line && Number.isSafeInteger(line) ? line : undefined)}
            >
              {link.alias || link.target}{!link.alias && link.heading ? " › " + link.heading : ""}
            </button>
          );
        }
      })}
      {[...definitions].map(([id, lines]) => (
        <p key={id}><sup>[{id}]</sup> {lines.map((line) => line.text).join(" ")}</p>
      ))}
    </div>
  );
});
