import type { ParsedNote } from "@knowledge-agent/core";
import {
  ArrowDownAZ, ArrowUpAZ, Bookmark, Columns3, Database, FunnelX, LockKeyhole, Save, Search, Trash2
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useLocalization } from "@knowledge-agent/ui";
import {
  BASE_VIEW_NAME_LIMIT,
  DEFAULT_BASE_VIEW_SETTINGS,
  baseValue,
  baseViewNameKey,
  baseViewStorageKey,
  collectBaseFilterOptions,
  collectBasePropertyColumns,
  filterAndSortBaseNotes,
  formatBaseValue,
  normalizeBaseViewSettings,
  normalizeSavedBaseViews,
  savedBaseViewsStorageKey,
  type BaseFilters,
  type BaseViewSettings,
  type SavedBaseView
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

function readSavedViews(storageKey: string) {
  try {
    const raw = window.localStorage.getItem(storageKey) ?? "[]";
    const parsed: unknown = JSON.parse(raw);
    const views = normalizeSavedBaseViews(parsed);
    // A damaged list can still supply usable views, but must not be overwritten.
    return { views, raw: Array.isArray(parsed) && views.length === parsed.length ? raw : null };
  } catch {
    return { views: [], raw: null };
  }
}

function SavedViewsMenu({ storageKey, settings, onRestore }: {
  storageKey: string;
  settings: BaseViewSettings;
  onRestore(settings: BaseViewSettings): void;
}) {
  const { locale, t } = useLocalization();
  const en = locale === "en";
  const [list, setList] = useState(() => readSavedViews(storageKey));
  const [name, setName] = useState("");
  const [pendingDelete, setPendingDelete] = useState("");
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const nameKey = baseViewNameKey(name);
  const duplicate = list.views.some((view) => baseViewNameKey(view.name) === nameKey);
  const locked = list.raw === null;
  const canSave = !locked && nameKey && !duplicate && name.length <= BASE_VIEW_NAME_LIMIT;
  const nameLabel = en ? "View name" : "视图名称";

  function persist(views: SavedBaseView[]) {
    if (locked) return false;
    try {
      // Don't replace changes made in another window while the menu was open.
      if ((window.localStorage.getItem(storageKey) ?? "[]") === list.raw) {
        const raw = JSON.stringify(views);
        window.localStorage.setItem(storageKey, raw);
        setList({ views, raw });
        setFailed(false);
        setPendingDelete("");
        input.current?.focus();
        return true;
      }
    } catch {
      // Keep the last confirmed list and the user's input on storage errors.
    }
    setFailed(true);
    return false;
  }

  return (
    <div aria-label={t("视图")} className="bases-column-menu bases-views-menu" role="group">
      <form onSubmit={(event) => {
        event.preventDefault();
        if (canSave && persist([{ name: name.trim(), settings }, ...list.views])) setName("");
      }}>
        <input
          aria-label={nameLabel}
          autoFocus
          disabled={locked}
          maxLength={BASE_VIEW_NAME_LIMIT}
          onChange={(event) => setName(event.target.value)}
          placeholder={nameLabel}
          ref={input}
          value={name}
        />
        <button className="bases-columns-button" disabled={!canSave} type="submit">
          <Save size={14} />{en ? "Save current view" : "保存当前视图"}
        </button>
      </form>
      {locked ? (
        <p role="alert">{en ? "Saved views could not be fully read. Changes are disabled." : "无法完整读取已存视图，已暂停保存和删除。"}</p>
      ) : failed ? (
        <p role="alert">{en ? "Changes not saved. Reopen Views and try again." : "更改未保存，请重新打开视图后重试。"}</p>
      ) : duplicate ? (
        <p role="alert">{en ? "A view with this name already exists." : "同名视图已存在，请换个名称。"}</p>
      ) : null}
      {!locked && !list.views.length && <span>{en ? "No saved views" : "暂无已保存的视图"}</span>}
      {list.views.map((view) => {
        const removeLabel = en ? `Delete view: ${view.name}` : `删除视图：${view.name}`;
        return (
          <div className="bases-view-row" key={view.name}>
            {pendingDelete === view.name ? (
              <>
                <span>{view.name}</span>
                <button className="bases-columns-button" type="button" onClick={() => persist(list.views.filter((item) => item !== view))}>
                  {en ? "Confirm delete" : "确认删除"}
                </button>
                <button autoFocus className="bases-columns-button" type="button" onClick={() => setPendingDelete("")}>
                  {t("取消")}
                </button>
              </>
            ) : (
              <>
                <button className="bases-restore-view" type="button" onClick={() => onRestore(view.settings)}>
                  {view.name}
                </button>
                <button
                  aria-label={removeLabel}
                  className="bases-icon-button"
                  disabled={locked}
                  onClick={() => setPendingDelete(view.name)}
                  title={removeLabel}
                  type="button"
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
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
  sourceKind,
  sourceName,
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
  const [menu, setMenu] = useState<"columns" | "views" | null>(null);
  const menuControl = useRef<HTMLDivElement>(null);
  const columnButton = useRef<HTMLButtonElement>(null);
  const viewsButton = useRef<HTMLButtonElement>(null);
  const visibleProperties = settings.visibleProperties ?? columns.slice(0, 4).map((column) => column.key);
  const rows = useMemo(
    () => filterAndSortBaseNotes(notes, settings),
    [notes, settings]
  );

  useEffect(() => {
    if (!menu) return;
    function closeOutside(event: PointerEvent) {
      if (!menuControl.current?.contains(event.target as Node)) setMenu(null);
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [menu]);

  function closeMenu() {
    setMenu(null);
    (menu === "columns" ? columnButton : viewsButton).current?.focus();
  }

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
          ref={menuControl}
          onBlur={(event) => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(null);
          }}
          onKeyDown={(event) => {
            if (menu && event.key === "Escape" && !event.nativeEvent.isComposing) {
              event.stopPropagation();
              closeMenu();
            }
          }}
        >
          <button
            aria-expanded={menu === "columns"}
            className="bases-columns-button"
            onClick={() => setMenu(menu === "columns" ? null : "columns")}
            ref={columnButton}
            type="button"
          >
            <Columns3 size={15} />
            {t("列")}
          </button>
          {menu === "columns" ? (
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
          <button
            aria-expanded={menu === "views"}
            className="bases-columns-button"
            onClick={() => setMenu(menu === "views" ? null : "views")}
            ref={viewsButton}
            type="button"
          >
            <Bookmark size={15} />
            {t("视图")}
          </button>
          {menu === "views" && (
            <SavedViewsMenu
              storageKey={savedBaseViewsStorageKey(sourceKind, sourceName)}
              settings={settings}
              onRestore={(saved) => {
                updateSettings(saved);
                closeMenu();
              }}
            />
          )}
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
