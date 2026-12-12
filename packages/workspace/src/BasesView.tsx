import type { ParsedNote } from "@knowledge-agent/core";
import { ArrowDownAZ, ArrowUpAZ, Columns3, Database, FunnelX, LockKeyhole, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useLocalization } from "@knowledge-agent/ui";
import {
  DEFAULT_BASE_VIEW_SETTINGS,
  baseValue,
  baseViewStorageKey,
  collectBaseFilterOptions,
  collectBasePropertyColumns,
  filterAndSortBaseNotes,
  formatBaseValue,
  normalizeBaseViewSettings,
  type BaseFilters,
  type BaseViewSettings
} from "./basesModel";
import "./bases.css";

export interface BasesViewProps {
  notes: ParsedNote[];
  readOnly?: boolean;
  sourceKind: string;
  sourceName: string;
  onOpenNote(path: string): void;
  onPropertyChange?(path: string, key: string, value: string): void;
}

export function BasesView(props: BasesViewProps) {
  const storageKey = baseViewStorageKey(props.sourceKind, props.sourceName);
  return <VaultBasesView key={storageKey} {...props} storageKey={storageKey} />;
}

function readSettings(storageKey: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(storageKey) ?? "null");
  } catch {
    return null;
  }
}

function handleEditKey(event: KeyboardEvent<HTMLInputElement>) {
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  if (event.key !== "Enter" && event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  const input = event.currentTarget;
  if (event.key === "Escape") input.value = input.defaultValue;
  input.blur();
}

function VaultBasesView({
  notes,
  readOnly = false,
  storageKey,
  onOpenNote,
  onPropertyChange
}: BasesViewProps & { storageKey: string }) {
  const { t } = useLocalization();
  const editable = !readOnly && onPropertyChange !== undefined;
  const columns = useMemo(() => collectBasePropertyColumns(notes, editable), [notes, editable]);
  const options = useMemo(() => collectBaseFilterOptions(notes), [notes]);
  // Keep the saved selection intact while a vault is still loading its notes.
  const [stored, setStored] = useState(() => readSettings(storageKey));
  const settings = useMemo(
    () => normalizeBaseViewSettings(stored, columns.map((column) => column.key), options),
    [stored, columns, options]
  );
  const { filters } = settings;
  const hasFilters = Boolean(settings.query || Object.values(filters).some(Boolean));
  const [columnsOpen, setColumnsOpen] = useState(false);
  const columnControl = useRef<HTMLDivElement>(null);
  const columnButton = useRef<HTMLButtonElement>(null);
  const visibleProperties = settings.visibleProperties ?? columns.slice(0, 4).map((column) => column.key);
  const rows = useMemo(
    () => filterAndSortBaseNotes(notes, settings),
    [notes, settings]
  );

  useEffect(() => {
    if (!columnsOpen) return;
    function closeOutside(event: PointerEvent) {
      if (!columnControl.current?.contains(event.target as Node)) setColumnsOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [columnsOpen]);

  function updateSettings(patch: Partial<BaseViewSettings>) {
    const next = { ...settings, ...patch };
    setStored(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // The view remains available for this session.
    }
  }

  function toggleProperty(key: string) {
    updateSettings({
      visibleProperties: visibleProperties.includes(key)
        ? visibleProperties.filter((item) => item !== key)
        : [...visibleProperties, key]
    });
  }

  const labels = new Map([
    ["title", t("标题")], ["path", t("路径")], ["tags", t("标签")],
    ["document_type", t("文档类型")], ["category", t("资料分类")], ["summary", t("一句话简介")],
    ["source", t("来源")], ["author", t("作者")], ["created", t("录入日期")], ["published", t("发布日期")]
  ]);
  const types = {
    text: t("文本"), number: t("数字"), boolean: t("布尔值"), list: t("列表"), mixed: t("混合")
  };
  const facets = [
    ["documentType", t("文档类型"), t("全部类型")],
    ["category", t("资料分类"), t("全部分类")],
    ["tag", t("标签"), t("全部标签")]
  ] as const;
  const fixedKeys = ["title", "path", "tags"];
  const sortable = columns.filter((column) => column.count > 0 || column.key === settings.sortKey);
  function columnLabel(key: string) {
    return labels.get(key) ?? key;
  }

  if (notes.length === 0) {
    return (
      <section className="bases-view" aria-label={t("属性数据库")}>
        <div className="bases-title bases-blank">
          <Database size={18} />
          <div>
            <strong>{t("属性数据库")}</strong>
            <span>{t("暂无笔记")}</span>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="bases-view" aria-label={t("属性数据库")}>
      <header className="bases-toolbar">
        <div className="bases-title">
          <Database size={18} />
          <div>
            <strong>{t("属性数据库")}</strong>
            <span role="status">{t("{visible} / {total} 篇笔记", { visible: rows.length, total: notes.length })}</span>
          </div>
          {!editable && <span className="bases-readonly"><LockKeyhole size={11} />{t("只读")}</span>}
        </div>
        <label className="bases-search">
          <Search size={13} />
          <input
            aria-label={t("筛选数据库")}
            onChange={(event) => updateSettings({ query: event.target.value })}
            placeholder={t("搜索标题、路径、标签或属性")}
            type="search"
            value={settings.query}
          />
        </label>
        <label className="bases-sort">
          <span>{t("排序")}</span>
          <select
            aria-label={t("排序字段")}
            onChange={(event) => updateSettings({ sortKey: event.target.value })}
            value={settings.sortKey}
          >
            {[...fixedKeys, ...sortable.map((column) => column.key)].map((key) => (
              <option key={key} value={key}>{columnLabel(key)}</option>
            ))}
          </select>
        </label>
        <button
          aria-label={t("切换排序方向")}
          className="bases-icon-button"
          onClick={() => updateSettings({ sortDirection: settings.sortDirection === "asc" ? "desc" : "asc" })}
          title={settings.sortDirection === "asc" ? t("升序") : t("降序")}
          type="button"
        >
          {settings.sortDirection === "asc" ? <ArrowDownAZ size={16} /> : <ArrowUpAZ size={16} />}
        </button>
        <div
          className="bases-column-control"
          ref={columnControl}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setColumnsOpen(false);
          }}
          onKeyDown={(event) => {
            if (columnsOpen && event.key === "Escape") {
              event.stopPropagation();
              setColumnsOpen(false);
              columnButton.current?.focus();
            }
          }}
        >
          <button
            aria-expanded={columnsOpen}
            className="bases-columns-button"
            onClick={() => setColumnsOpen((open) => !open)}
            ref={columnButton}
            type="button"
          >
            <Columns3 size={15} />
            {t("列")}
          </button>
          {columnsOpen ? (
            <div className="bases-column-menu" role="group" aria-label={t("列")}>
              {columns.length === 0 ? <span>{t("暂无自定义属性")}</span> : columns.map((column) => (
                <label key={column.key}>
                  <input
                    aria-label={columnLabel(column.key)}
                    checked={visibleProperties.includes(column.key)}
                    onChange={() => toggleProperty(column.key)}
                    type="checkbox"
                  />
                  <span>{columnLabel(column.key)}</span>
                  <small>{types[column.type]} · {column.count}</small>
                </label>
              ))}
              {columns.length > 0 && (
                <button
                  className="bases-reset-columns"
                  disabled={settings.visibleProperties === null}
                  onClick={() => updateSettings({ visibleProperties: null })}
                  type="button"
                >
                  {t("恢复默认列")}
                </button>
              )}
            </div>
          ) : null}
        </div>
      </header>

      <div className="bases-filters" role="group" aria-label={t("筛选")}>
        {facets.map(([key, label, all]) => (
          <select
            aria-label={label}
            data-active={Boolean(filters[key])}
            disabled={options[key].length === 0}
            key={key}
            onChange={(event) => updateSettings({ filters: { ...filters, [key]: event.target.value } })}
            title={filters[key] ? `${label}: ${filters[key]}` : label}
            value={filters[key]}
          >
            <option value="">{all}</option>
            {options[key].map((value) => (
              <option key={value} value={value}>{key === "tag" ? `#${value}` : value}</option>
            ))}
          </select>
        ))}
        <select
          aria-label={t("整理状态")}
          data-active={Boolean(filters.missing)}
          onChange={(event) => updateSettings({
            filters: { ...filters, missing: event.target.value as BaseFilters["missing"] }
          })}
          value={filters.missing}
        >
          <option value="">{t("整理状态")}</option>
          <option value="any">{t("未整理")}</option>
          <option value="summary">{t("缺少摘要")}</option>
          <option value="source">{t("缺少来源")}</option>
          <option value="tags">{t("缺少标签")}</option>
          <option value="document_type">{t("缺少文档类型")}</option>
          <option value="category">{t("缺少分类")}</option>
        </select>
        <button
          aria-label={t("清除筛选")}
          className="bases-icon-button"
          disabled={!hasFilters}
          onClick={() => updateSettings({ query: "", filters: DEFAULT_BASE_VIEW_SETTINGS.filters })}
          title={t("清除筛选")}
          type="button"
        >
          <FunnelX size={16} />
        </button>
      </div>

      <div className="bases-table-wrap" tabIndex={0} role="region" aria-label={t("文档列表")}>
        <table className="bases-table" style={{ minWidth: 470 + visibleProperties.length * 144 }}>
          <thead>
            <tr>
              {[...fixedKeys, ...visibleProperties].map((key) => (
                <th
                  aria-sort={settings.sortKey !== key ? undefined : settings.sortDirection === "asc" ? "ascending" : "descending"}
                  key={key}
                  scope="col"
                  title={columnLabel(key)}
                >
                  {columnLabel(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((note) => (
              <tr key={note.path}>
                <td>
                  <button className="bases-note-link" onClick={() => onOpenNote(note.path)} title={note.path} type="button">
                    {note.title}
                  </button>
                </td>
                <td title={note.path}><span className="bases-path">{note.path}</span></td>
                <td title={note.tags.join(", ")}><span className="bases-tags">{note.tags.map((tag) => `#${tag}`).join(" ")}</span></td>
                {visibleProperties.map((key) => {
                  const value = formatBaseValue(baseValue(note, key));
                  return (
                    <td key={key} title={value || t("未填写")}>
                      {editable ? (
                        <input
                          aria-label={`${note.title} · ${columnLabel(key)}`}
                          defaultValue={value}
                          key={value}
                          onBlur={({ currentTarget }) => {
                            if (currentTarget.value !== currentTarget.defaultValue) {
                              onPropertyChange(note.path, key, currentTarget.value);
                            }
                          }}
                          onKeyDown={handleEditKey}
                        />
                      ) : <span>{value}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="bases-no-results">{t("没有匹配的笔记")}</p>}
      </div>
    </section>
  );
}
