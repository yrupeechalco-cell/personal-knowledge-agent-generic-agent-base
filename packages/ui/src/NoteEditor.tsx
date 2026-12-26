import {
  getNote,
  noteLinkSpans,
  notePreviewLinkSpans,
  type EditableArticleProfile,
  type NoteGraph,
  type ParsedNote,
  type VaultIndex
} from "@knowledge-agent/core";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent
} from "react";
import { Network, PanelTopClose, PanelTopOpen, Search } from "lucide-react";
import { MiniStarGraph } from "./MiniStarGraph";
import { NoteTagCloud, type NoteTagCloudProps } from "./NoteTagCloud";
import { ArticleProfileCard } from "./ArticleProfileCard";
import { useLocalization } from "./localization";
import { EditorCompletionMenu } from "./EditorCompletionMenu";
import { NoteEditorFind } from "./NoteEditorFind";
import { noteLinkCompletion } from "./noteLinkCompletion";
import { editorLineContext, markdownEnter } from "./noteEditorEnter";
import { editorText, lineEndingAt, restoreEditorText, type LineEndingHistory } from "./noteEditorText";
import {
  markdownBodyStart,
  parseMarkdownPreview
} from "./markdownPreview";
import { renderBlocks, renderInlineMarkdownNodes, safeFootnoteId, type InlinePreviewOptions } from "./MarkdownBlocks";

export interface NotePosition {
  readingTop?: number;
  editing?: {
    top: number;
    scroll: number;
    start: number;
    end: number;
    direction: HTMLTextAreaElement["selectionDirection"];
  };
}

export interface NoteEditorProps {
  positions?: Map<string, NotePosition>;
  readVaultImage?: InlinePreviewOptions["readVaultImage"];
  imageScope?: number;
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
  positions,
  readVaultImage,
  imageScope,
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
  const { t, locale } = useLocalization();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const findRef = useRef<{ open(): void }>(null);
  const findLabel = locale === "en" ? "Find in note" : "文内查找";
  const replacingAcrossLines = useRef(false);
  const lineEndings = useRef(new WeakMap<HTMLTextAreaElement, LineEndingHistory>());
  const viewerRef = useRef<HTMLElement>(null);
  const panelMode = mode === "edit" && !readOnly ? "edit" : "preview";
  const [details, setDetails] = useState({ edit: false, preview: true });
  const detailsOpen = details[panelMode];
  const [graphOpen, setGraphOpen] = useState(true);
  const [caret, setCaret] = useState(-1);
  const [composing, setComposing] = useState(false);
  const menuId = useId();
  const [choiceIndex, setChoiceIndex] = useState(0);
  const [dismissed, setDismissed] = useState("");
  const metrics = useMemo(() => measureNoteContent(note?.content ?? ""), [note?.content]);
  const value = useMemo(
    () => mode === "edit" && !readOnly && note ? editorText(note.content) : "",
    [mode, note?.content, readOnly]
  );
  const slashMatch = useMemo(
    () => !composing && caret >= 0 ? findSlashCommand(value, caret) : undefined,
    [caret, composing, value]
  );
  const linkMatch = useMemo(
    () => index && note && !composing && caret >= 0 && !slashMatch
      ? noteLinkCompletion(value, caret, note.path, index) : undefined,
    [value, index, note?.path, composing, caret, slashMatch]
  );
  const matchingSlashCommands = useMemo(
    () => filterSlashCommands(slashMatch?.query ?? ""),
    [slashMatch?.query]
  );
  const menuKey = slashMatch ? "slash:" + slashMatch.start + ":" + slashMatch.query
    : linkMatch ? "link:" + linkMatch.start + ":" + caret : "";
  const options = linkMatch?.choices ?? (slashMatch
    ? matchingSlashCommands.map((command) => ({ label: t(command.label), detail: command.hint }))
    : []);
  const showMenu = Boolean(menuKey && menuKey !== dismissed && options.length);
  const selected = Math.min(choiceIndex, options.length - 1);

  // Ref detachment runs before the browser drops the old layout. Reading
  // scrollTop later in a parent effect cleanup returns zero in Chromium.
  const attachArticle = useCallback((article: HTMLElement | null) => {
    if (!article || !note || !positions) return;
    const path = note.path;
    return () => {
      const position = positions.get(path) ?? {};
      position.readingTop = article.parentElement?.scrollTop ?? 0;
      positions.set(path, position);
    };
  }, [note?.path, positions]);
  const attachEditor = useCallback((input: HTMLTextAreaElement | null) => {
    textareaRef.current = input;
    if (!input || !note || !positions) return;
    const path = note.path;
    return () => {
      const position = positions.get(path) ?? {};
      position.editing = {
        top: input.closest(".note-editor")?.scrollTop ?? 0, scroll: input.scrollTop,
        start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection
      };
      positions.set(path, position);
      textareaRef.current = null;
    };
  }, [note?.path, positions]);

  // Restore only DOM offsets. Explicit line navigation runs after this layout pass.
  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    const input = textareaRef.current;
    if (!viewer || !note) return;
    const path = note.path;
    const saved = positions?.get(path);
    setCaret(-1);
    setComposing(false);
    setDismissed("");
    if (input) {
      const active = document.activeElement;
      if (!active || active === document.body || viewer.contains(active)) input.focus({ preventScroll: true });
      const edit = saved?.editing;
      input.setSelectionRange(edit?.start ?? 0, edit?.end ?? 0, edit?.direction);
      input.scrollTop = edit?.scroll ?? 0;
      viewer.scrollTop = edit?.top ?? 0;
    } else {
      viewer.scrollTop = saved?.readingTop ?? 0;
    }
  }, [note?.path, panelMode, positions]);

  if (!note) {
    return <main className="note-editor empty">{t("选择一篇笔记开始。")}</main>;
  }
  const activeNote = note;

  function updateCaret(element: HTMLTextAreaElement) {
    const position = element.selectionStart === element.selectionEnd ? element.selectionStart : -1;
    if (position !== caret) {
      setDismissed("");
      setChoiceIndex(0);
    }
    setCaret(position);
  }

  function handleEditorChange(element: HTMLTextAreaElement, inputType = "") {
    const { content, history } = restoreEditorText(
      activeNote.content, value, element.value, element.selectionStart, inputType, lineEndings.current.get(element)
    );
    if (history) lineEndings.current.set(element, history);
    // A single bulk insertion spans unchanged lines. Keep their individual
    // separators while still recording the edit in the normal undo history.
    if (replacingAcrossLines.current && activeNote.content.includes("\r")) {
      const endings = activeNote.content.match(/\r\n?|\n/g)!;
      let i = 0;
      onChange(content.replace(/\r\n?|\n/g, () => endings[i++]));
    } else onChange(content);
    updateCaret(element);
    setDismissed("");
    setChoiceIndex(0);
  }

  function replaceText(element: HTMLTextAreaElement, start: number, end: number, text: string, offset = text.length) {
    element.focus();
    element.setSelectionRange(start, end);
    // Native insertion emits input and participates in the textarea's undo stack.
    const inserted = element.ownerDocument.execCommand?.(text ? "insertText" : "delete", false, text);
    if (!inserted) {
      element.setRangeText(text, start, end, "end");
      handleEditorChange(element);
    }
    element.setSelectionRange(start + offset, start + offset);
    updateCaret(element);
  }

  function replaceMatch(start: number, end: number, text: string) {
    const editor = textareaRef.current;
    if (!editor || editor.value !== value || composing || panelMode !== "edit") return;
    replacingAcrossLines.current = text.includes("\n");
    try {
      replaceText(editor, start, end, text);
    } finally {
      replacingAcrossLines.current = false;
    }
  }

  function handleLeadingBom(event: SyntheticEvent<HTMLTextAreaElement>, data: string) {
    const element = event.currentTarget;
    if (!data?.startsWith("\uFEFF") || element.selectionStart !== 0 || composing) return;
    // Removing a pasted BOM after input would rewrite the DOM value and break undo.
    event.preventDefault();
    const text = editorText(data);
    const end = element.selectionEnd;
    if (!text && !end) return;
    const insert = () => {
      if (textareaRef.current === element && element.value === value) replaceText(element, 0, end, text);
    };
    if (event.type === "beforeinput") setTimeout(insert, 0);
    else insert();
  }

  function runSlashCommand(commandId: SlashCommandId) {
    const element = textareaRef.current;
    if (!element || !slashMatch || element.selectionStart !== slashMatch.end || element.selectionEnd !== slashMatch.end) return;
    const insertion = slashInsertion(commandId, new Date());
    replaceText(element, slashMatch.start + slashMatch.indent.length, slashMatch.end, insertion.text, insertion.selectionStart);
  }

  function acceptCompletion(i: number) {
    const field = textareaRef.current;
    if (!field || field.selectionStart !== caret || field.selectionEnd !== caret || field.value !== value) return;
    if (linkMatch) {
      const choice = linkMatch.choices[i];
      if (choice) replaceText(field, linkMatch.start, linkMatch.end, choice.text);
    } else if (matchingSlashCommands[i]) runSlashCommand(matchingSlashCommands[i].id);
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const element = event.currentTarget;
    if (event.defaultPrevented || composing || event.nativeEvent.isComposing || event.keyCode === 229 ||
      event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || element.selectionStart !== element.selectionEnd) return;
    if (!showMenu || caret !== element.selectionStart) {
      if (event.key !== "Enter") return;
      const edit = markdownEnter(value, element.selectionStart);
      if (edit) {
        event.preventDefault();
        replaceText(element, edit.start, element.selectionStart, edit.text);
      }
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setChoiceIndex((selected + 1) % options.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setChoiceIndex((selected - 1 + options.length) % options.length);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      acceptCompletion(selected);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setDismissed(menuKey);
    }
  }

  return (
    <main className="note-editor" data-reading={panelMode === "preview"} key={note.path} ref={viewerRef}>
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
          {panelMode === "edit" && (
            <button aria-label={findLabel} className="note-view-toggle" onClick={() => findRef.current?.open()}
              title={findLabel + " (Ctrl+F)"} type="button">
              <Search size={16} />
            </button>
          )}
          <button
            aria-expanded={detailsOpen}
            aria-label={detailsOpen ? t("收起资料和标签") : t("展开资料和标签")}
            className="note-view-toggle"
            onClick={() => setDetails((prev) => ({ ...prev, [panelMode]: !prev[panelMode] }))}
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
        <NoteEditorFind ref={findRef} editorRef={textareaRef} composing={composing} value={value} onReplace={replaceMatch}>
          <textarea
            aria-label={t("Markdown 编辑器")}
            aria-controls={showMenu ? menuId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={showMenu ? menuId + "-" + selected : undefined}
            onBlur={() => setCaret(-1)}
            className="markdown-input"
            onBeforeInput={(event) => handleLeadingBom(event, event.data)}
            onChange={(event) => handleEditorChange(event.currentTarget, (event.nativeEvent as InputEvent).inputType)}
            onClick={(event) => updateCaret(event.currentTarget)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={handleEditorKeyDown}
            onKeyUp={(event) => updateCaret(event.currentTarget)}
            onPaste={(event) => handleLeadingBom(event, event.clipboardData.getData("text/plain"))}
            onSelect={(event) => updateCaret(event.currentTarget)}
            ref={attachEditor}
            value={value}
          />
          {showMenu ? (
            <EditorCompletionMenu
              inputRef={textareaRef}
              id={menuId}
              label={linkMatch ? t("笔记链接") : t("斜杠命令")}
              active={selected}
              options={options}
              caret={caret}
              links={Boolean(linkMatch)}
              onSelect={acceptCompletion}
            />
          ) : null}
        </NoteEditorFind>
      ) : (
        <article className="markdown-preview" ref={attachArticle} key={imageScope}>
          {renderPreview({
            note, index, onSelectGraphNode, resolveNote, t, readVaultImage,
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
  const start = Math.max(content.startsWith("\uFEFF") ? 1 : 0, content.lastIndexOf("\n", safeCaret - 1) + 1);
  const beforeCaret = content.slice(start, safeCaret);
  const match = /^( {0,3})\/([^\s/]*)$/u.exec(beforeCaret);
  if (!match || !editorLineContext(content, start, match[1])) return undefined;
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
  const definition = slashInsertion(commandId, now, lineEndingAt(content, match.start));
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

function slashInsertion(commandId: SlashCommandId, now: Date, newline = "\n"): {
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
    "code-block": {
      text: "```" + newline + newline + "```",
      selectionStart: 3 + newline.length,
      selectionEnd: 3 + newline.length
    },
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
  const source = indexed?.content === note.content ? indexed : note;
  const links = options.readVaultImage ? notePreviewLinkSpans(source) : noteLinkSpans(source);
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
