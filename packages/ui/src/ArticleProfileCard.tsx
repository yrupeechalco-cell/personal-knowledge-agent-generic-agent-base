import {
  articleProfileFromNote,
  type ArticleProfileField,
  type EditableArticleProfile,
  type ParsedNote
} from "@knowledge-agent/core";
import {
  CalendarDays,
  CalendarPlus,
  Check,
  FileText,
  FolderTree,
  Link2,
  PencilLine,
  Tags,
  UserRound,
  X
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useLocalization } from "./localization";

export interface ArticleProfileCardProps {
  note: ParsedNote;
  readOnly?: boolean;
  onSave?(profile: EditableArticleProfile): void;
}

type ProfileEdits = Partial<Record<ArticleProfileField, { original: string; value: string }>>;

const PROFILE_FIELDS: Array<{
  field: ArticleProfileField;
  label: string;
  placeholder: string;
  icon: ReactNode;
}> = [
  { field: "documentType", label: "文档类型", placeholder: "论文、文章、书籍、摘录、笔记…", icon: <FileText /> },
  { field: "category", label: "资料分类", placeholder: "领域 / 主题 / 项目", icon: <FolderTree /> },
  { field: "source", label: "来源", placeholder: "网址、书名、机构或采集渠道", icon: <Link2 /> },
  { field: "author", label: "作者", placeholder: "作者、机构或整理者", icon: <UserRound /> },
  { field: "created", label: "录入日期", placeholder: "YYYY-MM-DD", icon: <CalendarPlus /> },
  { field: "published", label: "发布日期", placeholder: "YYYY-MM-DD", icon: <CalendarDays /> }
];

const ALL_FIELDS = [{ field: "summary", label: "一句话简介" }, ...PROFILE_FIELDS] as const;

export function ArticleProfileCard({ note, readOnly, onSave }: ArticleProfileCardProps) {
  const save = readOnly ? undefined : onSave;
  return <ProfileSession key={`${note.path}:${Boolean(save)}`} note={note} onSave={save} />;
}

function ProfileSession({ note, onSave }: ArticleProfileCardProps) {
  const { t } = useLocalization();
  const { keywords, ...profile } = useMemo(() => articleProfileFromNote(note), [note]);
  const [edits, setEdits] = useState<ProfileEdits | null>(null);
  const editing = edits !== null;
  const formId = useId();
  const counterId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const fallbackSummary = note.excerpt || t("尚未填写一句话简介。");

  // Only overlay local changes. Untouched fields must follow same-note updates.
  const draft = { ...profile };
  const merged = { ...profile };
  const conflicts: string[] = [];
  let rebased: ProfileEdits | undefined;
  let changed = false;
  for (const { field, label } of ALL_FIELDS) {
    const edit = edits?.[field];
    if (!edit) continue;
    const value = edit.value.trim();
    const updated = profile[field] !== edit.original;
    // Drop converged or whitespace-only edits so they cannot mask future updates.
    if (updated && (value === profile[field] || value === edit.original)) {
      rebased ??= { ...edits };
      delete rebased[field];
      continue;
    }
    draft[field] = edit.value;
    if (value === profile[field]) continue;
    merged[field] = value;
    changed = true;
    if (updated) conflicts.push(t(label));
  }
  if (rebased) setEdits(rebased);
  const completedFields = Object.values(merged).filter(Boolean).length;

  useEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  function changeField(field: ArticleProfileField, value: string) {
    const next = { ...edits };
    if (value === profile[field]) delete next[field];
    else next[field] = { original: profile[field], value };
    setEdits(next);
  }

  function commit() {
    if (!editing || !onSave || !changed) return;
    onSave(merged);
    setEdits(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!editing || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const submit = event.key === "Enter" && (event.ctrlKey || event.metaKey);
    if (!submit && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (submit) commit();
    else setEdits(null);
  }

  return (
    <section className={`article-profile${editing ? " editing" : ""}`} aria-label={t("文章资料卡")} onKeyDown={handleKeyDown}>
      <header className="article-profile-header">
        <div>
          <strong>{t("文章资料卡")}</strong>
          <span>{t("{count}/{total} 项已填写", { count: completedFields, total: ALL_FIELDS.length })}</span>
        </div>
        {onSave ? (
          <div className="article-profile-actions">
            {editing ? (
              <>
                <button aria-keyshortcuts="Escape" aria-label={t("取消编辑资料卡")} onClick={() => setEdits(null)} title={t("取消")} type="button"><X /></button>
                <button
                  aria-keyshortcuts="Control+Enter Meta+Enter"
                  aria-label={t("保存资料卡")}
                  className="primary"
                  disabled={!changed}
                  form={formId}
                  style={changed ? undefined : { cursor: "not-allowed", opacity: 0.5 }}
                  title={t("保存资料卡")}
                  type="submit"
                ><Check /></button>
              </>
            ) : (
              <button aria-label={t("编辑资料卡")} onClick={() => setEdits({})} ref={editButton} title={t("编辑资料卡")} type="button"><PencilLine /></button>
            )}
          </div>
        ) : null}
      </header>

      {editing ? (
        <form
          className="article-profile-form"
          id={formId}
          onSubmit={(event) => {
            event.preventDefault();
            commit();
          }}
        >
          {conflicts.length > 0 ? (
            <small role="status">{t("以下字段已在别处更新，保存将使用你的输入：{fields}", { fields: conflicts.join(", ") })}</small>
          ) : null}
          <label className="article-summary-field">
            <span>{t("一句话简介")}</span>
            <textarea
              aria-describedby={counterId}
              aria-label={t("一句话简介")}
              autoFocus
              maxLength={240}
              onChange={(event) => changeField("summary", event.currentTarget.value)}
              placeholder={t("用一句话说明这篇资料解决了什么问题或提供了什么价值")}
              rows={2}
              value={draft.summary}
            />
            <small id={counterId}>{draft.summary.length}/240</small>
          </label>
          <div className="article-profile-grid">
            {PROFILE_FIELDS.map((item) => (
              <label key={item.field}>
                <span>{item.icon}{t(item.label)}</span>
                <input
                  onChange={(event) => changeField(item.field, event.currentTarget.value)}
                  placeholder={t(item.placeholder)}
                  value={draft[item.field]}
                />
              </label>
            ))}
          </div>
        </form>
      ) : (
        <>
          <p className={profile.summary ? "article-profile-summary" : "article-profile-summary derived"}>
            {profile.summary || fallbackSummary}
          </p>
          <dl className="article-profile-values">
            {PROFILE_FIELDS.map((item) => (
              <div className={profile[item.field] ? "" : "empty"} key={item.field}>
                <dt>{item.icon}{t(item.label)}</dt>
                <dd>{profile[item.field] || t("未填写")}</dd>
              </div>
            ))}
          </dl>
        </>
      )}

      <div className="article-profile-keywords">
        <span><Tags />{t("关键词")}</span>
        <div>
          {keywords.length > 0
            ? keywords.slice(0, 8).map((tag) => <b key={tag}>#{tag}</b>)
            : <em>{t("在下方标签体系中添加关键词")}</em>}
          {keywords.length > 8 ? <small>+{keywords.length - 8}</small> : null}
        </div>
      </div>
    </section>
  );
}
