import {
  useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type ReactNode, type Ref, type RefObject
} from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, X } from "lucide-react";
import { useLocalization } from "./localization";
import { markdownBodyStart } from "./markdownPreview";
import "./NoteEditorFind.css";

type EditorRef = RefObject<HTMLTextAreaElement | null>;

interface FindProps {
  ref: Ref<{ open(): void }>;
  editorRef: EditorRef;
  composing: boolean;
  value: string;
  onReplace(start: number, end: number, text: string): void;
  children: ReactNode;
}

function matches(value: string, query: string) {
  const starts: number[] = [];
  if (!query) return starts;
  let at = value.indexOf(query, markdownBodyStart(value));
  while (at !== -1) {
    starts.push(at);
    at = value.indexOf(query, at + query.length);
  }
  return starts;
}

export function NoteEditorFind({ ref, editorRef, composing, value, onReplace, children }: FindProps) {
  const en = useLocalization().locale === "en";
  const find = useRef<HTMLInputElement>(null);
  const replace = useRef<HTMLInputElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const ime = useRef(false);
  const [bar, setBar] = useState<{ replace: boolean } | null>(null);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [anchor, setAnchor] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const starts = useMemo(() => matches(value, query), [value, query]);
  const count = starts.length;
  const index = Math.max(0, starts.findIndex((pos) => pos >= anchor));
  const start = starts[index];

  function open(showReplace: boolean) {
    const editor = editorRef.current;
    if (!editor || composing) return;
    if (!bar || document.activeElement === editor) {
      const { selectionStart: from, selectionEnd: to } = editor;
      const text = value.slice(from, to);
      if (text && !text.includes("\n") && from >= markdownBodyStart(value)) setQuery(text);
      setAnchor(from);
    }
    setBar({ replace: showReplace });
  }

  useImperativeHandle(ref, () => ({ open: () => open(false) }));
  useLayoutEffect(() => {
    if (!bar) return;
    const input = bar.replace && find.current?.value ? replace.current : find.current;
    input?.focus();
    input?.select();
  }, [bar]);
  useLayoutEffect(() => setConfirming(false), [bar, value, query, replacement]);
  useLayoutEffect(() => {
    const input = editorRef.current;
    const layer = mirror.current;
    if (!input || !layer) return;
    // Let manual edits move the search anchor without selecting over the caret.
    if (document.activeElement !== input) input.setSelectionRange(start, start + query.length);
    const selected = input.selectionStart === start && input.selectionEnd === start + query.length;
    return syncHighlight(input, layer, selected);
  }, [editorRef, bar, start, query, value]);

  function close() {
    setBar(null);
    setQuery("");
    setReplacement("");
    editorRef.current?.focus({ preventScroll: true });
  }

  function move(step: number) {
    if (!count) return;
    const next = starts[(index + step + count) % count];
    setAnchor(next);
    editorRef.current?.setSelectionRange(next, next + query.length);
  }

  function apply(all: boolean) {
    if (!count || query === replacement || ime.current || composing) return;
    const from = all ? starts[0] : start;
    const to = (all ? starts[count - 1] : start) + query.length;
    const text = all ? value.slice(from, to).replaceAll(query, () => replacement) : replacement;
    onReplace(from, to, text);
    setAnchor(from + text.length);
    setConfirming(false);
    // Keep bulk edits focused in the draft so native Undo targets the textarea.
    if (!all) replace.current?.focus({ preventScroll: true });
  }

  function keyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || composing || ime.current ||
      event.nativeEvent.isComposing || event.keyCode === 229) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (event.shiftKey || (key !== "f" && key !== "h")) return;
      open(key === "h");
    } else if (!bar) return;
    else if (key === "escape") {
      if (confirming) setConfirming(false);
      else close();
    } else if (key === "f3" || (key === "enter" && event.target === find.current)) {
      move(event.shiftKey ? -1 : 1);
    } else if (key === "enter" && event.target === replace.current && !event.shiftKey) {
      apply(false);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  const searchLabel = en ? "Find in body" : "查找正文";
  const replaceLabel = en ? "Replace with" : "替换为";
  const toggle = bar?.replace ? (en ? "Hide replace" : "收起替换") : (en ? "Show replace" : "展开替换");
  const prev = en ? "Previous" : "上一个";
  const next = en ? "Next" : "下一个";
  const dismiss = en ? "Close find" : "关闭查找";
  const disabled = !count || query === replacement;

  return (
    <>
      {bar && (
        <div className="note-editor-find" role="search" aria-label={en ? "Find in note" : "文内查找"}
          onKeyDown={keyDown} onCompositionStart={() => { ime.current = true; }}
          onCompositionEnd={() => { ime.current = false; }}>
          <div>
            <button type="button" aria-expanded={bar.replace} aria-label={toggle} title={toggle + " (Ctrl+H)"}
              onClick={() => setBar({ replace: !bar.replace })}>
              {bar.replace ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </button>
            <input ref={find} aria-label={searchLabel} placeholder={searchLabel} spellCheck={false}
              value={query} onChange={(event) => setQuery(event.target.value)} />
            <span role="status">{count ? index + 1 : 0} / {count}</span>
            <button type="button" disabled={!count} aria-label={prev} title={prev + " (Shift+Enter)"}
              onClick={() => move(-1)}><ArrowUp size={16} /></button>
            <button type="button" disabled={!count} aria-label={next} title={next + " (Enter)"}
              onClick={() => move(1)}><ArrowDown size={16} /></button>
            <button type="button" aria-label={dismiss} title={dismiss + " (Esc)"} onClick={close}><X size={16} /></button>
          </div>
          {bar.replace && (
            <div>
              <input ref={replace} aria-label={replaceLabel} placeholder={replaceLabel} spellCheck={false}
                value={replacement} onChange={(event) => setReplacement(event.target.value)} />
              {confirming ? (
                <>
                  <button type="button" onClick={() => setConfirming(false)}>{en ? "Cancel" : "取消"}</button>
                  <button type="button" onClick={() => apply(true)}>
                    {en ? "Confirm replace (" + count + ")" : "确认替换 " + count + " 处"}
                  </button>
                </>
              ) : (
                <>
                  <button type="button" disabled={disabled} onClick={() => apply(false)}>{en ? "Replace" : "替换"}</button>
                  <button type="button" disabled={disabled} onClick={() => setConfirming(true)}>
                    {en ? "Replace all" : "全部替换"}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
      <div className="markdown-editor-shell" onKeyDown={keyDown} onSelect={() => {
        const input = editorRef.current;
        if (bar && input && document.activeElement === input) setAnchor(input.selectionStart);
      }}>
        {children}
        {bar && count > 0 && (
          <div className="note-editor-find-highlight" aria-hidden="true" inert ref={mirror}>
            {value.slice(0, start)}<mark>{query}</mark>{value.slice(start + query.length)}{"\u200b"}
          </div>
        )}
      </div>
    </>
  );
}

// Browsers hide a textarea's native selection when the find field has focus.
// Mirror the wrapping so the active match stays visible, even on long lines.
function syncHighlight(input: HTMLTextAreaElement, layer: HTMLDivElement, reveal: boolean) {
  const mark = layer.querySelector("mark")!;
  function scroll() {
    layer.scrollTop = input.scrollTop;
    layer.scrollLeft = input.scrollLeft;
  }
  function layout() {
    const style = getComputedStyle(input);
    Object.assign(layer.style, {
      width: input.clientWidth + "px", height: input.clientHeight + "px", padding: style.padding,
      font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
      tabSize: style.tabSize, textIndent: style.textIndent, direction: style.direction
    });
    if (reveal && (mark.offsetTop < input.scrollTop ||
      mark.offsetTop + mark.offsetHeight > input.scrollTop + input.clientHeight)) {
      input.scrollTop = Math.max(0, mark.offsetTop - input.clientHeight / 3);
    }
    scroll();
  }
  layout();
  const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(layout) : null;
  resize?.observe(input);
  input.addEventListener("scroll", scroll);
  return () => {
    resize?.disconnect();
    input.removeEventListener("scroll", scroll);
  };
}
