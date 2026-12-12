import { useMemo, useState } from "react";
import { useLocalization } from "./localization";

interface Changes {
  before?: string;
  after?: string;
}

interface Block {
  at: number;
  removed: string[];
  added: string[];
}

// Strip common ends first. Bound the alignment table even for unrelated books;
// past the limit show the complete replaced region instead of guessing matches.
function compareLines({ before, after }: Changes) {
  const old = before ? before.split(/\r\n?|\n/) : [];
  const next = after ? after.split(/\r\n?|\n/) : [];
  let first = 0;
  let end = old.length;
  let last = next.length;
  while (first < end && first < last && old[first] === next[first]) first++;
  while (end > first && last > first && old[end - 1] === next[last - 1]) { end--; last--; }
  const rows = end - first;
  const columns = last - first;
  const blocks: Block[] = [];
  const large = rows * columns > 240_000;
  if (!rows || !columns || large) {
    if (rows || columns) blocks.push({ at: first, removed: old.slice(first, end), added: next.slice(first, last) });
    return { blocks, large };
  }

  const width = columns + 1;
  const lengths = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      const k = i * width + j;
      lengths[k] = old[first + i] === next[first + j]
        ? lengths[k + width + 1] + 1 : Math.max(lengths[k + 1], lengths[k + width]);
    }
  }
  let block: Block | undefined;
  let i = 0;
  let j = 0;
  while (i < rows || j < columns) {
    if (i < rows && j < columns && old[first + i] === next[first + j]) {
      block = undefined;
      i++;
      j++;
      continue;
    }
    if (!block) {
      block = { at: first + i, removed: [], added: [] };
      blocks.push(block);
    }
    const k = i * width + j;
    if (j === columns || (i < rows && lengths[k + width] >= lengths[k + 1])) {
      block.removed.push(old[first + i++]);
    } else {
      block.added.push(next[first + j++]);
    }
  }
  return { blocks, large };
}

export function ChangePreview({ before, after }: Changes) {
  const { t } = useLocalization();
  const [expanded, setExpanded] = useState(false);
  const { blocks, large } = useMemo(() => compareLines({ before, after }), [before, after]);
  if (!blocks.length) {
    return <pre>{t((before ?? "") === (after ?? "") ? "无文本差异" : "仅换行格式变化")}</pre>;
  }
  const count = blocks.reduce((sum, block) => sum + block.removed.length + block.added.length, 0);
  let left = expanded ? Infinity : 12;
  let budget = expanded ? Infinity : 2400;
  let more = count > left;
  const parts = [];
  for (const { at, removed, added } of blocks) {
    if (left <= 0 || budget <= 0) { more = true; break; }
    parts.push(<span key={at} className="change-location">{t("第 {line} 行", { line: at + 1 })}{"\n"}</span>);
    for (const lines of [removed, added]) {
      if (!lines.length) continue;
      const plus = lines === added;
      let chunk = "";
      for (const line of lines) {
        if (left <= 0 || budget <= 0) { more = true; break; }
        if (line.length > budget) more = true;
        chunk += (plus ? "+ " : "- ") + line.slice(0, budget) + (line.length > budget ? "..." : "") + "\n";
        budget -= line.length;
        left--;
      }
      parts.push(<span key={String(at) + (plus ? "a" : "d")} className={plus ? "change-add" : "change-remove"}>{chunk}</span>);
    }
  }
  return (
    <div className="change-preview">
      {large ? <small>{t("大段替换，按区段显示")}</small> : null}
      <pre tabIndex={0}>{parts}</pre>
      {more || expanded ? (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t("收起差异") : t("查看全部差异（{count} 行）", { count })}
        </button>
      ) : null}
    </div>
  );
}
