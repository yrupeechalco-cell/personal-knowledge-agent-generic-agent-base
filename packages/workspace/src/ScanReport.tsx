import type { SafetyManifest } from "@knowledge-agent/core";
import { useLocalization } from "@knowledge-agent/ui";
import { ChevronLeft, ChevronRight, Search, ShieldCheck, X } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import "./scanReport.css";

const PAGE_SIZE = 50;

export function ScanReport({ manifest, onClose }: { manifest: SafetyManifest; onClose(): void }) {
  const { t, runtime } = useLocalization();
  const ref = useRef<HTMLDialogElement>(null);
  const [excluded, setExcluded] = useState(manifest.excluded.length > 0);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const needle = useDeferredValue(query.trim().toLowerCase());
  const items = excluded ? manifest.excluded : manifest.allowed;
  const unreadable = t("文件无法读取或不是有效的 UTF-8 文本");
  const rows = useMemo(() => {
    if (!needle) return items;
    return items.filter(({ path, reason }) => path.toLowerCase().includes(needle)
      || (excluded && (reason === "unreadable" ? unreadable : runtime(reason ?? "")).toLowerCase().includes(needle)));
  }, [items, needle, excluded, unreadable, runtime]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(pages - 1, page);
  const visible = rows.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    dialog.querySelector("input")?.focus();
    return () => dialog.close?.();
  }, []);
  const label = t("文件清单");
  return (
    <dialog aria-label={label} ref={ref}
      className={Math.max(manifest.allowed.length, manifest.excluded.length) < 7 ? "scan-report compact" : "scan-report"}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        if (event.target !== ref.current) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}>
      <header>
        <ShieldCheck size={18} /><h2>{label}</h2>
        <button className="icon-button" aria-label={t("关闭")} title={t("关闭")} type="button" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="scan-tools">
        <div>
          {[true, false].map((group) => (
            <button type="button" key={String(group)} aria-pressed={excluded === group}
              onClick={() => { setExcluded(group); setQuery(""); setPage(0); }}>
              {group ? t("排除 {count}", { count: manifest.excluded.length }) : t("允许 {count}", { count: manifest.allowed.length })}
            </button>
          ))}
        </div>
        <label>
          <Search size={14} />
          <input type="search" aria-label={t("筛选路径或原因")} placeholder={t("筛选路径或原因")}
            value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} />
        </label>
      </div>
      <ul tabIndex={0} key={String(excluded) + current + needle}>
        {visible.map(({ path, reason }, i) => (
          <li key={path + ":" + i}>
            <bdi>{path}</bdi>
            {excluded && <span>{reason === "unreadable" ? unreadable : runtime(reason ?? "")}</span>}
          </li>
        ))}
        {!visible.length && <li>{t("没有符合条件的路径")}</li>}
      </ul>
      <footer>
        <span aria-live="polite">{rows.length === 1 ? t("共 1 项") : t("共 {count} 项", { count: rows.length })}</span>
        {pages > 1 && <>
          <button className="icon-button" aria-label={t("上一页")} title={t("上一页")} disabled={!current}
            type="button" onClick={() => setPage(current - 1)}><ChevronLeft size={15} /></button>
          <span>{current + 1} / {pages}</span>
          <button className="icon-button" aria-label={t("下一页")} title={t("下一页")} disabled={current + 1 >= pages}
            type="button" onClick={() => setPage(current + 1)}><ChevronRight size={15} /></button>
        </>}
      </footer>
    </dialog>
  );
}
