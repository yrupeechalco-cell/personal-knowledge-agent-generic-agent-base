import { useLayoutEffect, useRef, type RefObject } from "react";

interface Option {
  label: string;
  detail: string;
}

// Mirror wrapping and font metrics without changing the textarea or its undo history.
function caretOffset(input: HTMLTextAreaElement) {
  const mirror = document.createElement("div");
  const style = getComputedStyle(input);
  Object.assign(mirror.style, {
    position: "absolute", visibility: "hidden", pointerEvents: "none", top: "0px", left: "0px",
    font: style.font, lineHeight: style.lineHeight, tabSize: style.tabSize,
    letterSpacing: style.letterSpacing, padding: style.padding, boxSizing: "border-box",
    width: input.clientWidth + "px", whiteSpace: "pre-wrap", overflowWrap: "break-word",
    textIndent: style.textIndent, direction: style.direction
  });
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.append(input.value.slice(0, input.selectionStart), marker);
  input.after(mirror);
  const offset = { x: marker.offsetLeft, y: marker.offsetTop, height: parseFloat(style.lineHeight) || 22 };
  mirror.remove();
  return offset;
}

export function EditorCompletionMenu({ inputRef, caret, id, label, options, active, onSelect, links }: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  caret: number;
  id: string;
  label: string;
  options: Option[];
  active: number;
  onSelect(index: number): void;
  links: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const input = inputRef.current;
    const menu = list.current;
    if (!input || !menu) return;
    let cursor = caretOffset(input);
    function position() {
      if (!menu || !input) return;
      const y = cursor.y - input.scrollTop;
      const spaceBelow = input.clientHeight - y - cursor.height - 6;
      const above = spaceBelow < Math.min(220, menu.scrollHeight) && y > spaceBelow;
      const height = Math.max(74, Math.min(310, (above ? y - 4 : spaceBelow) - 5));
      menu.style.maxHeight = height + "px";
      const top = above ? y - menu.offsetHeight - 5 : y + cursor.height + 5;
      menu.style.top = Math.max(2, Math.min(top, input.clientHeight - menu.offsetHeight - 2)) + "px";
      menu.style.left = Math.max(4, Math.min(cursor.x, input.clientWidth - menu.offsetWidth - 5)) + "px";
    }
    position();
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      cursor = caretOffset(input);
      position();
    }) : null;
    resize?.observe(input);
    input.addEventListener("scroll", position);
    return () => {
      resize?.disconnect();
      input.removeEventListener("scroll", position);
    };
  }, [inputRef, caret, options.length, links]);

  useLayoutEffect(() => {
    const menu = list.current;
    const item = menu?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!menu || !item) return;
    if (!active) menu.scrollTop = 0;
    else if (item.offsetTop < menu.scrollTop) menu.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = item.offsetTop + item.offsetHeight - menu.clientHeight;
    }
  }, [active, caret, options.length]);

  return (
    <div id={id} className="slash-command-menu" aria-label={label} ref={list} role="listbox">
      {options.map((option, i) => (
        <button
          aria-selected={i === active}
          className={i === active ? "active" : ""}
          id={id + "-" + i}
          key={i}
          title={option.detail}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            onSelect(i);
          }}
          onClick={(event) => { if (!event.detail) onSelect(i); }}
          role="option"
          tabIndex={-1}
          type="button"
        >
          <span>{option.label}</span>
          {links ? <small>{option.detail}</small> : <kbd>{option.detail}</kbd>}
        </button>
      ))}
    </div>
  );
}
