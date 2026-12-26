/** @vitest-environment jsdom */
import { LanguageProvider } from "@knowledge-agent/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DailyAgenda, type DailyAgendaProps } from "./DailyAgenda";
import { localDay, shiftDay } from "./dailyAgendaModel";

const onOpenNote = vi.fn();
function view(scope = "local", suggestion?: DailyAgendaProps["suggestion"]) {
  return (
    <LanguageProvider initialLocale="en">
      <DailyAgenda scope={scope} onOpenNote={onOpenNote} suggestion={suggestion} />
    </LanguageProvider>
  );
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function add(text: string, time?: string) {
  change("New task", text);
  if (time) change("Time (optional)", time);
  click("Add task");
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2028, 1, 28, 23, 59, 59));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("DailyAgenda", () => {
  it("only persists confirmed fields, isolates scopes and preserves a linked suggestion", () => {
    const suggestion = { id: 1, text: "Read", path: "Work/Plan.md", body: "private", apiKey: "secret" };
    const ui = render(view("a", suggestion));
    expect((screen.getByLabelText("New task") as HTMLInputElement).value).toBe("Read");
    change("New task", "Read plan");
    ui.rerender(view("a", { ...suggestion }));
    expect(localStorage.getItem("knowledge-agent:daily-agenda:v1:a")).toBeNull();
    click("Add task");
    expect(JSON.parse(localStorage.getItem("knowledge-agent:daily-agenda:v1:a")!)).toEqual([{
      id: expect.any(String), text: "Read plan", path: suggestion.path, time: "", date: "2028-02-28", done: false
    }]);
    click("Mark complete");
    ui.rerender(view("b"));
    expect(screen.queryByText("Read plan")).toBeNull();
    ui.rerender(view("a"));
    click("Mark incomplete");
    click("Open note");
    expect(onOpenNote).toHaveBeenCalledWith(suggestion.path);
    ui.rerender(view("a", { ...suggestion, id: 2 }));
    click("Unlink note");
    click("Add task");
    expect(screen.getAllByLabelText("Open note")).toHaveLength(1);
  });

  it("orders timed tasks before untimed tasks and moves completed items to the end", () => {
    render(view());
    add("Anytime");
    add("Lunch", "12:30");
    add("Breakfast", "08:30");
    const rows = () => screen.getAllByRole("listitem").map(item => item.textContent);
    expect(rows()).toEqual(["08:30Breakfast", "12:30Lunch", "Anytime"]);
    fireEvent.click(screen.getAllByLabelText("Mark complete")[0]);
    expect(rows()).toEqual(["12:30Lunch", "Anytime", "08:30Breakfast"]);
    expect(screen.getByText("Done 1/3")).toBeTruthy();
  });

  it("reschedules across leap day, supports undo and removes deleted tasks from storage", () => {
    const ui = render(view());
    add("Initial");
    click("Edit or reschedule");
    change("Edit task", "Updated");
    change("Task date", "2028-03-01");
    change("Task time", "17:30");
    click("Save");
    expect(screen.getByText("Updated")).toBeTruthy();
    click("Today");
    const upcoming = screen.getByText("Upcoming").closest("details")!;
    expect(within(upcoming).getByText("Updated")).toBeTruthy();
    click("Undo");
    expect(screen.getByText("Initial")).toBeTruthy();
    click("Delete");
    expect(screen.queryByText("Initial")).toBeNull();
    click("Undo");
    click("Delete");
    ui.unmount();
    render(view());
    expect(screen.queryByText("Initial")).toBeNull();
  });

  it("follows local midnight only when viewing today and excludes completed overdue tasks", () => {
    render(view());
    add("Review");
    act(() => vi.advanceTimersByTime(1000));
    const date = screen.getByLabelText("Select date") as HTMLInputElement;
    expect(date.value).toBe("2028-02-29");
    const overdue = screen.getByText("Overdue").closest("details")!;
    expect(within(overdue).getByText("Review")).toBeTruthy();
    click("Mark complete");
    expect(screen.queryByText("Review")).toBeNull();
    expect(screen.queryByText("Overdue")).toBeNull();
    click("Previous day");
    expect(screen.getByText("Review")).toBeTruthy();
    act(() => {
      vi.setSystemTime(new Date(2028, 2, 3));
      fireEvent.focus(window);
    });
    expect(date.value).toBe("2028-02-28");
    click("Next day");
    expect(date.value).toBe("2028-02-29");
    click("Today");
    expect(date.value).toBe(localDay());
    expect(shiftDay("2028-12-31", 1)).toBe("2029-01-01");
  });

  it("keeps tasks usable with a visible warning if storage fails", () => {
    render(view());
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    add("Offline");
    expect(screen.getByText("Offline")).toBeTruthy();
    expect(screen.getByText("Not saved · session only")).toBeTruthy();
  });

  it("does not overwrite corrupt local data and renders Chinese labels", () => {
    const key = "knowledge-agent:daily-agenda:v1:local";
    localStorage.setItem(key, '[{"date":"not valid"}]');
    render(<LanguageProvider initialLocale="zh-CN"><DailyAgenda scope="local" onOpenNote={onOpenNote} /></LanguageProvider>);
    change("新任务", "整理笔记");
    click("添加任务");
    expect(screen.getByText("整理笔记")).toBeTruthy();
    expect(screen.getByText("无法保存，仅本次有效")).toBeTruthy();
    expect(localStorage.getItem(key)).toBe('[{"date":"not valid"}]');
  });
});
