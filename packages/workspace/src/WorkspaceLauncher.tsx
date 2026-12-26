import { Command, FilePlus2, FileSearch2, FileText, LayoutTemplate, Search, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useLocalization } from "@knowledge-agent/ui";
import { launcherLinkFilters, type WorkspaceLauncherItem } from "./workspaceLauncherModel";

const linkFilterLabels = {
  "has:broken": {
    "zh-CN": ["断链", "链接目标不存在或有多个同名候选"],
    en: ["Broken links", "Links to missing or ambiguous notes"]
  },
  "is:unreferenced": {
    "zh-CN": ["未被引用", "没有其他笔记链接到这篇笔记"],
    en: ["Unreferenced", "No incoming links from other notes"]
  },
  "is:isolated": {
    "zh-CN": ["孤立笔记", "与其他笔记之间没有有效的入链或出链"],
    en: ["Isolated notes", "No resolved links to or from other notes"]
  }
};

export type WorkspaceLauncherMode = "commands" | "notes" | "search" | "templates" | "headings" | "merge";

export interface WorkspaceLauncherSelectionOptions {
  createExact: boolean;
  openInNewTab: boolean;
}

export interface WorkspaceLauncherProps {
  items: WorkspaceLauncherItem[];
  mode: WorkspaceLauncherMode;
  open: boolean;
  query: string;
  pending?: boolean;
  onClose(): void;
  onQueryChange(query: string): void;
  onSelect(item: WorkspaceLauncherItem, options: WorkspaceLauncherSelectionOptions): void;
}

export function WorkspaceLauncher({
  items,
  mode,
  open,
  query,
  pending = false,
  onClose,
  onQueryChange,
  onSelect
}: WorkspaceLauncherProps) {
  const { t, locale } = useLocalization();
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [mode, open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    if (!open || pending) return;
    inputRef.current?.closest(".workspace-launcher")
      ?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open, pending, query]);

  if (!open) return null;
  const activeItem = items[activeIndex];

  function selectItem(item: WorkspaceLauncherItem | undefined, event?: KeyboardEvent<HTMLInputElement>) {
    if (!item || pending) return;
    onSelect(item, {
      createExact: Boolean(event?.shiftKey),
      openInNewTab: Boolean(event?.ctrlKey || event?.metaKey)
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (pending) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (items.length === 0 ? 0 : (index + 1) % items.length));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => (items.length === 0 ? 0 : (index - 1 + items.length) % items.length));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      selectItem(activeItem, event);
    }
  }

  function closeFromBackdrop(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onClose();
  }

  return (
    <div className="workspace-launcher-backdrop" onMouseDown={closeFromBackdrop}>
      <section
        aria-label={t(launcherTitle(mode))}
        aria-modal="true"
        className="workspace-launcher"
        role="dialog"
      >
        <header>
          <span aria-hidden="true">{launcherIcon(mode)}</span>
          <input
            aria-label={t(launcherTitle(mode))}
            aria-activedescendant={activeItem && !pending ? `launcher-option-${activeIndex}` : undefined}
            aria-controls="launcher-options"
            aria-autocomplete="list"
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={t(launcherPlaceholder(mode))}
            ref={inputRef}
            value={query}
          />
          <button aria-label={t("关闭")} onClick={onClose} title={t("关闭")} type="button">
            <X size={15} />
          </button>
        </header>
        {mode === "search" && (
          <div
            role="group"
            aria-label={locale === "en" ? "Link filters" : "链接筛选"}
            className="settings-segmented"
            style={{ justifySelf: "start", flexWrap: "wrap", margin: "6px 10px 0" }}
            onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}
          >
            {launcherLinkFilters(query).map(({ operator, active, query: nextQuery }) => {
              const [label, description] = linkFilterLabels[operator][locale];
              return (
                <button
                  key={operator}
                  type="button"
                  aria-pressed={active}
                  className={active ? "active" : ""}
                  title={`${description} (${operator})`}
                  onClick={() => {
                    onQueryChange(nextQuery);
                    inputRef.current?.focus();
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        <div aria-busy={pending} aria-label={t("结果")} className="workspace-launcher-results" id="launcher-options" role="listbox">
          {items.length === 0 ? (
            <div className="workspace-launcher-empty">
              <Search size={18} />
              <span>{t(mode === "search" && !query.trim() ? "输入关键词开始全库搜索" : "没有匹配结果")}</span>
            </div>
          ) : (
            items.map((item, index) => (
              <button
                aria-selected={index === activeIndex}
                id={`launcher-option-${index}`}
                disabled={pending}
                className={index === activeIndex ? "active" : ""}
                key={item.id}
                onClick={() => selectItem(item)}
                onMouseEnter={() => setActiveIndex(index)}
                role="option"
                type="button"
              >
                <span className={`workspace-launcher-kind ${item.kind}`} aria-hidden="true">
                  {itemIcon(item)}
                </span>
                <span className="workspace-launcher-copy">
                  <strong>{item.kind === "create" ? t(item.label) : item.label}</strong>
                  {item.detail ? <small>{item.detail}</small> : null}
                </span>
                {typeof item.matchCount === "number" ? <b>{item.matchCount}</b> : null}
                {item.shortcut ? <kbd>{item.shortcut}</kbd> : null}
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

function launcherTitle(mode: WorkspaceLauncherMode) {
  if (mode === "notes") return "快速切换";
  if (mode === "search") return "全库搜索";
  if (mode === "templates") return "插入模板";
  if (mode === "headings") return "按标题拆分笔记";
  if (mode === "merge") return "合并笔记内容";
  return "命令面板";
}

function launcherPlaceholder(mode: WorkspaceLauncherMode) {
  if (mode === "notes") return "输入标题、路径或别名";
  if (mode === "search") return "搜索正文，支持 file:、path:、tag:、task: 和 [属性]";
  if (mode === "templates") return "选择要插入的模板";
  if (mode === "headings") return "选择要提取为新笔记的标题";
  if (mode === "merge") return "选择要合并到当前笔记的文档";
  return "输入命令";
}

function launcherIcon(mode: WorkspaceLauncherMode) {
  if (mode === "notes") return <FileSearch2 size={17} />;
  if (mode === "search") return <Search size={17} />;
  if (mode === "templates") return <LayoutTemplate size={17} />;
  if (mode === "headings" || mode === "merge") return <FileText size={17} />;
  return <Command size={17} />;
}

function itemIcon(item: WorkspaceLauncherItem) {
  if (item.kind === "create") return <FilePlus2 size={15} />;
  if (item.kind === "note") return <FileText size={15} />;
  if (item.kind === "search") return <Search size={15} />;
  return <Command size={15} />;
}
