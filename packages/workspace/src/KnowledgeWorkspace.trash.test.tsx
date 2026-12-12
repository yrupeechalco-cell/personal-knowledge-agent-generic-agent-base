/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSafetyManifest, type NoteFile } from "@knowledge-agent/core";
import { KnowledgeWorkspace, PartialWriteError, type KnowledgeWorkspaceAdapter, type LoadedVault,
  type TrashEntry, type WriteChangesResult } from "./KnowledgeWorkspace";

vi.mock("./TagKnowledgeMap", () => ({ TagKnowledgeMap: () => null }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const a = { path: "Lab/A.md", content: "first version" };
const b = { path: "Lab/B.md", content: "second version" };

function entry(path: string): TrashEntry {
  return { id: "id-" + path, originalPath: path, deletedAtMs: Date.now(),
    purgeAfterMs: Date.now() + 86400000, trashPath: ".knowledge-agent-trash/files/" + path };
}

function start(files = [a, b], web = false) {
  const load = (next: NoteFile[]): LoadedVault => ({
    files: next, sourceName: "Library", sourceKind: web ? "browser-directory" : "desktop",
    safetyManifest: buildSafetyManifest(next.map((file) => file.path))
  });
  const disk: TrashEntry[] = [];
  let update!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
  const write = vi.fn<NonNullable<KnowledgeWorkspaceAdapter["writeChanges"]>>(async () => ({ message: "saved" }));
  const list = vi.fn(() => [...disk]);
  const preview = vi.fn<NonNullable<KnowledgeWorkspaceAdapter["previewTrashEntry"]>>();
  const restore = vi.fn(async (_id: string): Promise<WriteChangesResult> => ({ message: "restored" }));
  const adapter: KnowledgeWorkspaceAdapter = {
    canOpenVault: true, loadInitialVault: () => load(files), openVault: vi.fn(),
    writeChanges: web ? undefined : write, listTrashEntries: list, previewTrashEntry: preview, restoreTrashEntry: restore,
    watchVault: (notify) => { update = notify; return () => {}; }
  };
  render(<KnowledgeWorkspace adapter={adapter} />);
  return { write, disk, list, preview, restore, refresh: (next: NoteFile[]) => act(() => update(load(next), [])) };
}

async function request(target: string) {
  const matches = await screen.findAllByTitle(target);
  fireEvent.contextMenu(matches.find((item) => item.matches(".tree-note")) ?? matches[0]);
  fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
}

function accept() {
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: /加入回收站|移入回收站|从会话移除/ }));
}

async function openTrash() {
  fireEvent.click(await screen.findByRole("button", { name: "回收站" }));
}

describe("manual delete boundaries", () => {
  it("keeps a context menu through pending scroll events but dismisses on real tree movement", async () => {
    start();
    const note = await screen.findByTitle(a.path);
    const tree = note.closest(".file-tree")!;
    tree.scrollTop = 48;
    fireEvent.contextMenu(note);
    fireEvent.scroll(tree);
    expect(screen.getByRole("menuitem", { name: "重命名" })).toBeTruthy();
    fireEvent.scroll(document.querySelector(".safety-card")!);
    expect(screen.getByRole("menu")).toBeTruthy();
    tree.scrollTop = 90;
    fireEvent.scroll(tree);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does not delete an unreviewed revision after the watcher updates a note", async () => {
    const { write, refresh } = start();
    await request(a.path);
    expect(screen.getByRole("dialog").textContent).toContain("first version");
    refresh([{ ...a, content: "not approved" }, b]);
    accept();
    await screen.findByText(/删除已取消/);
    expect(write).not.toHaveBeenCalled();
    expect(screen.getAllByTitle(a.path).length).toBeGreaterThan(0);
  });

  it("blocks case collisions rather than silently adding an extra file to a delete", async () => {
    const { write } = start([a, { ...b, path: "Lab/a.md" }]);
    await request(a.path);
    if (screen.queryByRole("dialog")) accept();
    await screen.findByText(/大小写/);
    expect(write).not.toHaveBeenCalled();
  });

  it("shows the real effect, starts on cancel and supports escape", async () => {
    const { write } = start();
    await request(a.path);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("确认后立即");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "取消" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("does not claim to move files to a desktop trash from the browser", async () => {
    const { write } = start([a, b], true);
    await request(a.path);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).not.toMatch(/回收站|30 天/);
    expect(dialog.textContent).toContain("磁盘");
    accept();
    expect(write).not.toHaveBeenCalled();
    expect(screen.queryByTitle(a.path)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "撤销移除" }));
    expect(await screen.findByTitle(a.path)).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });

  it("restores successive browser removals independently, including unsaved edits", async () => {
    const { write, list, preview, restore } = start([a, b], true);
    fireEvent.click(await screen.findByTitle(a.path));
    fireEvent.keyDown(window, { key: "e", ctrlKey: true });
    fireEvent.change(screen.getByLabelText("Markdown 编辑器"), { target: { value: "revised first" } });
    await request(a.path);
    accept();
    await request(b.path);
    accept();
    fireEvent.click(screen.getByRole("button", { name: "最近移除" }));
    expect(screen.getByRole("heading", { name: "最近移除" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lab/A.md" }));
    expect(document.querySelector(".trash-preview-pane pre")?.textContent).toBe("revised first");
    fireEvent.click(screen.getByRole("button", { name: "恢复 Lab/A.md" }));
    expect(document.querySelector(".tree-note[title='Lab/A.md']")).toBeTruthy();
    expect(document.querySelector(".tree-note[title='Lab/B.md']")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "撤销移除" }));
    expect(document.querySelector(".tree-note[title='Lab/B.md']")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "撤销移除" })).toBeNull();
    for (const fn of [list, write, preview, restore]) expect(fn).not.toHaveBeenCalled();
  });

  it("protects a recreated draft on restore and warns on exit even for removed new notes", async () => {
    start([a, b], true);
    await screen.findByTitle(a.path);
    const add = () => fireEvent.click(screen.getByRole("button", { name: "新建笔记标签页" }));
    add();
    fireEvent.change(screen.getByLabelText("Markdown 编辑器"), { target: { value: "earlier" } });
    await request("Inbox/Untitled.md");
    accept();
    expect(fireEvent(window, new Event("beforeunload", { cancelable: true }))).toBe(false);
    add();
    fireEvent.change(screen.getByLabelText("Markdown 编辑器"), { target: { value: "newer" } });
    fireEvent.click(screen.getByRole("button", { name: "撤销移除" }));
    expect((screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement).value).toBe("newer");
    fireEvent.click(screen.getByTitle("Inbox/Untitled 2.md"));
    expect((screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement).value).toBe("earlier");
  });

  it("does not present the desktop updater or disk retention in web settings", async () => {
    start([a, b], true);
    await screen.findByTitle(a.path);
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "应用设置" });
    expect(dialog.textContent).not.toMatch(/三十天/);
    fireEvent.click(within(dialog).getByRole("button", { name: "存储与安全" }));
    expect(dialog.textContent).not.toMatch(/检查更新|密钥|API key|三十天/);
    fireEvent.click(within(dialog).getByRole("button", { name: "查看最近移除" }));
    expect(screen.getByRole("heading", { name: "最近移除" })).toBeTruthy();
  });

  it("includes every reviewed path and reconciles only completed deletions on a partial failure", async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ path: "Lab/Row" + (i + 1) + ".md", content: "v1" }));
    const { disk, write } = start(many);
    write.mockImplementationOnce(async (changes) => {
      disk.push(entry(changes[0].path));
      throw new PartialWriteError("changed on disk", changes.slice(0, 1));
    });
    await request("Lab");
    const dialog = screen.getByRole("dialog");
    for (const file of many) expect(dialog.textContent).toContain(file.path);
    accept();
    await screen.findByText(/已移入回收站 1 篇/);
    expect(screen.queryByTitle(disk[0].originalPath)).toBeNull();
    expect(document.querySelectorAll(".tree-note").length).toBe(11);
    await openTrash();
    await waitFor(() => expect(document.querySelector(".trash-workspace-list")?.textContent).toContain(disk[0].originalPath));
  });

  it("reloads on entry and keeps the last chosen preview when earlier requests arrive late", async () => {
    const { disk, preview, list } = start();
    await waitFor(() => expect(list).toHaveBeenCalled());
    disk.push(entry(a.path), entry(b.path));
    let finish!: () => void;
    preview.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ...disk[0], content: "older preview", size: 1, truncated: false });
    })).mockResolvedValueOnce({ ...disk[1], content: "newer preview", size: 1, truncated: false });
    await openTrash();
    await waitFor(() => expect(document.querySelectorAll(".trash-preview-trigger")).toHaveLength(2));
    const [first, second] = document.querySelectorAll(".trash-preview-trigger");
    fireEvent.click(first);
    fireEvent.click(second);
    await screen.findByText("newer preview");
    await act(async () => finish());
    expect(screen.queryByText("older preview")).toBeNull();
    expect(screen.getByText("newer preview")).toBeTruthy();
  });
});
