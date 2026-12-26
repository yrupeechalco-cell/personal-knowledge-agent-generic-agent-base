import { useLocalization } from "@knowledge-agent/ui";
import {
  CalendarDays, CalendarRange, Check, ChevronLeft, ChevronRight, Circle, CircleCheck,
  Clock3, FileText, HardDrive, Pencil, Plus, Trash2, Undo2, X
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agendaGroups, localDay, readAgenda, shiftDay, validDay, type AgendaTask } from "./dailyAgendaModel";
import "./dailyAgenda.css";

export interface DailyAgendaProps {
  scope: string;
  suggestion?: { id: number; text: string; path?: string };
  onSuggestionUsed?(): void;
  onOpenNote: (path: string) => void;
}

function useToday() {
  const [today, setToday] = useState(() => localDay());
  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(localDay(now));
      const midnight = new Date(now);
      midnight.setHours(24, 0, 0, 0);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return today;
}

export function DailyAgenda(props: DailyAgendaProps) {
  return <Agenda key={props.scope} {...props} />;
}

function Agenda({ scope, suggestion, onOpenNote, onSuggestionUsed }: DailyAgendaProps) {
  const { locale } = useLocalization();
  const l = (zh: string, en: string) => locale === "en" ? en : zh;
  const key = "knowledge-agent:daily-agenda:v1:" + scope;
  const [initial] = useState(() => readAgenda(key));
  const [tasks, setTasks] = useState(initial.tasks);
  const [saved, setSaved] = useState(initial.readable);
  const [undo, setUndo] = useState<{ task: AgendaTask; deleted: boolean }>();
  const today = useToday();
  const [picked, setPicked] = useState<string>();
  const selected = picked ?? today;
  const [editing, setEditing] = useState<AgendaTask>();
  const [draft, setDraft] = useState({ text: "", time: "", path: "" });
  const input = useRef<HTMLInputElement>(null);
  const lastSuggestion = useRef<number>(undefined);

  useEffect(() => {
    if (!suggestion || suggestion.id === lastSuggestion.current) return;
    lastSuggestion.current = suggestion.id;
    setEditing(undefined);
    setPicked(undefined);
    setDraft({ text: suggestion.text, time: "", path: suggestion.path ?? "" });
    onSuggestionUsed?.();
    input.current?.focus();
  }, [suggestion]);

  function persist(next: AgendaTask[]) {
    setTasks(next);
    if (!initial.readable) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(next));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }

  function navigate(day: string) {
    if (!validDay(day)) return;
    setPicked(day === today ? undefined : day);
    setEditing(undefined);
  }

  function restore() {
    if (!undo) return;
    const { task, deleted } = undo;
    persist(deleted ? [...tasks, task] : tasks.map(item => item.id === task.id ? { ...task, done: item.done } : item));
    navigate(task.date);
    setUndo(undefined);
  }

  const { day, overdue, upcoming } = agendaGroups(tasks, selected, today);
  const completed = day.filter(task => task.done).length;
  const format = (date: string) => new Date(date + "T12:00").toLocaleDateString(locale, {
    weekday: "short", month: "short", day: "numeric", year: "numeric"
  });
  const label = (name: string) => ({ "aria-label": name, title: name });
  const dateLimits = { min: "0001-01-01", max: "9999-12-31" };

  function row(task: AgendaTask) {
    const { id, text, date, time, path, done } = task;
    if (editing?.id === id) {
      return (
        <li key={id}>
          <form className="da-form" onSubmit={event => {
            event.preventDefault();
            if (!editing.text.trim() || !validDay(editing.date)) return;
            persist(tasks.map(item => item.id === id ? { ...editing, text: editing.text.trim() } : item));
            setUndo({ task, deleted: false });
            navigate(editing.date);
          }} onKeyDown={event => { if (event.key === "Escape") setEditing(undefined); }}>
            <input autoFocus required type="text" aria-label={l("编辑任务", "Edit task")} value={editing.text}
              onChange={event => setEditing({ ...editing, text: event.target.value })} />
            <input required type="date" {...dateLimits} aria-label={l("任务日期", "Task date")} value={editing.date}
              onChange={event => setEditing({ ...editing, date: event.target.value })} />
            <input type="time" aria-label={l("任务时间", "Task time")} value={editing.time}
              onChange={event => setEditing({ ...editing, time: event.target.value })} />
            <button className="da-primary" disabled={!editing.text.trim()} {...label(l("保存", "Save"))}><Check size={16} /></button>
            <button type="button" {...label(l("取消", "Cancel"))} onClick={() => setEditing(undefined)}><X size={16} /></button>
          </form>
        </li>
      );
    }
    return (
      <li className={done ? "da-row da-done" : "da-row"} key={id}>
        <button {...label(done ? l("标为未完成", "Mark incomplete") : l("标为完成", "Mark complete"))}
          onClick={() => persist(tasks.map(item => item.id === id ? { ...item, done: !done } : item))}>
          {done ? <CircleCheck size={18} /> : <Circle size={18} />}
        </button>
        <div className="da-description">
          {date !== selected && <button className="da-jump" onClick={() => navigate(date)}>{format(date)}</button>}
          {time && <time><Clock3 size={12} />{time}</time>}
          <span>{text}</span>
        </div>
        {path && <button aria-label={l("打开笔记", "Open note")} title={path} onClick={() => onOpenNote(path)}><FileText size={15} /></button>}
        <button {...label(l("编辑或改期", "Edit or reschedule"))} onClick={() => setEditing(task)}><Pencil size={15} /></button>
        <button {...label(l("删除", "Delete"))} onClick={() => {
          setUndo({ task, deleted: true });
          persist(tasks.filter(item => item.id !== id));
        }}><Trash2 size={15} /></button>
      </li>
    );
  }

  return (
    <section className="daily-agenda" aria-label={l("每日日程", "Daily agenda")}>
      <div className="da-inner">
        <header>
          <h2><CalendarDays size={19} />{l("每日日程", "Daily agenda")}</h2>
          <small role="status" className={saved ? "" : "da-warning"}><HardDrive size={14} />
            {saved ? l("仅保存在本机", "Saved locally only") : l("无法保存，仅本次有效", "Not saved · session only")}
          </small>
        </header>
        <div className="da-nav">
          <button {...label(l("前一天", "Previous day"))} disabled={selected === dateLimits.min} onClick={() => navigate(shiftDay(selected, -1))}><ChevronLeft size={17} /></button>
          <input type="date" {...dateLimits} aria-label={l("选择日期", "Select date")} value={selected} onChange={event => navigate(event.target.value)} />
          <button {...label(l("后一天", "Next day"))} disabled={selected === dateLimits.max} onClick={() => navigate(shiftDay(selected, 1))}><ChevronRight size={17} /></button>
          <button className="da-today" aria-pressed={today === selected} onClick={() => navigate(today)}>{l("今天", "Today")}</button>
        </div>
        <form className="da-form" onSubmit={event => {
          event.preventDefault();
          const text = draft.text.trim();
          if (!text) return;
          const id = crypto.getRandomValues(new Uint32Array(4)).join("-");
          persist([...tasks, { id, text, date: selected, time: draft.time, done: false, path: draft.path || undefined }]);
          setDraft({ text: "", time: "", path: "" });
          input.current?.focus();
        }}>
          <input type="text" ref={input} aria-label={l("新任务", "New task")} placeholder={l("添加任务", "Add a task")}
            value={draft.text} onChange={event => setDraft({ ...draft, text: event.target.value })} />
          <input type="time" {...label(l("时间（可选）", "Time (optional)"))} value={draft.time}
            onChange={event => setDraft({ ...draft, time: event.target.value })} />
          <button className="da-primary" disabled={!draft.text.trim()} {...label(l("添加任务", "Add task"))}><Plus size={17} /></button>
          {draft.path && <div className="da-source">
            <FileText size={14} /><span title={draft.path}>{draft.path}</span>
            <button type="button" {...label(l("移除关联", "Unlink note"))} onClick={() => setDraft({ ...draft, path: "" })}><X size={14} /></button>
          </div>}
        </form>
        {undo && <div className="da-undo" role="status">
          {undo.deleted ? l("已删除任务", "Task deleted") : l("已更新任务", "Task updated")}
          <button onClick={restore}><Undo2 size={14} />{l("撤销", "Undo")}</button>
          <button {...label(l("关闭", "Dismiss"))} onClick={() => setUndo(undefined)}><X size={14} /></button>
        </div>}
        <h3>{format(selected)}<small>{l("已完成", "Done")} {completed}/{day.length}</small></h3>
        {day.length ? <ul>{day.map(row)}</ul> : <p><CalendarRange size={18} />{l("这一天暂无任务", "No tasks for this day")}</p>}
        {overdue.length > 0 && <details className="da-overdue" open>
          <summary>{l("已逾期", "Overdue")} <b>{overdue.length}</b></summary>
          <ul>{overdue.map(row)}</ul>
        </details>}
        {upcoming.length > 0 && <details open>
          <summary>{l("即将到来", "Upcoming")} <b>{upcoming.length}</b></summary>
          <ul>{upcoming.map(row)}</ul>
        </details>}
      </div>
    </section>
  );
}
