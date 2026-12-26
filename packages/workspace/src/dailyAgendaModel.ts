export interface AgendaTask {
  id: string;
  text: string;
  date: string;
  time: string;
  done: boolean;
  path?: string;
}

export function localDay(date = new Date()) {
  return [String(date.getFullYear()).padStart(4, "0"), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

export function shiftDay(day: string, delta: number) {
  const date = new Date(day + "T12:00");
  date.setDate(date.getDate() + delta);
  return localDay(date);
}

export function validDay(day: string) {
  return /^\d{4}-\d\d-\d\d$/.test(day) && day > "0000-12-31" && shiftDay(day, 0) === day;
}

function parseTask(value: unknown): AgendaTask {
  if (!value || typeof value !== "object") throw new Error("Invalid task");
  const { id, text, date, time, done, path } = value as Partial<AgendaTask>;
  if (typeof id !== "string" || !id || typeof text !== "string" || !text.trim() ||
      typeof date !== "string" || !validDay(date) || typeof done !== "boolean" ||
      typeof time !== "string" || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) ||
      (path !== undefined && typeof path !== "string")) throw new Error("Invalid task");
  return { id, text, date, time, done, path };
}

export function readAgenda(key: string) {
  try {
    const data: unknown = JSON.parse(window.localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(data)) throw new Error("Invalid agenda");
    const tasks = data.map(parseTask);
    if (new Set(tasks.map(task => task.id)).size !== tasks.length) throw new Error("Duplicate task");
    return { tasks, readable: true };
  } catch {
    // Never overwrite an unreadable list with a fresh one.
    return { tasks: [], readable: false };
  }
}

export function agendaGroups(tasks: AgendaTask[], selected: string, today: string) {
  const sorted = [...tasks].sort((a, b) =>
    a.date.localeCompare(b.date) || Number(a.done) - Number(b.done) || (a.time || "24").localeCompare(b.time || "24"));
  const pending = sorted.filter(task => !task.done && task.date !== selected);
  return {
    day: sorted.filter(task => task.date === selected),
    overdue: pending.filter(task => task.date < today),
    upcoming: pending.filter(task => task.date > today)
  };
}
