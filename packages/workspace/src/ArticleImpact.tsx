import { noteLinkSpans, type VaultIndex } from "@knowledge-agent/core";
import { useLocalization } from "@knowledge-agent/ui";
import { ArrowDownLeft, ArrowUpRight, FileText, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import "./articleImpact.css";

type Direction = "in" | "out";
type Props = {
  index: VaultIndex;
  path: string;
  onFocusPath(path: string): void;
  onCitation(path: string, heading?: string, line?: number): void;
};

function neighbours(index: VaultIndex, path: string, direction: Direction) {
  const incoming = direction === "in";
  const links = (incoming ? index.backlinks : index.outlinks).get(path) ?? [];
  const result = new Set<string>();
  for (const link of links) {
    const other = incoming ? link.source : link.target;
    if (link.resolved && other !== path) result.add(other);
  }
  return result;
}

const compare = new Intl.Collator("zh-CN", { numeric: true }).compare;
export function citationStats(index: VaultIndex) {
  return index.notes.map(({ path, title }) => ({
    path, title, incoming: neighbours(index, path, "in").size, outgoing: neighbours(index, path, "out").size
  })).sort((a, b) => b.incoming - a.incoming || b.outgoing - a.outgoing || compare(a.path, b.path));
}

export function articleImpactRows(index: VaultIndex, root: string, direction: Direction) {
  const direct = neighbours(index, root, direction);
  const routes = new Map<string, string[]>([...direct].map((path) => [path, []]));
  for (const bridge of direct) {
    for (const path of neighbours(index, bridge, direction)) {
      if (path === root || direct.has(path)) continue;
      const via = routes.get(path) ?? [];
      via.push(bridge);
      routes.set(path, via);
    }
  }
  // Index each source only once, even for a large table of contents.
  const sources = new Map<string, Map<string, { line: number; excerpt: string }>>();
  function evidence(source: string, target: string) {
    const note = index.noteByPath.get(source.toLowerCase());
    if (!note || note.path !== source) return;
    if (!sources.has(source)) {
      const refs = new Map<string, { line: number; excerpt: string }>();
      let line = 1;
      let start = 0;
      let end = note.content.indexOf("\n");
      for (const ref of noteLinkSpans(note)) {
        if (!ref.resolvedPath || refs.has(ref.resolvedPath)) continue;
        while (end >= 0 && end < ref.start) {
          line++;
          start = end + 1;
          end = note.content.indexOf("\n", start);
        }
        refs.set(ref.resolvedPath, {
          line, excerpt: note.content.slice(Math.max(start, ref.start - 60), Math.min(end < 0 ? Infinity : end, ref.end + 60)).trim()
        });
      }
      sources.set(source, refs);
    }
    return sources.get(source)?.get(target);
  }
  return [...routes].map(([path, via]) => {
    const citations = (via.length ? via : [root]).map((near) => {
      const [source, target] = direction === "in" ? [path, near] : [near, path];
      return { source, target, ...evidence(source, target) };
    });
    return { path, via, citations };
  });
}

export function ArticleImpact({ index, path, onFocusPath, onCitation }: Props) {
  const { t } = useLocalization();
  const [direction, setDirection] = useState<Direction>("in");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(40);
  const [rowLimit, setRowLimit] = useState(24);
  const stats = useMemo(() => citationStats(index), [index]);
  const needle = query.trim().toLowerCase();
  const filtered = stats.filter((item) => !needle || (item.title + "\n" + item.path).toLowerCase().includes(needle));
  const current = filtered.find((item) => item.path === path) ?? filtered[0];
  const rank = current ? filtered.indexOf(current) : -1;
  const ranking = useRef<HTMLDivElement>(null);
  const visible = Math.max(limit, rank + 1);
  useEffect(() => {
    ranking.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [current, rank]);
  const rows = useMemo(() => current ? articleImpactRows(index, current.path, direction) : [], [index, current, direction]);
  const direct = direction === "in" ? current?.incoming : current?.outgoing;
  return (
    <section className="article-impact" aria-label={t("文章作用")}>
      <aside>
        <label><Search size={14} />
          <input type="search" aria-label={t("搜索笔记")} placeholder={t("搜索笔记")} value={query}
            onChange={(event) => { setQuery(event.target.value); setLimit(40); }} />
        </label>
        <h3 className="impact-columns"><span>{t("笔记")} ({filtered.length})</span><span>{t("被引用篇数")}</span></h3>
        <div className="impact-ranking" ref={ranking}>
          {filtered.slice(0, visible).map((item) => (
            <button type="button" key={item.path} title={item.path} aria-pressed={current === item}
              onClick={() => { onFocusPath(item.path); setRowLimit(24); }}>
              <span>{item.title}<small>{item.path}</small></span>
              <b>{item.incoming}</b>
            </button>
          ))}
          {visible < filtered.length && <button type="button" onClick={() => setLimit(visible + 80)}>{t("显示更多")}</button>}
        </div>
      </aside>
      {!current ? <p role="status">{t("没有匹配结果")}</p> : (
        <div className="impact-detail">
          <button className="impact-title" title={current.path} type="button" onClick={() => onCitation(current.path)}>
            <FileText size={16} />{current.title}
          </button>
          <small>{current.path}</small>
          <div className="impact-switch">
            <button type="button" aria-pressed={direction === "in"} onClick={() => { setDirection("in"); setRowLimit(24); }}>
              <ArrowDownLeft size={14} />{t("谁引用了它")} · {current.incoming}
            </button>
            <button type="button" aria-pressed={direction === "out"} onClick={() => { setDirection("out"); setRowLimit(24); }}>
              <ArrowUpRight size={14} />{t("引用了什么")} · {current.outgoing}
            </button>
          </div>
          <div className="impact-results" key={current.path + direction}>
            {!rows.length && <p role="status">{t("暂无已解析的引用")}</p>}
            {rows.slice(0, rowLimit).map((row, i) => (
              <article key={row.path}>
                {i === 0 && <h3>{t("直接引用")} · {direct}</h3>}
                {i === direct && <h3>{t("间接引用")} · {rows.length - direct}</h3>}
                <button type="button" className="impact-path" onClick={() => onCitation(row.path)}>{row.path}</button>
                <Evidence row={row} onCitation={onCitation} />
              </article>
            ))}
            {rowLimit < rows.length && <button type="button" onClick={() => setRowLimit(rowLimit + 40)}>{t("显示更多")}</button>}
          </div>
        </div>
      )}
    </section>
  );
}

function Evidence({ row, onCitation }: { row: ReturnType<typeof articleImpactRows>[number]; onCitation: Props["onCitation"] }) {
  const { t } = useLocalization();
  const [expanded, setExpanded] = useState(false);
  return <>
    {row.citations.slice(0, expanded ? undefined : 1).map(({ source, target, line, excerpt }, i) => (
      <div key={source + "\n" + target}>
        {row.via[i] && <button className="impact-via" type="button" onClick={() => onCitation(row.via[i])}>
          {t("经由")} {row.via[i]}
        </button>}
        {line && <button className="impact-quote" type="button" onClick={() => onCitation(source, undefined, line)}>
          <span>{excerpt}</span><small>{source}:{line} → {target}</small>
        </button>}
      </div>
    ))}
    {row.via.length > 1 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {t(expanded ? "收起路径" : "更多路径")} ({row.via.length - 1})
    </button>}
  </>;
}
