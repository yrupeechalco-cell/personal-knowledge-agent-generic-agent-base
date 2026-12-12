import { invoke } from "@tauri-apps/api/core";
import { createEmptyCanvasDocument } from "@knowledge-agent/ui";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDesktopWorkspaceAdapter, writeChangesToVault } from "./desktopWorkspaceAdapter";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn()
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn()
}));

const windowControlMocks = vi.hoisted(() => ({
  onCloseRequested: vi.fn(),
  close: vi.fn(),
  minimize: vi.fn(),
  startDragging: vi.fn(),
  toggleMaximize: vi.fn()
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: vi.fn(() => windowControlMocks)
}));

const invokeMock = vi.mocked(invoke);
const getCurrentWindowMock = vi.mocked(getCurrentWindow);

const snapshot = (files: { path: string; content: string }[] = []) => ({ files, excluded: [] });

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(listen).mockReset();
});

describe("desktop workspace startup", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    getCurrentWindowMock.mockClear();
    Object.values(windowControlMocks).forEach((mock) => mock.mockReset());
  });

  it("reads vault images from the active local folder only, dropping stale replies", async () => {
    const adapter = createDesktopWorkspaceAdapter();
    await expect(adapter.readVaultImage!("图.png")).rejects.toThrow();
    expect(invokeMock).not.toHaveBeenCalled();
    invokeMock.mockResolvedValueOnce({ vaultPath: "A" }).mockResolvedValueOnce(snapshot());
    await adapter.loadInitialVault();
    invokeMock.mockResolvedValueOnce(new Uint8Array([137, 80]).buffer);
    expect([...await adapter.readVaultImage!("assets/图.png")]).toEqual([137, 80]);
    expect(invokeMock).toHaveBeenLastCalledWith("read_vault_image", { root: "A", path: "assets/图.png" });
    let resolve!: (result: ArrayBuffer) => void;
    invokeMock.mockImplementationOnce(() => new Promise<ArrayBuffer>((done) => { resolve = done; }));
    const reading = adapter.readVaultImage!("图.png");
    invokeMock.mockResolvedValueOnce("B").mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(undefined);
    await adapter.openVault();
    resolve(new ArrayBuffer(4));
    await expect(reading).rejects.toThrow();
  });

  it("selects original images only on an explicit model capability signal", async () => {
    const adapter = createDesktopWorkspaceAdapter();
    await adapter.selectAgentAttachments!();
    expect(invokeMock).toHaveBeenLastCalledWith("select_agent_attachments", { originalImages: false });
    await adapter.selectAgentAttachments!(true);
    expect(invokeMock).toHaveBeenLastCalledWith("select_agent_attachments", { originalImages: true });
  });

  it("pins the disk revision through successive canvas saves and clears it on vault switch", async () => {
    const adapter = createDesktopWorkspaceAdapter();
    const document = createEmptyCanvasDocument("A");
    invokeMock.mockResolvedValueOnce({ vaultPath: "A" }).mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce({ document, revision: "r1" })
      .mockResolvedValueOnce("r2").mockRejectedValueOnce("conflict").mockResolvedValueOnce("r3");
    await adapter.loadInitialVault();
    await expect(adapter.loadCanvasDocument!()).resolves.toEqual(document);
    await adapter.saveCanvasDocument!(document);
    expect(invokeMock).toHaveBeenLastCalledWith("save_canvas_document", { root: "A", document, expectedRevision: "r1" });
    await expect(adapter.saveCanvasDocument!(document)).rejects.toBe("conflict");
    await adapter.saveCanvasDocument!(document);
    expect(invokeMock).toHaveBeenLastCalledWith("save_canvas_document", { root: "A", document, expectedRevision: "r2" });
    invokeMock.mockResolvedValueOnce("B").mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(undefined);
    await adapter.openVault();
    await adapter.saveCanvasDocument!(document);
    expect(invokeMock).toHaveBeenLastCalledWith("save_canvas_document", { root: "B", document, expectedRevision: null });
  });

  it("connects the shared chrome controls to the active Tauri window", async () => {
    const controls = createDesktopWorkspaceAdapter().windowControls;

    await controls?.minimize();
    await controls?.toggleMaximize();
    await controls?.startDragging();
    await controls?.close();

    expect(windowControlMocks.minimize).toHaveBeenCalledOnce();
    expect(windowControlMocks.toggleMaximize).toHaveBeenCalledOnce();
    expect(windowControlMocks.startDragging).toHaveBeenCalledOnce();
    expect(windowControlMocks.close).toHaveBeenCalledOnce();
  });

  it("only lets the native window close after the workspace reports success", async () => {
    const controls = createDesktopWorkspaceAdapter().windowControls!;
    const prepare = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce("disk full").mockResolvedValueOnce(true);
    await controls.onCloseRequested!(prepare);
    const [onClose] = windowControlMocks.onCloseRequested.mock.calls[0];
    const preventDefault = vi.fn();
    await onClose({ preventDefault });
    await onClose({ preventDefault });
    await onClose({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });

  it("identifies exactly which changes reached disk before a partial batch failure", async () => {
    const first = { kind: "created" as const, path: "A.md", after: "one" };
    invokeMock.mockResolvedValueOnce(undefined).mockRejectedValueOnce("B.md was modified");
    await expect(writeChangesToVault("F:\\Test", [
      first,
      { kind: "modified", path: "B.md", before: "two", after: "next" },
      { kind: "deleted", path: "C.md", before: "three" }
    ])).rejects.toMatchObject({ completed: [first], message: expect.stringContaining("B.md") });
    expect(invokeMock).toHaveBeenCalledTimes(2);
  });

  it("opens an empty workspace when a new installation has no saved vault", async () => {
    invokeMock.mockResolvedValueOnce({});

    const vault = await createDesktopWorkspaceAdapter().loadInitialVault();

    expect(vault.sourceKind).toBe("empty");
    expect(vault.files).toEqual([]);
    expect(vault.safetyManifest.allowed).toEqual([]);
    expect(vault.unsupportedReason).toContain("请选择一个本地知识库文件夹");
  });

  it("does not inject fallback notes when desktop settings cannot be read", async () => {
    invokeMock.mockRejectedValueOnce(new Error("settings unavailable"));

    const vault = await createDesktopWorkspaceAdapter().loadInitialVault();

    expect(vault.sourceKind).toBe("empty");
    expect(vault.files).toEqual([]);
    expect(vault.unsupportedReason).toContain("settings unavailable");
  });

  it("reports excluded entries without indexing them or replacing the whole library", async () => {
    const excluded = [{ path: "Archive", allowed: false, reason: ".kbignore" }, { path: "broken.md", allowed: false, reason: "unreadable" }];
    invokeMock.mockResolvedValueOnce({ vaultPath: "Library" }).mockResolvedValueOnce({
      files: [{ path: "ok.md", content: "readable" }], excluded
    });
    const vault = await createDesktopWorkspaceAdapter().loadInitialVault();
    expect(vault.safetyManifest.excluded).toEqual(excluded);
    expect(vault.safetyManifest.allowed.map((item) => item.path)).toEqual(["ok.md"]);
    expect(vault.files).toHaveLength(1);
  });

  it("keeps a failed scan distinct from reading the settings file", async () => {
    invokeMock.mockResolvedValueOnce({ vaultPath: "Library" }).mockRejectedValueOnce("invalid .kbignore");
    const vault = await createDesktopWorkspaceAdapter().loadInitialVault();
    expect(vault.sourceKind).toBe("empty");
    expect(vault.unsupportedReason).toContain("invalid .kbignore");
    expect(vault.unsupportedReason).not.toContain("桌面设置");
  });

  it("reports watcher failures and resumes after fixing the ignore file", async () => {
    vi.useFakeTimers();
    const adapter = createDesktopWorkspaceAdapter();
    vi.mocked(listen).mockResolvedValue(() => undefined);
    invokeMock.mockResolvedValueOnce({ vaultPath: "Library" }).mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(undefined).mockRejectedValueOnce("invalid .kbignore").mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(undefined);
    await adapter.loadInitialVault();
    const refresh = vi.fn();
    const failed = vi.fn();
    const stop = await adapter.watchVault!(refresh, failed);
    const notify = () => vi.mocked(listen).mock.calls[0][1]({ event: "vault-changed", id: 1, payload: { root: "Library", paths: [".kbignore"] } });
    notify();
    await vi.advanceTimersByTimeAsync(250);
    expect(failed).toHaveBeenCalledWith("invalid .kbignore");
    expect(refresh).not.toHaveBeenCalled();
    notify();
    await vi.advanceTimersByTimeAsync(250);
    expect(refresh).toHaveBeenCalledOnce();
    stop();
  });

  it("routes note moves through the atomic desktop command before reloading", async () => {
    invokeMock.mockImplementation(async (command) => {
      if (command === "load_app_settings") return { vaultPath: "F:\\Knowledge" };
      if (command === "load_vault_snapshot") {
        return snapshot([{ path: "new/topic.md", content: "# Topic" }]);
      }
      if (command === "list_trash_entries") return [];
      if (command === "move_notes_atomic") return undefined;
      throw new Error(`unexpected command: ${command}`);
    });
    const adapter = createDesktopWorkspaceAdapter();
    await adapter.loadInitialVault();

    const result = await adapter.moveNotes?.([
      { from: "old/topic.md", to: "new/topic.md" }
    ]);

    expect(invokeMock).toHaveBeenCalledWith("move_notes_atomic", {
      root: "F:\\Knowledge",
      moves: [{ from: "old/topic.md", to: "new/topic.md" }]
    });
    expect(result?.files?.map((file) => file.path)).toEqual(["new/topic.md"]);
    expect(result?.message).toContain("原子事务");

    const edits = [{ path: "Index.md", before: "[[new/topic]]", after: "[[topic]]" }];
    await adapter.moveNotes?.([{ from: "new/topic.md", to: "topic.md" }], edits);
    expect(invokeMock).toHaveBeenCalledWith("move_notes_atomic", {
      root: "F:\\Knowledge", moves: [{ from: "new/topic.md", to: "topic.md" }], edits
    });
  });

  it("returns the exact collision path chosen by the restore command", async () => {
    const adapter = createDesktopWorkspaceAdapter();
    const restoredPath = "folder/A restored 2.MD";
    const files = [
      { path: "folder/A.MD", content: "current" },
      { path: "folder/A restored 1.MD", content: "other" },
      { path: restoredPath, content: "old" }
    ];
    invokeMock.mockResolvedValueOnce({ vaultPath: "test" }).mockResolvedValueOnce(snapshot(files.slice(0, 2)))
      .mockResolvedValueOnce(restoredPath).mockResolvedValueOnce(snapshot(files)).mockResolvedValueOnce([]);
    await adapter.loadInitialVault();

    await expect(adapter.restoreTrashEntry!("entry")).resolves.toMatchObject({
      restoredPath, files, trashEntries: []
    });
    expect(invokeMock).toHaveBeenCalledWith("restore_trash_entry", { root: "test", id: "entry" });
  });

  it.each(["load_vault_snapshot", "list_trash_entries"])("identifies an already restored note when %s fails", async (command) => {
    const adapter = createDesktopWorkspaceAdapter();
    const restoredPath = "folder/A restored 1.md";
    invokeMock.mockResolvedValueOnce({ vaultPath: "test" }).mockResolvedValueOnce(snapshot())
      .mockResolvedValueOnce(restoredPath);
    if (command === "list_trash_entries") invokeMock.mockResolvedValueOnce(snapshot());
    invokeMock.mockRejectedValueOnce("reload failed");
    await adapter.loadInitialVault();

    await expect(adapter.restoreTrashEntry!("entry")).rejects.toMatchObject({
      name: "TrashRestoreReloadError", restoredPath, cause: "reload failed",
      message: expect.stringContaining(restoredPath)
    });
    expect(invokeMock).toHaveBeenLastCalledWith(command, { root: "test" });
  });

  it("passes through a failed restore command without reloading", async () => {
    const adapter = createDesktopWorkspaceAdapter();
    invokeMock.mockResolvedValueOnce({ vaultPath: "test" }).mockResolvedValueOnce(snapshot())
      .mockRejectedValueOnce("restore failed");
    await adapter.loadInitialVault();

    await expect(adapter.restoreTrashEntry!("entry")).rejects.toBe("restore failed");
    expect(invokeMock).toHaveBeenLastCalledWith("restore_trash_entry", { root: "test", id: "entry" });
  });

  it("loads the real local Codex connection status", async () => {
    invokeMock.mockResolvedValueOnce({
      available: true,
      authenticated: true,
      planType: "plus",
      models: []
    });

    const status = await createDesktopWorkspaceAdapter().loadCodexStatus?.();

    expect(invokeMock).toHaveBeenCalledWith("codex_status");
    expect(status?.authenticated).toBe(true);
  });

  it("keeps the working folder and last successful path if the newly selected folder fails to load", async () => {
    const adapter = createDesktopWorkspaceAdapter();
    invokeMock.mockImplementation(async (command, args) => {
      if (command === "load_app_settings") return { vaultPath: "old" };
      if (command === "select_vault_dir") return "unreadable";
      if (command === "load_vault_snapshot" && (args as {root: string}).root === "unreadable") throw new Error("unavailable");
      return command === "load_vault_snapshot" ? snapshot() : [];
    });
    await adapter.loadInitialVault();
    await expect(adapter.openVault()).rejects.toThrow("unavailable");
    expect(invokeMock.mock.calls.some(([command]) => command === "save_app_settings")).toBe(false);
    await adapter.writeChanges?.([{ path: "a.md", kind: "created", after: "new" }]);
    expect(invokeMock).toHaveBeenCalledWith("save_note", expect.objectContaining({ root: "old", createOnly: true }));
  });

  it("never lets a slow watcher reload redirect a later edit to the previous vault", async () => {
    vi.useFakeTimers();
    const adapter = createDesktopWorkspaceAdapter();
    const refresh = vi.fn();
    let complete: (files: ReturnType<typeof snapshot>) => void = () => undefined;
    const oldRead = new Promise<ReturnType<typeof snapshot>>((resolve) => { complete = resolve; });
    let delay = false;
    vi.mocked(listen).mockResolvedValue(() => undefined);
    invokeMock.mockImplementation(async (command, args) => {
      if (command === "load_app_settings") return { vaultPath: "old" };
      if (command === "select_vault_dir") return "new";
      if (command === "load_vault_snapshot" && delay && (args as {root: string}).root === "old") return oldRead;
      return command === "load_vault_snapshot" ? snapshot() : [];
    });
    await adapter.loadInitialVault();
    const stop = await adapter.watchVault!(refresh);
    delay = true;
    vi.mocked(listen).mock.calls[0][1]({ event: "vault-changed", id: 1, payload: { root: "old", paths: ["a.md"] } });
    await vi.advanceTimersByTimeAsync(250);
    await adapter.openVault();
    complete(snapshot());
    await vi.advanceTimersByTimeAsync(1);
    await adapter.writeChanges?.([
      { path: "a.md", kind: "modified", before: "", after: "revision" },
      { path: "b.md", kind: "deleted", before: "original" }
    ]);
    expect(refresh).not.toHaveBeenCalled();
    expect(invokeMock).toHaveBeenCalledWith("save_note", expect.objectContaining({root: "new", expectedContent: ""}));
    expect(invokeMock).toHaveBeenCalledWith("delete_note", expect.objectContaining({root: "new", expectedContent: "original"}));
    stop();
  });

  it("keeps separate window adapters isolated, including read-only or disconnected windows", async () => {
    invokeMock.mockResolvedValueOnce({ vaultPath: "A" }).mockResolvedValueOnce(snapshot());
    await createDesktopWorkspaceAdapter().loadInitialVault();
    const other = createDesktopWorkspaceAdapter();
    await expect(other.writeChanges!([{ path: "test.md", kind: "created", after: "" }])).rejects.toThrow();
    expect(invokeMock.mock.calls.some(([command]) => command === "save_note")).toBe(false);
  });

  it("routes Codex models to the Codex App Server commands", async () => {
    invokeMock
      .mockResolvedValueOnce("Codex reply")
      .mockResolvedValueOnce({ content: "Codex turn", toolCalls: [] });
    const adapter = createDesktopWorkspaceAdapter();
    const request = {
      system: "Answer directly",
      messages: [{
        id: "message-1",
        role: "user" as const,
        content: "Hello",
        createdAt: "2026-07-31T00:00:00.000Z"
      }],
      model: "codex:gpt-5.4"
    };

    await adapter.runModel?.(request);
    await adapter.runModelTurn?.(request);

    expect(invokeMock).toHaveBeenNthCalledWith(1, "codex_chat_completion", { request });
    expect(invokeMock).toHaveBeenNthCalledWith(2, "codex_tool_completion", { request });
  });
});
