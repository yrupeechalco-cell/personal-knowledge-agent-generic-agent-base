import {
  buildNoteTagCloud,
  reviewTagCandidates,
  tagTargetCount,
  type KnowledgeTagKind,
  type ParsedNote,
  type TagCandidate,
  type TagGranularity
} from "@knowledge-agent/core";
import { Check, PencilLine, Plus, Sparkles, Tags, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocalization } from "./localization";

export interface TagSuggestions {
  tags: string[];
  source: "model" | "local" | "fallback";
}

interface TagReview {
  candidates: TagCandidate[];
  source: TagSuggestions["source"];
}

export interface NoteTagCloudProps {
  note: ParsedNote;
  readOnly?: boolean;
  extracting?: boolean;
  onExtract?(granularity: TagGranularity): void | Promise<TagSuggestions | undefined>;
  onTagsChange?(tags: string[]): void;
}

const GRANULARITY_LABELS: Record<TagGranularity, string> = {
  1: "概览",
  2: "主题",
  3: "标准",
  4: "细分",
  5: "术语"
};

const TAG_KIND_FILTERS: Array<{ id: "all" | KnowledgeTagKind; label: string }> = [
  { id: "all", label: "全部" },
  { id: "concept", label: "主题概念" },
  { id: "method", label: "方法" },
  { id: "entity", label: "对象" },
  { id: "evidence", label: "证据" }
];

export function NoteTagCloud({ note, readOnly = false, extracting = false, onExtract, onTagsChange }: NoteTagCloudProps) {
  const { runtime, t } = useLocalization();
  const [granularity, setGranularity] = useState<TagGranularity>(3);
  const [review, setReview] = useState<TagReview>();
  const request = useRef(0);
  const [editing, setEditing] = useState(false);
  const [draftTag, setDraftTag] = useState("");
  const [kindFilter, setKindFilter] = useState<"all" | KnowledgeTagKind>("all");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const cloud = useMemo(() => buildNoteTagCloud(note, 5).filter((item) => item.existing), [note]);
  const visibleLimit = tagTargetCount(granularity, note.content.length);
  const filtered = cloud.filter((item) => kindFilter === "all" || item.kind === kindFilter);
  const visible = editing ? filtered : filtered.slice(0, visibleLimit);

  useLayoutEffect(() => {
    request.current++;
    setReview(undefined);
    if (readOnly) {
      setEditing(false);
      setRenaming(null);
      setDraftTag("");
    }
  }, [note.path, note.content, granularity, readOnly]);

  async function requestSuggestions() {
    const id = ++request.current;
    setReview(undefined);
    const result = await onExtract?.(granularity);
    if (id !== request.current || !result?.tags.length) return;
    const candidates = reviewTagCandidates(note, result.tags, granularity);
    if (candidates.length) setReview({ source: result.source, candidates });
  }

  function commitTags(tags: string[]) {
    if (readOnly) return;
    request.current++;
    setReview(undefined);
    onTagsChange?.(tags);
  }

  function addTag() {
    const tag = draftTag.trim().replace(/^#/, "");
    if (!tag) return;
    commitTags([...note.tags, tag]);
    setDraftTag("");
  }

  function removeTag(tag: string) {
    commitTags(note.tags.filter((item) => item !== tag));
  }

  function beginRename(tag: string) {
    if (!editing) return;
    setRenaming(tag);
    setRenameValue(tag);
  }

  function commitRename() {
    if (!renaming) return;
    const value = renameValue.trim().replace(/^#/, "");
    commitTags(note.tags.map((tag) => (tag === renaming ? value : tag)).filter(Boolean));
    setRenaming(null);
    setRenameValue("");
  }

  return (
    <section className="note-tag-cloud" aria-label={t("标签体系")}>
      <header className="note-tag-cloud-toolbar">
        <div className="note-tag-cloud-title">
          <Tags aria-hidden="true" size={14} />
          <strong>{t("标签体系")}</strong>
          <span>{runtime(`${visible.length}/${cloud.length} 个关键词`)}</span>
        </div>
        <label className="tag-granularity">
          <span>{t("颗粒度")} {granularity} · {t(GRANULARITY_LABELS[granularity])}</span>
          <input
            aria-label={t("标签拆解颗粒度")}
            max="5"
            min="1"
            disabled={extracting}
            onChange={(event) => setGranularity(Number(event.target.value) as TagGranularity)}
            step="1"
            type="range"
            value={granularity}
          />
        </label>
        <div className="note-tag-cloud-actions">
          {onExtract ? (
            <button
              aria-label={t("使用 Agent 拆解标签")}
              className={extracting ? "extracting" : ""}
              disabled={extracting || readOnly}
              onClick={() => void requestSuggestions()}
              title={t("使用 Agent 拆解标签")}
              type="button"
            >
              <Sparkles size={14} />
            </button>
          ) : null}
          {!readOnly && onTagsChange ? (
            <button
              aria-label={editing ? t("完成标签编辑") : t("编辑标签")}
              className={editing ? "active" : ""}
              onClick={() => {
                setEditing((value) => !value);
                setRenaming(null);
              }}
              title={editing ? t("完成标签编辑") : t("编辑标签")}
              type="button"
            >
              {editing ? <Check size={14} /> : <PencilLine size={14} />}
            </button>
          ) : null}
        </div>
      </header>

      {review && !readOnly && (
        <CandidateReview
          review={review}
          onDiscard={() => setReview(undefined)}
          onAdd={onTagsChange && ((tags) => commitTags([...note.tags, ...tags]))}
        />
      )}

      <div className="tag-kind-filters" aria-label={t("标签类型筛选")}>
        {TAG_KIND_FILTERS.map((filter) => (
          <button
            aria-pressed={kindFilter === filter.id}
            className={kindFilter === filter.id ? `active kind-${filter.id}` : `kind-${filter.id}`}
            key={filter.id}
            onClick={() => setKindFilter(filter.id)}
            type="button"
          >
            {t(filter.label)}
          </button>
        ))}
      </div>

      <div className="note-tag-cloud-words">
        {visible.map((item) => {
          const size = 11 + item.weight * 10;
          if (renaming === item.name) {
            return (
              <span className="tag-cloud-rename" key={item.name}>
                <input
                  aria-label={t("重命名标签")}
                  autoFocus
                  onChange={(event) => setRenameValue(event.target.value)}
                  onKeyDown={(event) => {
                    if (!event.nativeEvent.isComposing && event.key === "Enter") commitRename();
                    if (event.key === "Escape") setRenaming(null);
                  }}
                  value={renameValue}
                />
                <button aria-label={t("确认重命名")} onClick={commitRename} type="button"><Check size={12} /></button>
              </span>
            );
          }
          return (
            <span className={`tag-cloud-word kind-${item.kind}`} key={item.name} style={{ fontSize: `${size}px` }}>
              <button onClick={() => beginRename(item.name)} title={editing ? t("重命名标签") : item.name} type="button">
                {item.name}
              </button>
              {editing ? (
                <button aria-label={`${t("删除标签")} ${item.name}`} className="tag-cloud-remove" onClick={() => removeTag(item.name)} type="button">
                  <X size={10} />
                </button>
              ) : null}
            </span>
          );
        })}
        {cloud.length === 0 && !editing && !review ? <span className="tag-cloud-empty">{t("尚无标签，使用 Agent 拆解或手动添加。")}</span> : null}
        {cloud.length > 0 && visible.length === 0 && !editing ? <span className="tag-cloud-empty">{t("当前类型下没有标签。")}</span> : null}
        {editing ? (
          <span className="tag-cloud-add">
            <input
              aria-label={t("新标签")}
              onChange={(event) => setDraftTag(event.target.value)}
              onKeyDown={(event) => {
                if (!event.nativeEvent.isComposing && event.key === "Enter") addTag();
              }}
              placeholder={t("添加标签")}
              value={draftTag}
            />
            <button aria-label={t("添加标签")} disabled={!draftTag.trim()} onClick={addTag} type="button"><Plus size={12} /></button>
          </span>
        ) : null}
      </div>
    </section>
  );
}

function CandidateReview({ review: { candidates, source }, onDiscard, onAdd }: {
  review: TagReview;
  onDiscard(): void;
  onAdd?(tags: string[]): void;
}) {
  const { locale, t } = useLocalization();
  const [showSources, setShowSources] = useState(false);
  const [selected, setSelected] = useState(() => new Set(candidates.map((item) => item.name)));
  const chosen = candidates.filter((item) => selected.has(item.name));

  function select(items: TagCandidate[], checked: boolean) {
    const next = new Set(selected);
    for (const { name } of items) {
      if (checked) next.add(name);
      else next.delete(name);
    }
    setSelected(next);
  }

  function groupCheckbox(label: string, items: TagCandidate[]) {
    const count = items.filter((item) => selected.has(item.name)).length;
    return (
      <label>
        <input
          type="checkbox"
          aria-label={label}
          checked={count === items.length}
          ref={(input) => { if (input) input.indeterminate = count > 0 && count < items.length; }}
          onChange={(event) => select(items, event.target.checked)}
        />
        <strong>{label} {count}/{items.length}</strong>
      </label>
    );
  }

  return (
    <section className="tag-suggestions" aria-label={t("候选标签")}>
      <header>
        <strong>{t("候选标签")}</strong>
        <span>{source === "model" ? t("模型提取") : t("本地提取")}</span>
        <label>
          <input type="checkbox" checked={showSources} onChange={(event) => setShowSources(event.target.checked)} />
          {locale === "en" ? "Show sources" : "显示出处"}
        </label>
      </header>
      {TAG_KIND_FILTERS.map(({ id, label }) => {
        const items = candidates.filter((item) => item.kind === id);
        if (!items.length) return null;
        return (
          <div key={id}>
            {groupCheckbox(t(label), items)}
            {items.map((item) => {
              const origin = item.source === "title" ? t("标题") : locale === "en" ? "Body" : "正文";
              const evidence = `${origin}: ${item.excerpt}`;
              return (
                <label key={item.name} title={evidence} style={showSources ? { flexBasis: "100%" } : undefined}>
                  <input
                    type="checkbox"
                    aria-label={item.name}
                    aria-description={evidence}
                    checked={selected.has(item.name)}
                    onChange={(event) => select([item], event.target.checked)}
                  />
                  <span>
                    {item.name}
                    {showSources && <small style={{ display: "block" }}>{evidence}</small>}
                  </span>
                </label>
              );
            })}
          </div>
        );
      })}
      <footer>
        {groupCheckbox(locale === "en" ? "Select all" : "全选", candidates)}
        <button type="button" onClick={onDiscard}>{t("放弃候选")}</button>
        <button type="button" disabled={!onAdd || !chosen.length} onClick={() => onAdd?.(chosen.map((item) => item.name))}>
          {t("加入 {count} 个标签", { count: chosen.length })}
        </button>
      </footer>
    </section>
  );
}
