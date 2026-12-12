import { ChangePreview, useLocalization } from "@knowledge-agent/ui";
import { ArrowRight, FileSymlink, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { ReviewedMove } from "./movePlan";
import "./moveReview.css";

interface MoveReviewProps {
  plan: ReviewedMove;
  busy: boolean;
  onCancel(): void;
  onConfirm(): void;
}

export function MoveReview({ plan, busy, onCancel, onConfirm }: MoveReviewProps) {
  const { t } = useLocalization();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  const title = t("检查移动与引用");
  return (
    <dialog
      aria-label={title}
      className="move-review"
      onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
      ref={ref}
    >
      <header>
        <FileSymlink size={18} />
        <h2>{title}</h2>
        <button disabled={busy} aria-label={t("关闭")} onClick={onCancel} type="button"><X size={16} /></button>
      </header>
      <div className="move-review-body">
        <h3>{t("移动 {count} 篇文档", { count: plan.moves.length })}</h3>
        <ul>
          {plan.moves.map(({ from, to }) => (
            <li key={from}><span>{from}</span><ArrowRight aria-hidden="true" size={14} /><strong>{to}</strong></li>
          ))}
        </ul>
        {plan.edits.length > 0 && <h3>{t("同步更新 {count} 篇文档中的引用", { count: plan.edits.length })}</h3>}
        {plan.edits.map((edit) => (
          <section key={edit.path}>
            <strong>{edit.path}</strong>
            <ChangePreview after={edit.after} before={edit.before} />
          </section>
        ))}
      </div>
      <footer>
        <button disabled={busy} onClick={onCancel} type="button">{t("取消")}</button>
        <button className="move-confirm" disabled={busy} onClick={onConfirm} type="button">
          {busy ? t("正在移动…") : plan.edits.length ? t("移动并更新引用") : t("确认移动")}
        </button>
      </footer>
    </dialog>
  );
}
