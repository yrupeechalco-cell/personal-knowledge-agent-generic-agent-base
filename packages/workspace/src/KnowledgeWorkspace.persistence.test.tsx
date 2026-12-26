/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSafetyManifest } from "@knowledge-agent/core";
import { createRef } from "react";
import { DraftChangesPanel, KnowledgeWorkspace, type WorkspaceUpdateGuard, type KnowledgeWorkspaceAdapter, type LoadedVault, type WriteChangesResult } from "./KnowledgeWorkspace";

vi.mock("./TagKnowledgeMap", () => ({ TagKnowledgeMap: () => null }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
});

function vault(name: string, text = "first"): LoadedVault {
  return {
    files: [{ path: "A.md", content: text }],
    sourceName: name,
    sourceKind: "desktop",
    safetyManifest: buildSafetyManifest(["A.md"])
  };
}

async function openEditor(overrides: Partial<KnowledgeWorkspaceAdapter> = {}) {
  let request: (() => Promise<boolean>) | undefined;
  const write = vi.fn(async (): Promise<WriteChangesResult> => ({ message: "ok" }));
  const open = vi.fn(async () => vault("other", "different"));
  const adapter: KnowledgeWorkspaceAdapter = {
    canOpenVault: true,
    loadInitialVault: () => vault("first vault"),
    openVault: open,
    writeChanges: write,
    windowControls: {
      close: vi.fn(), minimize: vi.fn(), startDragging: vi.fn(), toggleMaximize: vi.fn(),
      onCloseRequested: async (prepare) => {
        request = prepare;
        return () => { request = undefined; };
      }
    },
    ...overrides
  };
  const guard = createRef<WorkspaceUpdateGuard>();
  render(<KnowledgeWorkspace adapter={adapter} updateGuard={guard} />);
  fireEvent.click(await screen.findByTitle("A.md"));
  fireEvent.keyDown(window, { key: "e", ctrlKey: true });
  const editor = screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement;
  return {
    write, open, editor, guard,
    edit: (value: string) => fireEvent.change(editor, { target: { value } }),
    close: async () => {
      let allowed: boolean | undefined;
      await act(async () => { allowed = await request?.(); });
      return allowed;
    },
    switchVault: () => {
      fireEvent.click(screen.getByRole("button", { name: "存储空间" }));
      fireEvent.click(screen.getByRole("button", { name: "打开已有文件夹" }));
    }
  };
}

describe("desktop persistence boundaries", () => {
  it("only merges disjoint edits after review with a fresh disk precondition", async () => {
    const initial = "start\nmiddle\nend";
    const disk = vault("first vault", "start\nmiddle\nexternal");
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { edit, write, close, editor } = await openEditor({
      loadInitialVault: () => vault("first vault", initial),
      readActiveVault: async () => disk,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("local\nmiddle\nend");
    act(() => notify(disk, ["A.md"]));
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    fireEvent.click(screen.getByText("预览合并"));
    expect(write).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "合并并保存" })));
    expect(editor.value).toBe("local\nmiddle\nexternal");
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith([{
      path: "A.md", kind: "modified", before: disk.files[0].content, after: editor.value
    }]);
  });

  it("abandons a stale merge if another editor changed the disk again", async () => {
    const initial = "a\nb\nc";
    const latest = vault("first vault", "edited again\nb\nexternal");
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { edit, write, editor } = await openEditor({
      loadInitialVault: () => vault("first vault", initial),
      readActiveVault: async () => latest,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("local\nb\nc");
    act(() => notify(vault("first vault", "a\nb\nexternal"), ["A.md"]));
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    fireEvent.click(screen.getByText("预览合并"));
    await act(async () => fireEvent.click(screen.getByText("合并并保存")));
    expect(editor.value).toBe("local\nb\nc");
    expect(screen.queryByText("预览合并")).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps the original conflict paused when the conditional merge write fails", async () => {
    const disk = vault("first vault", "a\nb\nexternal");
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { edit, write, editor, close } = await openEditor({
      loadInitialVault: () => vault("first vault", "a\nb\nc"),
      readActiveVault: async () => disk,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("local\nb\nc");
    act(() => notify(disk, ["A.md"]));
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    fireEvent.click(screen.getByText("预览合并"));
    write.mockRejectedValueOnce(new Error("locked"));
    await act(async () => fireEvent.click(screen.getByText("合并并保存")));
    expect(editor.value).toBe("local\nb\nc");
    expect(await close()).toBe(false);
    expect(screen.getByText("预览合并")).toBeTruthy();
    expect(write).toHaveBeenCalledOnce();
  });

  it("does not replace a section when a split destination is already occupied", async () => {
    window.localStorage.setItem("knowledge-agent.shortcuts.v1", JSON.stringify({ "split-note": ["Ctrl+Alt+1"] }));
    const source = "# A\r\n\r\n## B\r\nfirst\r\n\r\n## End\r\nlast";
    const { write, editor, close } = await openEditor({ loadInitialVault: () => vault("first vault", source) });
    write.mockRejectedValueOnce(new Error("B.md exists"));
    fireEvent.keyDown(window, { key: "1", ctrlKey: true, altKey: true });
    fireEvent.click(screen.getByRole("option", { name: /B/ }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write).toHaveBeenCalledWith([expect.objectContaining({ path: "B.md", kind: "created" })]);
    expect(editor.value).toContain("## B\nfirst");
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledOnce();
    expect(screen.queryByTitle("B.md")).toBeNull();
  });

  it("saves the extracted section first, keeps CRLF and leaves a working root link", async () => {
    window.localStorage.setItem("knowledge-agent.shortcuts.v1", JSON.stringify({ "split-note": ["Ctrl+Alt+1"] }));
    const source = "# A\r\n\r\n## B\r\nfirst\r\n\r\n## End\r\nlast";
    const { write, close } = await openEditor({ loadInitialVault: () => vault("first vault", source) });
    fireEvent.keyDown(window, { key: "1", ctrlKey: true, altKey: true });
    fireEvent.click(screen.getByRole("option", { name: /B/ }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write).toHaveBeenNthCalledWith(1, [expect.objectContaining({
      path: "B.md", kind: "created", after: expect.stringContaining("## B\r\nfirst\r\n")
    })]);
    expect(write).toHaveBeenNthCalledWith(2, [{
      path: "A.md", kind: "modified", before: source, after: "# A\r\n\r\n## [[/B|B]]\r\n\r\n## End\r\nlast"
    }]);
    expect(await close()).toBe(true);
  });

  it("never retries a source rewrite on its own if the second split write fails", async () => {
    window.localStorage.setItem("knowledge-agent.shortcuts.v1", JSON.stringify({ "split-note": ["Ctrl+Alt+1"] }));
    const source = "# A\n\n## B\nfirst";
    const { write, editor, close } = await openEditor({ loadInitialVault: () => vault("first vault", source) });
    write.mockResolvedValueOnce({ message: "ok" }).mockRejectedValueOnce("locked source");
    fireEvent.keyDown(window, { key: "1", ctrlKey: true, altKey: true });
    fireEvent.click(screen.getByRole("option", { name: /B/ }));
    await screen.findByText(/locked source/);
    expect(await screen.findByTitle("B.md")).toBeTruthy();
    expect(editor.value).toBe(source);
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("preserves typing while a new section file is being created", async () => {
    window.localStorage.setItem("knowledge-agent.shortcuts.v1", JSON.stringify({ "split-note": ["Ctrl+Alt+1"] }));
    const source = "# A\n\n## B\nfirst";
    const { write, edit, editor, close } = await openEditor({ loadInitialVault: () => vault("first vault", source) });
    let commit!: (result: WriteChangesResult) => void;
    write.mockImplementationOnce(() => new Promise((resolve) => { commit = resolve; }));
    fireEvent.keyDown(window, { key: "1", ctrlKey: true, altKey: true });
    fireEvent.click(screen.getByRole("option", { name: /B/ }));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    edit(source + " second");
    await act(async () => commit({ message: "created" }));
    expect(editor.value).toBe(source + " second");
    expect(await close()).toBe(true);
    expect(write).toHaveBeenLastCalledWith([{ path: "A.md", kind: "modified", before: source, after: source + " second" }]);
    expect(await screen.findByTitle("B.md")).toBeTruthy();
  });

  it("refuses to rename a partial folder if a sibling file was unreadable", async () => {
    const moveNotes = vi.fn(async () => ({ message: "ok" }));
    const source = vault("first vault");
    source.files.push({ path: "Locked/C.md", content: "ok" });
    source.safetyManifest.excluded.push({ path: "Locked/D.md", reason: "unreadable", allowed: false });
    await openEditor({ loadInitialVault: () => source, moveNotes });
    const prompt = vi.spyOn(window, "prompt").mockReturnValue("Renamed");
    try {
      fireEvent.contextMenu(screen.getByTitle("Locked"));
      fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
      await screen.findByText(/文件夹中有未读取的文档/);
      expect(moveNotes).not.toHaveBeenCalled();
    } finally {
      prompt.mockRestore();
    }
  });

  it("explains exclusions beyond the sidebar and limits search to manifest metadata", async () => {
    const disk = vault("first vault", "Not in this report");
    for (let i = 0; i < 62; i++) {
      disk.safetyManifest.excluded.push({ path: "ignore/p" + i + ".md", allowed: false, reason: i === 61 ? ".kbignore" : "unreadable" });
    }
    const { write } = await openEditor({ loadInitialVault: () => disk });
    const trigger = screen.getByRole("button", { name: "查看文件清单" });
    fireEvent.click(trigger);
    const report = screen.getByRole("dialog", { name: "文件清单" });
    expect(report.textContent).not.toContain("ignore/p61.md");
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(report.textContent).toContain("ignore/p61.md");
    const filter = screen.getByRole("searchbox", { name: "筛选路径或原因" });
    fireEvent.change(filter, { target: { value: ".KBIGNORE" } });
    expect(report.textContent).toContain("ignore/p61.md");
    expect(report.textContent).not.toContain("ignore/p1.md");
    fireEvent.change(filter, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "允许 1" }));
    expect(report.textContent).toContain("A.md");
    expect(report.textContent).not.toContain("Not in this report");
    expect(report.textContent).not.toContain("ignore/");
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(screen.queryByTitle("Inbox/Untitled.md")).toBeNull();
    fireEvent.keyDown(filter, { key: "Escape", isComposing: true });
    expect(report.isConnected).toBe(true);
    fireEvent.keyDown(filter, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "文件清单" })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("can preview a standalone draft without the desktop watcher", () => {
    render(<DraftChangesPanel canWrite={false} changes={[{ kind: "created", path: "A.md", after: "draft" }]}
      onClose={vi.fn()} onWrite={vi.fn()} safety={buildSafetyManifest(["A.md"])} writing={false} />);
    expect(screen.getByRole("button", { name: "下载 Markdown" })).toBeTruthy();
    expect(document.querySelector(".draft-warning")).toBeNull();
  });

  it("drains pending changes before updates and never consents to losing a draft", async () => {
    const { guard, write, edit } = await openEditor();
    edit("latest");
    write.mockRejectedValueOnce("busy");
    await act(async () => { expect(await guard.current?.prepare()).toBe(false); });
    expect(write).toHaveBeenCalledOnce();
    await act(async () => { expect(await guard.current?.prepare()).toBe(true); });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith([{ path: "A.md", kind: "modified", before: "first", after: "latest" }]);
  });

  it("saves the last keystroke on close without waiting for debounce", async () => {
    const { edit, close, write } = await openEditor();
    edit("last line");
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith([{ path: "A.md", kind: "modified", before: "first", after: "last line" }]);
  });

  it("drains the first save before writing a newer edit, including undo to the original text", async () => {
    const { edit, close, write, editor } = await openEditor();
    vi.useFakeTimers();
    let finish!: (result: WriteChangesResult) => void;
    write.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    edit("middle");
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(write).toHaveBeenCalledOnce();
    edit("first");
    finish({ message: "ok", files: vault("first vault", "middle").files });
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenLastCalledWith([{ path: "A.md", kind: "modified", before: "middle", after: "first" }]);
    expect(editor.value).toBe("first");
  });

  it("persists before switching and never loads an older watcher response into the new vault", async () => {
    const changes: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0][] = [];
    const { edit, write, switchVault, open } = await openEditor({
      watchVault: (notify) => { changes.push(notify); return () => undefined; }
    });
    edit("mine");
    switchVault();
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    expect(write).toHaveBeenCalledBefore(open);
    await waitFor(() => expect(changes).toHaveLength(2));
    act(() => changes[0](vault("first vault", "stale"), ["A.md"]));
    fireEvent.click(screen.getByTitle("A.md"));
    fireEvent.keyDown(window, { key: "e", ctrlKey: true });
    expect((screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement).value).toBe("different");
  });

  it("pauses a conflicting draft without blocking its recovery or overwriting the original", async () => {
    const disk = vault("first vault", "externally changed");
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { edit, close, editor, write } = await openEditor({
      readActiveVault: async () => disk,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("draft to save");
    act(() => notify(disk, ["A.md"]));
    expect(editor.value).toBe("draft to save");
    expect(await close()).toBe(false);
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "使用磁盘版本" }));
    expect(editor.value).toBe("draft to save");
    fireEvent.click(screen.getByRole("button", { name: "使用磁盘版本" }));
    await waitFor(() => expect(editor.value).toBe("externally changed"));
    expect(await close()).toBe(true);
    expect(write).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it("shows the latest disk diff and keeps recovery reachable after undoing to the opening version", async () => {
    const disk = vault("first vault", "other writer");
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { edit, close, editor, write } = await openEditor({
      readActiveVault: async () => disk,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("local version");
    act(() => notify(disk, ["A.md"]));
    edit("first");
    expect(await close()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    const preview = () => document.querySelector(".draft-card .change-preview")?.textContent;
    expect(preview()).toContain("- other writer");
    expect(preview()).toContain("+ first");
    disk.files[0].content = "even newer";
    act(() => notify(disk, ["A.md"]));
    expect(preview()).toContain("- even newer");
    expect(editor.value).toBe("first");
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保留两份" }));
    await screen.findByRole("tab", { name: /副本/ });
    expect(write).toHaveBeenCalledExactlyOnceWith([{ kind: "created", path: "A - 副本.md", after: "first" }]);
    expect(await close()).toBe(true);
    fireEvent.click(screen.getAllByTitle("A.md")[0]);
    expect((screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement).value).toBe("even newer");
  });

  it("refreshes a stale review instead of dropping a draft against unseen disk content", async () => {
    const latest = vault("first vault", "second external edit");
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { edit, editor, write } = await openEditor({
      readActiveVault: async () => latest,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("draft");
    act(() => notify(vault("first vault", "first external edit"), ["A.md"]));
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "使用磁盘版本" })));
      expect(editor.value).toBe("draft");
      expect(document.querySelector(".change-remove")?.textContent).toContain("second external edit");
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "使用磁盘版本" })));
      expect(editor.value).toBe("second external edit");
      expect(write).not.toHaveBeenCalled();
    } finally {
      confirm.mockRestore();
    }
  });

  it("identifies an externally deleted note, never silently recreating it", async () => {
    const disk = { ...vault("first vault"), files: [] };
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { edit, close, write } = await openEditor({
      readActiveVault: async () => disk,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("a local paragraph");
    act(() => notify(disk, ["A.md"]));
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    expect(screen.getByText(/磁盘上已找不到这篇笔记/)).toBeTruthy();
    expect(await close()).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("recovers from invalid rules without saving while the watcher is paused", async () => {
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    let fail!: (error: unknown) => void;
    const { edit, close, write } = await openEditor({
      watchVault: (changed, error) => { notify = changed; fail = error!; return () => undefined; }
    });
    edit("edited");
    act(() => fail("invalid .kbignore"));
    expect(await close()).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByText(/invalid .kbignore/)).toBeTruthy();
    act(() => notify(vault("first vault"), [".kbignore"]));
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledOnce();
  });

  it("retains an excluded edited document for download only, outside the normal index", async () => {
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const disk = { ...vault("first vault"), files: [], safetyManifest: {
      allowed: [], excluded: [{ path: "A.md", allowed: false, reason: ".kbignore" }]
    } };
    const { edit, close, write } = await openEditor({
      readActiveVault: async () => disk,
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    edit("edited");
    act(() => notify(disk, [".kbignore"]));
    expect(screen.queryByLabelText("Markdown 编辑器")).toBeNull();
    expect(await close()).toBe(false);
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    expect(screen.getByRole("button", { name: "下载 Markdown" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "保留两份" })).toBeNull();
  });

  it("keeps edits and the window open on a native save error, then allows a retry", async () => {
    const { edit, close, write, editor, switchVault, open } = await openEditor();
    write.mockRejectedValue("外部冲突 A.md");
    edit("my draft");
    expect(await close()).toBe(false);
    expect(screen.getByText(/外部冲突 A.md/)).toBeTruthy();
    expect(editor.value).toBe("my draft");
    switchVault();
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(open).not.toHaveBeenCalled();
    write.mockResolvedValue({ message: "ok" });
    expect(await close()).toBe(true);
  });

  it("supports immediate save via Ctrl+S and does not write the same change on close", async () => {
    const { edit, write, close } = await openEditor();
    edit("save now");
    expect(fireEvent.keyDown(window, { key: "s", ctrlKey: true })).toBe(false);
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledOnce();
  });

  it("can keep both versions after a conflict without overwriting the changed original", async () => {
    const disk = vault("first vault", "external edit");
    const { edit, write, close } = await openEditor({ readActiveVault: async () => disk });
    write.mockRejectedValueOnce("A.md has changed");
    edit("local version");
    expect(await close()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /改动 1/ }));
    fireEvent.click(screen.getByRole("button", { name: "保留两份" }));
    await screen.findByRole("tab", { name: /副本/ });
    expect(write).toHaveBeenLastCalledWith([{ kind: "created", path: "A - 副本.md", after: "local version" }]);
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getAllByTitle("A.md")[0]);
    expect((screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement).value).toBe("external edit");
  });

  it("protects browser drafts from accidental refresh and offers Markdown download", async () => {
    const browser = { ...vault("web"), sourceKind: "browser-directory" as const };
    const { edit, write, editor } = await openEditor({ windowControls: undefined, loadInitialVault: () => browser });
    editor.focus();
    edit("local draft");
    const event = new Event("beforeunload", { cancelable: true });
    expect(window.dispatchEvent(event)).toBe(false);
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await screen.findByRole("button", { name: "下载 Markdown" });
    expect(write).not.toHaveBeenCalled();
    expect(screen.queryByText("回收站为空。")).toBeNull();
    expect(screen.queryByText("仅桌面端可写回")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "下载 Markdown" })).toBeNull();
    expect(document.activeElement).toBe(editor);
    expect(editor.value).toBe("local draft");
  });

  it("previews a change below the fold rather than unrelated metadata", async () => {
    const prefix = Array.from({ length: 150 }, (_, i) => "line " + i).join("\n");
    const browser = { ...vault("web", prefix + "\noriginal"), sourceKind: "browser-directory" as const };
    const { edit } = await openEditor({ windowControls: undefined, loadInitialVault: () => browser });
    edit(prefix + "\nreplacement");
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await screen.findByRole("button", { name: "下载 Markdown" });
    const changes = document.querySelector(".draft-card pre")!.textContent!;
    expect(changes).toContain("- original");
    expect(changes).toContain("+ replacement");
    expect(changes).not.toContain("line 0");
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("button", { name: "下载 Markdown" })).toBeNull();
  });

  it("reloads the canvas when opening a different directory with the same name", async () => {
    const loadCanvasDocument = vi.fn(async () => null);
    const { switchVault } = await openEditor({ loadCanvasDocument, openVault: async () => vault("first vault", "another file") });
    await waitFor(() => expect(loadCanvasDocument).toHaveBeenCalledOnce());
    switchVault();
    await waitFor(() => expect(loadCanvasDocument).toHaveBeenCalledTimes(2));
  });

  it("keeps a browser file snapshot detached from the previous canvas, including during zoom and close", async () => {
    const loadCanvasDocument = vi.fn(async () => null);
    const saveCanvasDocument = vi.fn();
    const { close, switchVault } = await openEditor({
      loadCanvasDocument, saveCanvasDocument,
      openVault: async () => ({ ...vault("snapshot"), sourceKind: "browser-directory", snapshotOnly: true })
    });
    switchVault();
    await waitFor(() => expect(document.querySelector(".status-line")?.textContent).toContain("快照"));
    fireEvent.keyDown(window, { key: "c", shiftKey: true, ctrlKey: true });
    expect((await screen.findByTitle("添加文本卡片") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTitle("适应全部内容"));
    expect(await close()).toBe(true);
    expect(loadCanvasDocument).toHaveBeenCalledOnce();
    expect(saveCanvasDocument).not.toHaveBeenCalled();
  });

  it("only creates explicit missing concepts, never ambiguous names or broken paths", async () => {
    const files = [
      { path: "A.md", content: "# A\n[[Shared]] [[New idea]] [missing](Folder/Unknown.md)" },
      { path: "One.md", content: "# Shared" },
      { path: "Two.md", content: "# Shared" }
    ];
    const { write, close } = await openEditor({ loadInitialVault: () => ({ ...vault("Links"), files }) });
    fireEvent.click(screen.getByRole("tab", { name: "链接" }));
    const ambiguous = screen.getByRole("button", { name: /Shared\s*未解析/ }) as HTMLButtonElement;
    expect(ambiguous.disabled).toBe(true);
    fireEvent.click(ambiguous);
    fireEvent.click(screen.getByRole("img", { name: "未解析: Shared" }));
    fireEvent.click(screen.getByRole("img", { name: "未解析: Unknown" }));
    expect(write).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("button", { name: "待创建: New idea" }), { key: "Enter" });
    expect(await close()).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ kind: "created", path: "New idea.md" })]);
  });

  it("keeps a conflicting canvas exportable through cancelled and failed reloads", async () => {
    const loadCanvasDocument = vi.fn(async () => null);
    const saveCanvasDocument = vi.fn().mockRejectedValue(new Error("画布已变更"));
    const { close } = await openEditor({ loadCanvasDocument, saveCanvasDocument });
    fireEvent.keyDown(window, { key: "c", shiftKey: true, ctrlKey: true });
    fireEvent.click(await screen.findByTitle("添加文本卡片"));
    expect(await close()).toBe(false);
    const reload = () => fireEvent.click(screen.getByTitle("重新载入画布"));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    try {
      reload();
      expect(loadCanvasDocument).toHaveBeenCalledOnce();
      loadCanvasDocument.mockRejectedValueOnce(new Error("invalid JSON"));
      reload();
      await screen.findByText(/invalid JSON/);
      expect(screen.getByTitle("导出画布副本")).toBeTruthy();
      expect(await close()).toBe(false);
      expect(saveCanvasDocument).toHaveBeenCalledOnce();
      reload();
      await waitFor(() => expect(screen.queryByTitle("重新载入画布")).toBeNull());
      expect(confirm).toHaveBeenCalledTimes(3);
      expect(await close()).toBe(true);
      expect(saveCanvasDocument).toHaveBeenCalledOnce();
    } finally {
      confirm.mockRestore();
    }
  });

  it("blocks canvas changes until the current document has loaded and after a load error", async () => {
    let fail!: (error: Error) => void;
    const pending = new Promise<null>((_, reject) => { fail = reject; });
    const saveCanvasDocument = vi.fn();
    const { close } = await openEditor({ loadCanvasDocument: () => pending, saveCanvasDocument });
    fireEvent.keyDown(window, { key: "c", shiftKey: true, ctrlKey: true });
    const add = await screen.findByTitle("添加文本卡片") as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    await act(async () => { fail(new Error("invalid JSON")); });
    await screen.findByText(/invalid JSON/);
    expect(add.disabled).toBe(true);
    fireEvent.click(screen.getByTitle("适应全部内容"));
    expect(await close()).toBe(true);
    expect(saveCanvasDocument).not.toHaveBeenCalled();
  });

  it("opens narrow workspaces with the sidebar tucked away and restores the user's desktop layout", async () => {
    const width = window.innerWidth;
    const resize = (value: number) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value });
      fireEvent(window, new Event("resize"));
    };
    try {
      resize(390);
      const { container } = render(<KnowledgeWorkspace adapter={{
        canOpenVault: true, loadInitialVault: () => vault("compact"), openVault: async () => vault("compact")
      }} />);
      const sidebar = screen.getByRole("button", { name: "切换侧栏" });
      const isHidden = () => container.querySelector(".obsidian-shell")!.classList.contains("left-collapsed");
      expect(isHidden()).toBe(true);
      fireEvent.click(sidebar);
      expect(isHidden()).toBe(false);
      fireEvent.click(await screen.findByTitle("A.md"));
      expect(isHidden()).toBe(true);
      fireEvent.click(sidebar);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(isHidden()).toBe(true);
      resize(1400);
      expect(isHidden()).toBe(false);
      fireEvent.click(sidebar);
      resize(520);
      resize(1024);
      expect(isHidden()).toBe(true);
    } finally {
      resize(width);
    }
  });
});
