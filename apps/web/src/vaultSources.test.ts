import { type NoteFile } from "@knowledge-agent/core";
import { createEmptyCanvasDocument } from "@knowledge-agent/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserFileSystemDirectoryHandle, BrowserFileSystemFileHandle } from "./browserTypes";
import {
  clearBrowserDirectoryVault,
  createWebVaultAdapter,
  filterSafeMarkdownFiles,
  isDirectoryPickerSupported,
  loadBrowserCanvasDocument,
  loadBrowserDirectoryVault,
  loadEmptyVault,
  saveBrowserCanvasDocument
} from "./vaultSources";

function file(name: string, content = ""): BrowserFileSystemFileHandle {
  return {
    kind: "file",
    name,
    getFile: vi.fn(async () => ({ lastModified: 0, text: async () => content }) as File),
    createWritable: vi.fn(async () => {
      let pending = "";
      return {
        async write(data: string) { pending = data; },
        async close() { content = pending; }
      };
    })
  };
}

function directory(name: string, ...entries: (BrowserFileSystemDirectoryHandle | BrowserFileSystemFileHandle)[]) {
  const canvas = file("canvas.json");
  const metadata: BrowserFileSystemDirectoryHandle = {
    kind: "directory",
    name: ".knowledge-agent",
    async *values() { yield canvas; },
    async getDirectoryHandle() { throw new Error("Unexpected nested directory"); },
    getFileHandle: vi.fn(async (path) => {
      if (path !== canvas.name) throw new Error("Unexpected file");
      return canvas;
    })
  };
  const root: BrowserFileSystemDirectoryHandle = {
    kind: "directory",
    name,
    values: vi.fn(async function* () { yield* entries; }),
    getDirectoryHandle: vi.fn(async (path) => {
      if (path !== metadata.name) throw new Error("Unexpected directory");
      return metadata;
    }),
    async getFileHandle() { throw new Error("Unexpected root file"); }
  };
  return { root, metadata, canvas };
}

function browser(root: BrowserFileSystemDirectoryHandle, search = "") {
  const location = new URL(`https://example.test/app${search}`);
  const showDirectoryPicker = vi.fn(async () => root);
  const replaceState = vi.fn((_state, _title, url) => { location.href = String(url); });
  const win = { location, history: { replaceState }, showDirectoryPicker } as unknown as Window;
  return { win, showDirectoryPicker, replaceState, location };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(clearBrowserDirectoryVault);

describe("web vault sources", () => {
  it("filters non-markdown and sensitive paths before indexing", () => {
    const files: NoteFile[] = [
      { path: "Inbox/Idea.md", content: "" },
      { path: "密码/账号密码.md", content: "" },
      { path: ".obsidian/workspace.json", content: "" },
      { path: "Assets/photo.png", content: "" },
      { path: "Secrets/token.md", content: "" }
    ];

    expect(filterSafeMarkdownFiles(files).map((file) => file.path)).toEqual(["Inbox/Idea.md"]);
  });

  it("starts without any built-in notes", () => {
    const vault = loadEmptyVault();

    expect(vault.sourceKind).toBe("empty");
    expect(vault.files).toHaveLength(0);
    expect(vault.safetyManifest.allowed).toHaveLength(0);
    expect(vault.safetyManifest.excluded).toHaveLength(0);
  });

  it("keeps an unsupported browser empty instead of injecting fallback documents", async () => {
    const vault = await loadBrowserDirectoryVault({} as Window);

    expect(vault.sourceKind).toBe("empty");
    expect(vault.files).toEqual([]);
    expect(vault.unsupportedReason).toContain("不支持文件夹选择器");
  });

  it("detects browser directory picker support from the supplied window object", () => {
    expect(isDirectoryPickerSupported({ showDirectoryPicker: async () => ({}) } as unknown as Window)).toBe(true);
    expect(isDirectoryPickerSupported({} as unknown as Window)).toBe(false);
  });

  it("calls the native picker with its window as the receiver", async () => {
    const { root } = directory("Research");
    const { win, showDirectoryPicker } = browser(root);
    showDirectoryPicker.mockImplementationOnce(async function (this: Window) {
      if (this !== win) throw new TypeError("Illegal invocation");
      return root;
    });

    await expect(loadBrowserDirectoryVault(win)).resolves.toMatchObject({ sourceName: root.name });
    expect(showDirectoryPicker).toHaveBeenCalledWith({ mode: "readwrite" });
  });

  it("persists only the canvas inside the selected local directory", async () => {
    const note = file("Project.md", "# Project");
    const { root, metadata, canvas } = directory("Research", note);
    const { win } = browser(root);
    await loadBrowserDirectoryVault(win);
    const document = createEmptyCanvasDocument("Research");
    await saveBrowserCanvasDocument(document);
    const reloaded = await loadBrowserCanvasDocument();

    expect(root.getDirectoryHandle).toHaveBeenCalledWith(".knowledge-agent", { create: true });
    expect(metadata.getFileHandle).toHaveBeenCalledWith("canvas.json", { create: true });
    expect(note.createWritable).not.toHaveBeenCalled();
    expect(canvas.createWritable).toHaveBeenCalledOnce();
    expect(reloaded?.id).toBe(document.id);
    expect(reloaded?.name).toBe("Research");
  });

  it("does not commit a failed canvas write by closing the stream", async () => {
    const { root, canvas } = directory("Research");
    const close = vi.fn(async () => undefined);
    vi.mocked(canvas.createWritable).mockResolvedValueOnce({
      async write() { throw new Error("Write failed"); },
      close
    });
    await loadBrowserDirectoryVault(browser(root).win);
    await expect(saveBrowserCanvasDocument(createEmptyCanvasDocument())).rejects.toThrow("Write failed");
    expect(close).not.toHaveBeenCalled();
  });

  it("keeps the last writable directory on cancellation and failed Markdown reads", async () => {
    const previous = directory("First");
    const brokenNote = file("Broken.md");
    vi.mocked(brokenNote.getFile).mockRejectedValue(new Error("Read failed"));
    const broken = directory("Broken", file("Good.md"), brokenNote);
    const { win, showDirectoryPicker } = browser(previous.root);
    await loadBrowserDirectoryVault(win);
    const cancelled = new DOMException("Cancelled", "AbortError");
    showDirectoryPicker.mockRejectedValueOnce(cancelled).mockResolvedValueOnce(broken.root);

    await expect(loadBrowserDirectoryVault(win)).rejects.toMatchObject({ name: "AbortError" });
    await saveBrowserCanvasDocument(createEmptyCanvasDocument("First"));
    await expect(loadBrowserDirectoryVault(win)).rejects.toThrow("Read failed");
    await saveBrowserCanvasDocument(createEmptyCanvasDocument("First"));

    expect(previous.canvas.createWritable).toHaveBeenCalledTimes(2);
    expect(broken.root.getDirectoryHandle).not.toHaveBeenCalled();
  });

  it("does not publish a directory when the very first scan fails", async () => {
    const { root } = directory("First");
    vi.mocked(root.values).mockImplementationOnce(() => { throw new Error("Permission denied"); });
    await expect(loadBrowserDirectoryVault(browser(root).win)).rejects.toThrow("Permission denied");
    await expect(loadBrowserCanvasDocument()).resolves.toBeNull();
    await expect(saveBrowserCanvasDocument(createEmptyCanvasDocument())).rejects.toThrow("本地");
    expect(root.getDirectoryHandle).not.toHaveBeenCalled();
  });

  it("skips sensitive directories before enumeration and unsafe files before opening", async () => {
    const hidden = directory(".knowledge-agent", file("Internal.md"));
    const blocked = directory("Secrets", file("Draft.md"));
    const unsafe = file("账号.md");
    const image = file("Preview.png");
    const notes = directory("Notes", blocked.root, unsafe, image, file("Public.MD", "ok"));
    const { root } = directory("Research", hidden.root, notes.root);
    const vault = await loadBrowserDirectoryVault(browser(root).win);

    expect(vault.files).toMatchObject([{ path: "Notes/Public.MD", content: "ok" }]);
    expect(hidden.root.values).not.toHaveBeenCalled();
    expect(blocked.root.values).not.toHaveBeenCalled();
    expect(unsafe.getFile).not.toHaveBeenCalled();
    expect(image.getFile).not.toHaveBeenCalled();
    expect(vault.safetyManifest.excluded.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([".knowledge-agent", "Notes/Secrets", "Notes/账号.md"])
    );
  });

  it("does not enter or enable canvas writes to a directly selected sensitive directory", async () => {
    const { root } = directory("Secrets", file("Draft.md"));
    await expect(loadBrowserDirectoryVault(browser(root).win)).rejects.toThrow();
    await expect(saveBrowserCanvasDocument(createEmptyCanvasDocument())).rejects.toThrow("本地");
    expect(root.values).not.toHaveBeenCalled();
    expect(root.getDirectoryHandle).not.toHaveBeenCalled();
  });
});

describe("web vault adapter", () => {
  function publicManifest() {
    return Response.json({ version: 1, branch: "main", files: [{ path: "Intro.md", size: 3 }] });
  }

  it("isolates same-name directories per adapter and directs new saves to the selected handle", async () => {
    const first = directory("Research");
    const second = directory("Research");
    const third = directory("Research");
    const local = browser(first.root);
    const a = createWebVaultAdapter(local.win);
    const b = createWebVaultAdapter(local.win);
    const draft = createEmptyCanvasDocument("A");
    const other = createEmptyCanvasDocument("B");

    await a.openVault();
    local.showDirectoryPicker.mockResolvedValueOnce(second.root);
    await b.openVault();
    await a.saveCanvasDocument(draft);
    await b.saveCanvasDocument(other);
    await expect(a.loadCanvasDocument()).resolves.toMatchObject({ id: draft.id });
    await expect(b.loadCanvasDocument()).resolves.toMatchObject({ id: other.id });

    local.showDirectoryPicker.mockResolvedValueOnce(third.root);
    await a.openVault();
    await a.saveCanvasDocument(createEmptyCanvasDocument("C"));
    expect(first.canvas.createWritable).toHaveBeenCalledOnce();
    expect(second.canvas.createWritable).toHaveBeenCalledOnce();
    expect(third.canvas.createWritable).toHaveBeenCalledOnce();
    expect(a).not.toHaveProperty("writeChanges");
    expect(a).not.toHaveProperty("moveNotes");
  });

  it("pins in-flight canvas reads and writes to their starting directory", async () => {
    const original = directory("First");
    const latest = directory("Second");
    const { win, showDirectoryPicker } = browser(original.root);
    const adapter = createWebVaultAdapter(win);
    await adapter.openVault();
    const metadata = deferred<BrowserFileSystemDirectoryHandle>();
    vi.mocked(original.root.getDirectoryHandle).mockReturnValue(metadata.promise);
    vi.mocked(original.canvas.getFile).mockResolvedValue(await file("canvas.json", "{}").getFile());
    const reading = adapter.loadCanvasDocument();
    const writing = adapter.saveCanvasDocument(createEmptyCanvasDocument("First"));
    showDirectoryPicker.mockResolvedValueOnce(latest.root);
    await adapter.openVault();
    metadata.resolve(original.metadata);
    await expect(reading).resolves.toMatchObject({ name: "First" });
    await writing;
    expect(original.canvas.createWritable).toHaveBeenCalledOnce();
    expect(latest.root.getDirectoryHandle).not.toHaveBeenCalled();
  });

  it("keeps the local canvas on failed GitHub loads and detaches it only on success", async () => {
    const local = directory("Research");
    const { win, location, showDirectoryPicker } = browser(local.root, "?view=graph#topic");
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(publicManifest())
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(publicManifest())
      .mockResolvedValueOnce(new Response("abc"));
    const adapter = createWebVaultAdapter(win, fetchMock);
    const draft = createEmptyCanvasDocument("Research");
    await adapter.openVault();

    await expect(adapter.openPublicGitHubRepo("owner/repo")).rejects.toThrow("503");
    expect(location.search).toBe("?view=graph");
    await adapter.saveCanvasDocument(draft);
    await expect(adapter.loadCanvasDocument()).resolves.toMatchObject({ id: draft.id });

    const vault = await adapter.openPublicGitHubRepo("https://github.com/owner/repo.git");
    expect(vault.sourceKind).toBe("github-public");
    expect(location.searchParams.get("repo")).toBe("owner/repo");
    expect(location.hash).toBe("#topic");
    await expect(adapter.loadCanvasDocument()).resolves.toBeNull();
    await expect(adapter.saveCanvasDocument(draft)).rejects.toThrow("本地");

    showDirectoryPicker.mockRejectedValueOnce(new DOMException("Cancelled", "AbortError"));
    await expect(adapter.openVault()).rejects.toMatchObject({ name: "AbortError" });
    expect(location.searchParams.get("repo")).toBe("owner/repo");
    await expect(adapter.saveCanvasDocument(draft)).rejects.toThrow("本地");
    expect(local.canvas.createWritable).toHaveBeenCalledOnce();
    await adapter.openVault();
    expect(location.search).toBe("?view=graph");
    await expect(adapter.loadCanvasDocument()).resolves.toMatchObject({ id: draft.id });
  });

  it("starts read-only for a repo link and never changes the URL during initial load", async () => {
    const { win, showDirectoryPicker, replaceState } = browser(directory("Local").root, "?repo=owner/repo");
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(publicManifest())
      .mockResolvedValueOnce(new Response("abc"));
    const adapter = createWebVaultAdapter(win, fetchMock);
    await expect(adapter.loadInitialVault()).resolves.toMatchObject({ sourceKind: "github-public" });
    await expect(adapter.saveCanvasDocument(createEmptyCanvasDocument())).rejects.toThrow("本地");
    expect(replaceState).not.toHaveBeenCalled();
    expect(showDirectoryPicker).not.toHaveBeenCalled();
  });

  it("does not commit a directory when URL replacement fails", async () => {
    const first = directory("First");
    const next = directory("Next");
    const { win, showDirectoryPicker, replaceState } = browser(first.root);
    const adapter = createWebVaultAdapter(win);
    await adapter.openVault();
    showDirectoryPicker.mockResolvedValueOnce(next.root);
    replaceState.mockImplementationOnce(() => { throw new Error("History failed"); });
    await expect(adapter.openVault()).rejects.toThrow("History failed");
    await adapter.saveCanvasDocument(createEmptyCanvasDocument("First"));
    expect(first.canvas.createWritable).toHaveBeenCalledOnce();
    expect(next.root.getDirectoryHandle).not.toHaveBeenCalled();
  });

  it("does not let a late directory scan take writes back from a newer selection", async () => {
    const original = directory("Original");
    const slowNote = file("Slow.md");
    const started = deferred<void>();
    const pending = deferred<File>();
    vi.mocked(slowNote.getFile).mockImplementationOnce(async () => {
      started.resolve();
      return pending.promise;
    });
    const slow = directory("Slow", slowNote);
    const latest = directory("Latest");
    const { win, showDirectoryPicker } = browser(original.root);
    const adapter = createWebVaultAdapter(win);
    await adapter.openVault();
    showDirectoryPicker.mockResolvedValueOnce(slow.root).mockResolvedValueOnce(latest.root);
    const opening = adapter.openVault();
    await started.promise;
    await adapter.saveCanvasDocument(createEmptyCanvasDocument("Original"));
    await adapter.openVault();
    pending.resolve(await file("Slow.md").getFile());
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    await adapter.saveCanvasDocument(createEmptyCanvasDocument("Latest"));
    expect(original.canvas.createWritable).toHaveBeenCalledOnce();
    expect(slow.root.getDirectoryHandle).not.toHaveBeenCalled();
    expect(latest.canvas.createWritable).toHaveBeenCalledOnce();
  });

  it("ignores a late GitHub result after opening a local vault", async () => {
    const local = directory("Latest");
    const { win, location } = browser(local.root);
    const response = deferred<Response>();
    const fetchMock = vi.fn<typeof fetch>()
      .mockReturnValueOnce(response.promise)
      .mockResolvedValueOnce(new Response("abc"));
    const adapter = createWebVaultAdapter(win, fetchMock);
    const opening = adapter.openPublicGitHubRepo("owner/repo");
    await adapter.openVault();
    response.resolve(publicManifest());
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(location.searchParams.has("repo")).toBe(false);
    await adapter.saveCanvasDocument(createEmptyCanvasDocument("Latest"));
    expect(local.canvas.createWritable).toHaveBeenCalledOnce();
  });
});
