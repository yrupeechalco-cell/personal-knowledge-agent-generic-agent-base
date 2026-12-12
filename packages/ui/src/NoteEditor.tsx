import {
  getNote,
  noteLinkSpans,
  type EditableArticleProfile,
  type NoteGraph,
  type ParsedNote,
  type VaultIndex
} from "@knowledge-agent/core";
import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from "react";
import { Network, PanelTopClose, PanelTopOpen } from "lucide-react";
import { MiniStarGraph } from "./MiniStarGraph";
import { NoteTagCloud, type NoteTagCloudProps } from "./NoteTagCloud";
import { ArticleProfileCard } from "./ArticleProfileCard";
import { useLocalization } from "./localization";
import {
  insideCodeFence,
  markdownBodyStart,
  parseMarkdownPreview
} from "./markdownPreview";
import { renderBlocks, renderInlineMarkdownNodes, safeFootnoteId, type InlinePreviewOptions } from "./MarkdownBlocks";

export interface NoteEditorProps {
  note?: ParsedNote;
  index?: VaultIndex;
  miniGraph?: NoteGraph;
  mode: "edit" | "preview";
  readOnly?: boolean;
  tagExtracting?: boolean;
  onExtractTags?: NoteTagCloudProps["onExtract"];
  onModeChange(mode: "edit" | "preview"): void;
  onChange(content: string): void;
  onProfileSave?(profile: EditableArticleProfile): void;
  onTagsChange?(tags: string[]): void;
  onSelectGraphNode?(path: string, heading?: string): void;
  resolveNote?(target: string): ParsedNote | undefined;
}

export interface NoteReadingMetrics {
  words: number;
  characters: number;
  readingMinutes: number;
}

export type SlashCommandId =
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "bullet-list"
  | "task"
  | "quote"
  | "code-block"
  | "wikilink"
  | "horizontal-rule"
  | "date"
  | "time";

export interface SlashCommandMatch {
  start: number;
  end: number;
  indent: string;
  query: string;
}

export interface AppliedSlashCommand {
  content: string;
  selectionStart: number;
  selectionEnd: number;
}

interface SlashCommandDefinition {
  id: SlashCommandId;
  label: string;
  hint: string;
  keywords: string;
}

const SLASH_COMMANDS: SlashCommandDefinition[] = [
  { id: "heading-1", label: "一级标题", hint: "#", keywords: "h1 heading title 一级 标题" },
  { id: "heading-2", label: "二级标题", hint: "##", keywords: "h2 heading subtitle 二级 标题" },
  { id: "heading-3", label: "三级标题", hint: "###", keywords: "h3 heading subtitle 三级 标题" },
  { id: "bullet-list", label: "项目符号列表", hint: "-", keywords: "bullet list ul 列表 项目" },
  { id: "task", label: "待办事项", hint: "- [ ]", keywords: "task todo checkbox 待办 任务" },
  { id: "quote", label: "引用块", hint: ">", keywords: "quote blockquote 引用" },
  { id: "code-block", label: "代码块", hint: "```", keywords: "code block 代码" },
  { id: "wikilink", label: "双向链接", hint: "[[]]", keywords: "link wikilink 双链 链接" },
  { id: "horizontal-rule", label: "分隔线", hint: "---", keywords: "rule divider hr 分隔线" },
  { id: "date", label: "当前日期", hint: "YYYY-MM-DD", keywords: "date today 日期 今天" },
  { id: "time", label: "当前时间", hint: "HH:mm", keywords: "time now 时间 现在" }
];

export function NoteEditor({
  note,
  index,
  miniGraph,
  mode,
  onModeChange,
  onChange,
  onSelectGraphNode,
  onExtractTags,
  onProfileSave,
  onTagsChange,
  resolveNote,
  readOnly = false,
  tagExtracting = false
}: NoteEditorProps) {
  const { t } = useLocalization();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [graphOpen, setGraphOpen] = useState(true);
  const [caret, setCaret] = useState(0);
  const [slashIndex, setSlashIndex] = useState(0);
  const [dismissedSlash, setDismissedSlash] = useState("");
  const metrics = useMemo(() => measureNoteContent(note?.content ?? ""), [note?.content]);
  const slashMatch = useMemo(
    () => mode === "edit" && !readOnly && note ? findSlashCommand(note.content, caret) : undefined,
    [caret, mode, note, readOnly]
  );
  const slashKey = slashMatch ? `${slashMatch.start}:${slashMatch.query}` : "";
  const matchingSlashCommands = useMemo(
    () => filterSlashCommands(slashMatch?.query ?? ""),
    [slashMatch?.query]
  );
  const showSlashMenu = Boolean(slashMatch && slashKey !== dismissedSlash && matchingSlashCommands.length > 0);

  if (!note) {
    return <main className="note-editor empty">{t("选择一篇笔记开始。")}</main>;
  }
  const activeNote = note;

  function updateCaret(element: HTMLTextAreaElement) {
    setCaret(element.selectionStart);
    setDismissedSlash("");
  }

  function runSlashCommand(commandId: SlashCommandId) {
    if (!slashMatch) return;
    const applied = applySlashCommand(activeNote.content, slashMatch, commandId);
    onChange(applied.content);
    setCaret(applied.selectionStart);
    setDismissedSlash("");
    setSlashIndex(0);
    const restoreSelection = () => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(applied.selectionStart, applied.selectionEnd);
    };
    if (typeof window !== "undefined" && "requestAnimationFrame" in window) {
      window.requestAnimationFrame(restoreSelection);
    } else {
      setTimeout(restoreSelection, 0);
    }
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!showSlashMenu) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSlashIndex((current) => (current + 1) % matchingSlashCommands.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setSlashIndex((current) => (current - 1 + matchingSlashCommands.length) % matchingSlashCommands.length);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      runSlashCommand(matchingSlashCommands[Math.min(slashIndex, matchingSlashCommands.length - 1)].id);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissedSlash(slashKey);
    }
  }

  return (
    <main className="note-editor" data-reading={mode === "preview" || readOnly} key={note.path}>
      <header className="note-header">
        <div className="note-heading-block">
          <h1>{note.title}</h1>
          <p>{note.path}</p>
          <div className="note-reading-metrics" aria-label={t("笔记统计")}>
            <span>{t("{count} 字", { count: metrics.words })}</span>
            <span>{t("{count} 字符", { count: metrics.characters })}</span>
            <span>{t("约 {count} 分钟阅读", { count: metrics.readingMinutes })}</span>
          </div>
        </div>
        <div className="note-view-actions">
          <button
            aria-expanded={detailsOpen}
            aria-label={detailsOpen ? t("收起资料和标签") : t("展开资料和标签")}
            className="note-view-toggle"
            onClick={() => setDetailsOpen((open) => !open)}
            title={detailsOpen ? t("收起资料和标签") : t("展开资料和标签")}
            type="button"
          >
            {detailsOpen ? <PanelTopClose size={16} /> : <PanelTopOpen size={16} />}
          </button>
          {miniGraph && onSelectGraphNode && (
            <button
              aria-expanded={graphOpen}
              aria-label={graphOpen ? t("收起关系小图") : t("展开关系小图")}
              className="note-view-toggle"
              onClick={() => setGraphOpen((open) => !open)}
              title={graphOpen ? t("收起关系小图") : t("展开关系小图")}
              type="button"
            >
              <Network size={16} />
            </button>
          )}
          <div className="segmented">
            <button disabled={readOnly} className={mode === "edit" ? "active" : ""} onClick={() => onModeChange("edit")} type="button">
              {t("编辑")}
            </button>
            <button className={mode === "preview" ? "active" : ""} onClick={() => onModeChange("preview")} type="button">
              {t("阅读")}
            </button>
          </div>
        </div>
      </header>

      <div className="note-details" hidden={!detailsOpen}>
        <ArticleProfileCard
          note={note}
          onSave={onProfileSave}
          readOnly={readOnly}
        />

        <NoteTagCloud
          extracting={tagExtracting}
          note={note}
          onExtract={onExtractTags}
          onTagsChange={onTagsChange}
          readOnly={readOnly}
        />
      </div>

      {mode === "edit" && !readOnly ? (
        <div className="markdown-editor-shell">
          <textarea
            aria-label={t("Markdown 编辑器")}
            className="markdown-input"
            onChange={(event) => {
              onChange(event.target.value);
              updateCaret(event.target);
              setSlashIndex(0);
            }}
            onClick={(event) => updateCaret(event.currentTarget)}
            onKeyDown={handleEditorKeyDown}
            onKeyUp={(event) => updateCaret(event.currentTarget)}
            onSelect={(event) => updateCaret(event.currentTarget)}
            ref={textareaRef}
            value={note.content}
          />
          {showSlashMenu ? (
            <div className="slash-command-menu" aria-label={t("斜杠命令")} role="listbox">
              <div className="slash-command-menu-title">
                <strong>{t("插入内容")}</strong>
                <span>{t("↑↓ 选择 · Enter 插入 · Esc 关闭")}</span>
              </div>
              {matchingSlashCommands.map((command, index) => (
                <button
                  aria-selected={index === slashIndex}
                  className={index === slashIndex ? "active" : ""}
                  key={command.id}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    runSlashCommand(command.id);
                  }}
                  role="option"
                  type="button"
                >
                  <span>{t(command.label)}</span>
                  <kbd>{command.hint}</kbd>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <article className="markdown-preview">
          {renderPreview({
            note, index, onSelectGraphNode, resolveNote, t,
            onToggleTask: readOnly ? undefined : (offset, checked) => {
              const { content } = note;
              if (/^\[[ xX]\]$/.test(content.slice(offset - 1, offset + 2))) {
                onChange(content.slice(0, offset) + (checked ? "x" : " ") + content.slice(offset + 1));
              }
            }
          })}
        </article>
      )}
      {graphOpen && miniGraph && onSelectGraphNode ? (
        <MiniStarGraph currentPath={note.path} graph={miniGraph} onSelect={onSelectGraphNode} />
      ) : null}
    </main>
  );
}

export function measureNoteContent(content: string): NoteReadingMetrics {
  const text = visibleNoteText(content);
  const characters = (text.match(/\S/gu) ?? []).length;
  const cjkCharacters = (
    text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) ?? []
  ).length;
  const nonCjkText = text.replace(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu,
    " "
  );
  const latinWords = (nonCjkText.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length;
  const words = cjkCharacters + latinWords;
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.ceil(cjkCharacters / 500 + latinWords / 220));
  return { words, characters, readingMinutes };
}

export function findSlashCommand(content: string, caret: number): SlashCommandMatch | undefined {
  const safeCaret = Math.max(0, Math.min(caret, content.length));
  const start = content.lastIndexOf("\n", safeCaret - 1) + 1;
  const beforeCaret = content.slice(start, safeCaret);
  const match = /^(\s*)\/([^\s/]*)$/u.exec(beforeCaret);
  if (!match || insideCodeFence(content, start)) return undefined;
  return {
    start,
    end: safeCaret,
    indent: match[1],
    query: match[2].toLowerCase()
  };
}

export function applySlashCommand(
  content: string,
  match: SlashCommandMatch,
  commandId: SlashCommandId,
  now = new Date()
): AppliedSlashCommand {
  const definition = slashInsertion(commandId, now);
  const replacement = `${match.indent}${definition.text}`;
  const nextContent = `${content.slice(0, match.start)}${replacement}${content.slice(match.end)}`;
  const selectionStart = match.start + match.indent.length + definition.selectionStart;
  const selectionEnd = match.start + match.indent.length + definition.selectionEnd;
  return { content: nextContent, selectionStart, selectionEnd };
}

function filterSlashCommands(query: string): SlashCommandDefinition[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return SLASH_COMMANDS;
  return SLASH_COMMANDS.filter((command) => (
    `${command.label} ${command.keywords} ${command.hint}`.toLowerCase().includes(normalizedQuery)
  ));
}

function slashInsertion(commandId: SlashCommandId, now: Date): {
  text: string;
  selectionStart: number;
  selectionEnd: number;
} {
  const date = [
    String(now.getFullYear()).padStart(4, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0")
  ].join("-");
  const time = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const insertions: Record<SlashCommandId, { text: string; selectionStart: number; selectionEnd: number }> = {
    "heading-1": { text: "# ", selectionStart: 2, selectionEnd: 2 },
    "heading-2": { text: "## ", selectionStart: 3, selectionEnd: 3 },
    "heading-3": { text: "### ", selectionStart: 4, selectionEnd: 4 },
    "bullet-list": { text: "- ", selectionStart: 2, selectionEnd: 2 },
    task: { text: "- [ ] ", selectionStart: 6, selectionEnd: 6 },
    quote: { text: "> ", selectionStart: 2, selectionEnd: 2 },
    "code-block": { text: "```\n\n```", selectionStart: 4, selectionEnd: 4 },
    wikilink: { text: "[[]]", selectionStart: 2, selectionEnd: 2 },
    "horizontal-rule": { text: "---", selectionStart: 3, selectionEnd: 3 },
    date: { text: date, selectionStart: date.length, selectionEnd: date.length },
    time: { text: time, selectionStart: time.length, selectionEnd: time.length }
  };
  return insertions[commandId];
}

function visibleNoteText(content: string): string {
  const withoutFrontmatter = content.slice(markdownBodyStart(content));
  return withoutFrontmatter
    .replace(/!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/gu, (_raw, target: string, alias?: string) => alias?.trim() || target)
    .replace(/!\[([^\]]*)\]\([^)]+\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/```[\w-]*\r?\n?/gu, "")
    .replace(/^\s{0,3}(?:#{1,6}|>|[-+*]|\d+[.)])\s+/gmu, "")
    .replace(/^\s*[-+*]\s+\[[ xX]\]\s+/gmu, "")
    .replace(/[*_~`]/gu, "")
    .replace(/<[^>]+>/gu, " ")
    .trim();
}

function renderPreview(options: InlinePreviewOptions & { note: ParsedNote }) {
  const { note } = options;
  const indexed = options.index && getNote(options.index, note.path);
  const links = noteLinkSpans(indexed?.content === note.content ? indexed : note);
  const { blocks, definitions, footnotes } = parseMarkdownPreview(note.content, links);
  const nodes = renderBlocks(blocks, { ...options, footnotes });
  if (footnotes.size === 0) return nodes;
  nodes.push(
    <section className="markdown-footnotes" key="footnotes">
      <h2>{options.t?.("脚注") ?? "脚注"}</h2>
      <ol>
        {[...definitions].map(([id, parts]) => (
          <li id={`footnote-${safeFootnoteId(id)}`} key={id}>
            {parts.map((part, index) => (
              <span data-source-line={part.number} key={part.start}>
                {index > 0 ? " " : null}
                {renderInlineMarkdownNodes(part, options)}
              </span>
            ))}
            <button
              aria-label={options.t?.("返回脚注引用") ?? "返回脚注引用"}
              onClick={() => document.querySelector<HTMLElement>(`[data-footnote-ref="${safeFootnoteId(id)}"]`)?.scrollIntoView({ block: "center" })}
              type="button"
            >
              ↩
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
  return nodes;
}

export function collectFootnotes(content: string): Map<string, string> {
  return parseMarkdownPreview(content).footnotes;
}

export function renderInlineMarkdownText(text: string): string {
  return text.replace(/!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/g, (_raw, target: string, alias?: string) => {
    return alias?.trim() || target;
  });
}
