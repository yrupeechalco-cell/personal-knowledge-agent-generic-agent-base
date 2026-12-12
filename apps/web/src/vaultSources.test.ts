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

function file(name: string, content: BlobPart = ""): BrowserFileSystemFileHandle {
  return {
    kind: "file",
    name,
    getFile: vi.fn(async () => new File([content], name, { lastModified: 0 })),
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
      const child = entries.find((entry) => entry.name === path);
      if (child?.kind === "directory") return child;
      if (path !== metadata.name) throw new Error("Unexpected directory");
      return metadata;
    }),
    getFileHandle: vi.fn(async (path) => {
      const child = entries.find((entry) => entry.name === path);
      if (child?.kind !== "file") throw new Error("Unexpected root file");
      return child;
    })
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

function selectedFile(path: string, content: BlobPart = "") {
  const name = path.split(/[\\/]/).at(-1)!;
  const file = new File([content], name, { lastModified: 0 });
  return Object.assign(file, {
    webkitRelativePath: path === name ? "" : path,
    arrayBuffer: vi.fn(file.arrayBuffer.bind(file)),
    text: vi.fn(file.text.bind(file))
  });
}

function inputBrowser(root = directory("Previous").root, folders = true, search = "") {
  const local = browser(root, search);
  const input = Object.assign(new EventTarget(), {
    type: "text", multiple: false, accept: "", files: [] as File[], click: vi.fn(),
    ...(folders ? { webkitdirectory: false } : {})
  });
  input.click.mockImplementation(() => input.dispatchEvent(new Event("change")));
  const createElement = vi.fn(() => input);
  const win: Window = Object.assign(new EventTarget(), local.win, {
    document: { createElement }, File, showDirectoryPicker: undefined, setTimeout, clearTimeout
  });
  return { ...local, win, input, createElement };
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

  it("does not clobber another tab's canvas or save over a file removed outside the app", async () => {
    const { root, canvas } = directory("Shared");
    const adapter = createWebVaultAdapter(browser(root).win);
    await adapter.openVault();
    const original = createEmptyCanvasDocument("Original");
    await adapter.saveCanvasDocument(original);
    await adapter.loadCanvasDocument();
    const external = createEmptyCanvasDocument("External");
    const stream = await canvas.createWritable();
    await stream.write(JSON.stringify(external));
    await stream.close();
    await expect(adapter.saveCanvasDocument(original)).rejects.toThrow("已变更");
    expect(await adapter.loadCanvasDocument()).toEqual(external);
    vi.mocked(root.getDirectoryHandle).mockRejectedValueOnce(new DOMException("gone", "NotFoundError"));
    await expect(adapter.saveCanvasDocument(original)).rejects.toThrow("已变更");
    expect(canvas.createWritable).toHaveBeenCalledTimes(2);
  });

  it("aborts a pending stream when the file changes during a write", async () => {
    const { root, canvas } = directory("Shared");
    const adapter = createWebVaultAdapter(browser(root).win);
    await adapter.openVault();
    const document = createEmptyCanvasDocument("First");
    await adapter.saveCanvasDocument(document);
    const otherTab = await canvas.createWritable();
    const close = vi.fn(async () => undefined);
    const abort = vi.fn(async () => undefined);
    vi.mocked(canvas.createWritable).mockResolvedValueOnce({
      async write() {
        await otherTab.write(JSON.stringify({ ...document, name: "Second" }));
        await otherTab.close();
      },
      abort, close
    });
    await expect(adapter.saveCanvasDocument(document)).rejects.toThrow("已变更");
    expect(close).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledOnce();
    expect((await adapter.loadCanvasDocument())?.name).toEqual("Second");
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

  it("reads only the root .kbignore before opening notes or descending into ignored directories", async () => {
    const rules = file(".kbignore", "\uFEFF# test\r\nArchive/\n*.draft.md\nSecrets\n/OnlyHere");
    const nested = file(".kbignore", "!invalid");
    const archive = directory("archive", file("Old.md"));
    const blocked = directory("Secrets");
    const draft = file("New.DRAFT.md");
    const kept = file("Note.md", "ok");
    const notes = directory("Notes", archive.root, nested, draft, directory("OnlyHere", kept).root);
    const root = directory("Lab", notes.root, blocked.root, rules).root;
    const fetchMock = vi.fn<typeof fetch>();
    const vault = await createWebVaultAdapter(browser(root).win, fetchMock).openVault();
    expect(vault.files).toMatchObject([{ path: "Notes/OnlyHere/Note.md", content: "ok" }]);
    expect(rules.getFile).toHaveBeenCalledBefore(vi.mocked(kept.getFile));
    expect(nested.getFile).not.toHaveBeenCalled();
    expect(archive.root.values).not.toHaveBeenCalled();
    expect(draft.getFile).not.toHaveBeenCalled();
    expect(blocked.root.values).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(vault.safetyManifest.excluded).toEqual(expect.arrayContaining([
      { path: "Notes/archive", allowed: false, reason: ".kbignore" },
      { path: "Notes/New.DRAFT.md", allowed: false, reason: ".kbignore" },
      { path: "Secrets", allowed: false, reason: "sensitive keyword: secret" }
    ]));
  });

  it("isolates invalid bytes and NUL in a directory without mistaking a real replacement character for corruption", async () => {
    const root = directory("Lab", file("A.md", new Uint8Array([0xc3, 0x28])),
      file("B.md", "a\0b"), file("C.md", "\uFEFF\uFFFD")).root;
    const vault = await loadBrowserDirectoryVault(browser(root).win);
    expect(vault.files).toMatchObject([{ path: "C.md", content: "\uFEFF\uFFFD" }]);
    expect(vault.safetyManifest.allowed.map(({ path }) => path)).toEqual(["C.md"]);
    expect(vault.safetyManifest.excluded).toEqual([
      { path: "A.md", allowed: false, reason: "unreadable" },
      { path: "B.md", allowed: false, reason: "unreadable" }
    ]);
  });

  it("does not open a note when a root .kbignore is unsafe or cannot be read", async () => {
    const note = file("Good.md");
    const broken = file(".kbignore");
    vi.mocked(broken.getFile).mockRejectedValueOnce(new Error("No access"));
    for (const rules of [
      broken, file(".kbignore", "!no"), file(".kbignore", new Uint8Array([0xff])),
      file(".kbignore", "\uFEFF#" + "a".repeat(65533)), directory(".kbignore").root
    ]) {
      const root = directory("Lab", note, rules).root;
      await expect(loadBrowserDirectoryVault(browser(root).win)).rejects.toThrow(".kbignore");
    }
    expect(note.getFile).not.toHaveBeenCalled();
  });
});

describe("local file snapshots", () => {
  it("does not probe a file input or retry when the native picker is available", async () => {
    const { win, createElement, showDirectoryPicker } = inputBrowser();
    Object.assign(win, { showDirectoryPicker });
    const adapter = createWebVaultAdapter(win);
    showDirectoryPicker.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
    await expect(adapter.openVault()).rejects.toMatchObject({ name: "NotAllowedError" });
    expect(await adapter.openVault()).not.toHaveProperty("snapshotOnly");
    expect(createElement).not.toHaveBeenCalled();
  });

  it("only offers the fallback with a usable file input", () => {
    const { win, createElement } = inputBrowser();
    expect(createWebVaultAdapter(win).canOpenVault).toBe(true);
    createElement.mockReturnValueOnce({} as ReturnType<typeof createElement>);
    expect(createWebVaultAdapter(win).canOpenVault).toBe(false);
    Object.assign(win, { File: undefined });
    expect(createWebVaultAdapter(win).canOpenVault).toBe(false);
    expect(createWebVaultAdapter({} as Window).canOpenVault).toBe(false);
  });

  it("opens only on demand, strips one safe root and checks paths before reading any contents", async () => {
    const { win, input } = inputBrowser();
    const fetchMock = vi.fn<typeof fetch>();
    const adapter = createWebVaultAdapter(win, fetchMock);
    const skipped = [
      "Lab/.knowledge-agent/Internal.md", "Lab/Secrets/Plan.md", "Lab/账号.md",
      "Lab/../Outside.md", "Lab/.env.md", "Lab/Media.png"
    ].map((path) => selectedFile(path));
    input.files = [selectedFile("Lab/Notes/B/Same.MD", "b"), ...skipped, selectedFile("Lab/Notes/A/Same.md", "a")];
    await expect(adapter.loadInitialVault()).resolves.toMatchObject({ sourceKind: "empty" });
    expect(input.click).not.toHaveBeenCalled();

    const vault = await adapter.openVault();
    expect(input).toMatchObject({ type: "file", multiple: true, webkitdirectory: true });
    expect(input.click).toHaveBeenCalledOnce();
    expect(vault).toMatchObject({
      sourceKind: "browser-directory", snapshotOnly: true, sourceName: "Lab",
      files: [
        { path: "Notes/A/Same.md", content: "a", modifiedAt: new Date(0).toISOString() },
        { path: "Notes/B/Same.MD", content: "b" }
      ]
    });
    expect(vault.safetyManifest.allowed.map(({ path }) => path).sort()).toEqual(["Notes/A/Same.md", "Notes/B/Same.MD"]);
    expect(vault.safetyManifest.excluded.map(({ path }) => path)).toEqual(
      expect.arrayContaining([".knowledge-agent/Internal.md", "Secrets/Plan.md", "账号.md", "../Outside.md", ".env.md"])
    );
    for (const item of skipped) {
      expect(item.text).not.toHaveBeenCalled();
      expect(item.arrayBuffer).not.toHaveBeenCalled();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("applies .kbignore relative to the snapshot root and never reads excluded or nested rule files", async () => {
    const { win, input } = inputBrowser();
    const rules = selectedFile("Lab/.kbignore", "\uFEFF# comment\nlab/**/x?.md\n**/hide\n/OnlyHere\n资料/");
    const kept = selectedFile("Lab/sub/OnlyHere/ok.md", "好");
    const skipped = ["lab/x文.md", "lab/a/x𠮷.md", "sub/hide/a.md", "OnlyHere/a.md", "sub/资料/a.md", "sub/.kbignore"]
      .map((path) => selectedFile("Lab/" + path, "!bad"));
    input.files = [kept, ...skipped, rules];
    const vault = await loadBrowserDirectoryVault(win);
    expect(vault.files).toMatchObject([{ path: "sub/OnlyHere/ok.md", content: "好" }]);
    expect(rules.arrayBuffer).toHaveBeenCalledBefore(kept.arrayBuffer);
    expect(vault.safetyManifest.excluded).toHaveLength(5);
    expect(vault.safetyManifest.excluded.every(({ reason }) => reason === ".kbignore")).toBe(true);
    for (const entry of skipped) {
      expect(entry.arrayBuffer).not.toHaveBeenCalled();
      expect(entry.text).not.toHaveBeenCalled();
    }
  });

  it("handles a flat snapshot with corrupt notes, but never falls back on bad rules", async () => {
    const { win, input } = inputBrowser(undefined, false);
    const good = selectedFile("Good.md", "ok");
    const ignored = selectedFile("bad.draft.md");
    const broken = selectedFile(".kbignore");
    broken.arrayBuffer.mockRejectedValueOnce(new Error("No access"));
    for (const rule of [broken, selectedFile(".kbignore", "x//y"), selectedFile(".kbignore", new Uint8Array([0xff]))]) {
      input.files = [good, rule];
      await expect(loadBrowserDirectoryVault(win)).rejects.toThrow(".kbignore");
    }
    expect(good.arrayBuffer).not.toHaveBeenCalled();
    input.files = [
      selectedFile("Bad.md", new Uint8Array([0xe4])), selectedFile("Nul.md", "\0"),
      good, ignored, selectedFile(".kbignore", "*.draft.md")
    ];
    const vault = await loadBrowserDirectoryVault(win);
    expect(ignored.arrayBuffer).not.toHaveBeenCalled();
    expect(vault.files).toMatchObject([{ path: "Good.md", content: "ok" }]);
    expect(vault.safetyManifest.allowed.map(({ path }) => path)).toEqual(["Good.md"]);
    expect(vault.safetyManifest.excluded).toEqual(expect.arrayContaining([
      { path: "Bad.md", allowed: false, reason: "unreadable" },
      { path: "Nul.md", allowed: false, reason: "unreadable" },
      { path: "bad.draft.md", allowed: false, reason: ".kbignore" }
    ]));
  });

  it("refuses partial, duplicate or non-file snapshot rules before touching notes", async () => {
    const { win, input } = inputBrowser();
    const good = selectedFile("Lab/Good.md");
    const partial = selectedFile("Lab/.kbignore", "Good.md");
    partial.arrayBuffer.mockResolvedValueOnce(new ArrayBuffer(0));
    for (const rules of [
      [partial],
      [selectedFile("Lab/.kbignore"), selectedFile("Lab/.KBIGNORE")],
      [selectedFile("Lab/.kbignore/other.md")]
    ]) {
      input.files = [good, ...rules];
      await expect(loadBrowserDirectoryVault(win)).rejects.toThrow(".kbignore");
    }
    expect(good.arrayBuffer).not.toHaveBeenCalled();
  });

  it("accepts multiple Markdown files without directory support and never merges separate roots", async () => {
    const { win, input } = inputBrowser(undefined, false);
    input.files = [selectedFile("Z.md"), selectedFile("A.MD")];
    const vault = await loadBrowserDirectoryVault(win);
    expect(input).toMatchObject({ type: "file", multiple: true, accept: ".md" });
    expect(input).not.toHaveProperty("webkitdirectory");
    expect(vault).toMatchObject({ sourceKind: "browser-directory", snapshotOnly: true });
    expect(vault.files.map(({ path }) => path)).toEqual(["A.MD", "Z.md"]);

    input.files = [selectedFile("One/Note.md"), selectedFile("Two/Note.md")];
    const multi = await loadBrowserDirectoryVault(win);
    expect(multi.files.map(({ path }) => path)).toEqual(["One/Note.md", "Two/Note.md"]);
  });

  it("rejects a sensitive root and ambiguous paths without reading them", async () => {
    const { win, input } = inputBrowser();
    const blocked = selectedFile("Secrets/Notes/Good.md");
    input.files = [blocked];
    await expect(loadBrowserDirectoryVault(win)).rejects.toThrow("安全规则");
    expect(blocked.text).not.toHaveBeenCalled();
    expect(blocked.arrayBuffer).not.toHaveBeenCalled();

    const duplicates = [selectedFile("Idea.md"), selectedFile("idea.MD")];
    input.files = duplicates;
    await expect(loadBrowserDirectoryVault(win)).rejects.toThrow("重复");
    for (const duplicate of duplicates) {
      expect(duplicate.text).not.toHaveBeenCalled();
      expect(duplicate.arrayBuffer).not.toHaveBeenCalled();
    }
  });

  it("never reads absolute or mismatched paths or switches to a selection without safe notes", async () => {
    const { win, input, replaceState } = inputBrowser();
    const adapter = createWebVaultAdapter(win);
    for (const note of [
      selectedFile("C:\\Lab\\Note.md"),
      Object.assign(selectedFile("Secret.md"), { webkitRelativePath: "Lab/Visible.md" })
    ]) {
      input.files = [note];
      await expect(adapter.openVault()).rejects.toThrow("路径");
      expect(note.text).not.toHaveBeenCalled();
      expect(note.arrayBuffer).not.toHaveBeenCalled();
    }
    input.files = [selectedFile("Lab/Preview.png"), selectedFile("Lab/Secrets/Plan.md")];
    await expect(adapter.openVault()).rejects.toThrow("Markdown");
    expect(replaceState).not.toHaveBeenCalled();
  });

  it("handles pickers that only return focus on cancel and clears the timer on change", async () => {
    vi.useFakeTimers();
    try {
      const { win, input } = inputBrowser();
      input.click.mockImplementationOnce(() => win.dispatchEvent(new Event("focus")));
      const cancelled = expect(loadBrowserDirectoryVault(win)).rejects.toMatchObject({ name: "AbortError" });
      await vi.runAllTimersAsync();
      await cancelled;
      input.click.mockImplementationOnce(() => {
        win.dispatchEvent(new Event("focus"));
        input.files = [selectedFile("Lab/Note.md")];
        input.dispatchEvent(new Event("change"));
      });
      await expect(loadBrowserDirectoryVault(win)).resolves.toMatchObject({ sourceName: "Lab" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the prior canvas and URL until the entire snapshot has committed", async () => {
    const previous = directory("Lab");
    const { win, input, showDirectoryPicker, replaceState, location } = inputBrowser(previous.root, true, "?view=graph#topic");
    Object.assign(win, { showDirectoryPicker });
    const adapter = createWebVaultAdapter(win);
    await adapter.openVault();
    const document = createEmptyCanvasDocument("Lab");
    await adapter.saveCanvasDocument(document);
    Object.assign(win, { showDirectoryPicker: undefined });
    location.searchParams.set("repo", "owner/repo");

    input.click.mockImplementationOnce(() => input.dispatchEvent(new Event("cancel")));
    await expect(adapter.openVault()).rejects.toMatchObject({ name: "AbortError" });
    await expect(adapter.openVault()).rejects.toMatchObject({ name: "AbortError" });
    input.click.mockImplementationOnce(() => { throw new Error("Picker failed"); });
    await expect(adapter.openVault()).rejects.toThrow("Picker failed");
    const broken = selectedFile("Lab/Broken.md");
    broken.arrayBuffer.mockRejectedValueOnce(new Error("Read failed"));
    input.files = [selectedFile("Lab/Good.md"), broken];
    await expect(adapter.openVault()).rejects.toThrow("Read failed");
    replaceState.mockImplementationOnce(() => { throw new Error("History failed"); });
    await expect(adapter.openVault()).rejects.toThrow("History failed");
    expect(location.searchParams.get("repo")).toBe("owner/repo");
    await adapter.saveCanvasDocument(document);
    await expect(adapter.loadCanvasDocument()).resolves.toMatchObject({ id: document.id });

    await expect(adapter.openVault()).resolves.toMatchObject({ snapshotOnly: true, sourceName: "Lab" });
    expect(location.search).toBe("?view=graph");
    expect(location.hash).toBe("#topic");
    await expect(adapter.loadCanvasDocument()).resolves.toBeNull();
    await expect(adapter.saveCanvasDocument(document)).rejects.toThrow("本地");
    expect(previous.canvas.createWritable).toHaveBeenCalledTimes(2);
  });

  it("never reattaches a late writable directory after switching to a snapshot", async () => {
    const old = directory("Old");
    const { win, input, showDirectoryPicker, replaceState } = inputBrowser(old.root);
    const pending = deferred<BrowserFileSystemDirectoryHandle>();
    showDirectoryPicker.mockReturnValueOnce(pending.promise);
    Object.assign(win, { showDirectoryPicker });
    const adapter = createWebVaultAdapter(win);
    const opening = adapter.openVault();
    Object.assign(win, { showDirectoryPicker: undefined });
    input.files = [selectedFile("Lab/Note.md")];
    await adapter.openVault();
    pending.resolve(old.root);
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(replaceState).toHaveBeenCalledOnce();
    await expect(adapter.saveCanvasDocument(createEmptyCanvasDocument())).rejects.toThrow("本地");
    expect(old.root.getDirectoryHandle).not.toHaveBeenCalled();
  });

  it("does not let a late snapshot detach a newer writable directory", async () => {
    const latest = directory("Latest");
    const { win, input, showDirectoryPicker } = inputBrowser(latest.root);
    const pending = deferred<ArrayBuffer>();
    const note = selectedFile("Lab/Note.md");
    note.arrayBuffer.mockReturnValueOnce(pending.promise);
    input.files = [note];
    const adapter = createWebVaultAdapter(win);
    const opening = adapter.openVault();
    Object.assign(win, { showDirectoryPicker });
    await adapter.openVault();
    pending.resolve(new TextEncoder().encode("late").buffer);
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    await adapter.saveCanvasDocument(createEmptyCanvasDocument("Latest"));
    expect(latest.canvas.createWritable).toHaveBeenCalledOnce();
  });
});

describe("local vault images", () => {
  it("opens only the requested relative image on demand without creating files", async () => {
    const bytes = new Uint8Array([0, 255, 7]);
    const image = file("示例 1.JpEg", bytes);
    const other = file("Other.png");
    const assets = directory("Assets", image, other).root;
    const root = directory("Lab", file("Note.md"), assets).root;
    const adapter = createWebVaultAdapter(browser(root).win);
    const vault = await adapter.openVault();
    expect(vault.files.map(({ path }) => path)).toEqual(["Note.md"]);
    expect(image.getFile).not.toHaveBeenCalled();
    await expect(adapter.readVaultImage("Assets/示例 1.JpEg")).resolves.toEqual(bytes);
    expect(root.getDirectoryHandle).toHaveBeenCalledWith("Assets");
    expect(assets.getFileHandle).toHaveBeenCalledWith(image.name);
    expect(other.getFile).not.toHaveBeenCalled();
    expect(image.createWritable).not.toHaveBeenCalled();
  });

  it("rejects unsafe or non-explicit image paths before any filesystem lookup", async () => {
    const root = directory("Lab").root;
    const adapter = createWebVaultAdapter(browser(root).win);
    await adapter.openVault();
    for (const path of [
      "", "/a.png", "a.png/", "./a.png", "../a.png", "d/../a.png", "d/./a.png", "d//a.png",
      "d\\a.png", "D:/a.png", "d/C:a.png", "//host/a.png", "https://host/a.png", "a.md:x.png",
      "d/%2e%2e/a.png", "d%2fa.png", "d\0/a.png", "a\n.png", "d./a.png", "d /a.png", " a.png",
      "CON.png", "d*/a.png", "a?b.png", "a#b.png", ".kb/a.png", ".git/a.png", "Secrets/a.png",
      "d/账号.png", "a.svg", "a.png.exe", "a.md", "a", ".jpg"
    ]) {
      await expect(adapter.readVaultImage(path), path).rejects.toThrow();
    }
    expect(root.values).toHaveBeenCalledOnce();
    expect(root.getDirectoryHandle).not.toHaveBeenCalled();
    expect(root.getFileHandle).not.toHaveBeenCalled();
  });

  it("rechecks root rules including new, changed, ambiguous and invalid .kbignore files", async () => {
    const image = file("a.gif", "a");
    const assets = directory("Assets", image).root;
    const root = directory("Lab", assets).root;
    const adapter = createWebVaultAdapter(browser(root).win);
    await adapter.openVault();
    const rule = file(".KBIGNORE", "assets/");
    const entries = [assets, rule];
    vi.mocked(root.values).mockImplementation(async function* () { yield* entries; });
    const read = () => adapter.readVaultImage("Assets/a.gif");
    await expect(read()).rejects.toThrow(".kbignore");
    vi.mocked(rule.getFile).mockResolvedValueOnce(new File(["!bad"], rule.name));
    await expect(read()).rejects.toThrow(".kbignore");
    entries.push(file(".kbignore"));
    await expect(read()).rejects.toThrow(".kbignore");
    expect(root.getDirectoryHandle).not.toHaveBeenCalled();
    expect(image.getFile).not.toHaveBeenCalled();
    entries.pop();
    vi.mocked(rule.getFile).mockResolvedValueOnce(new File([""], rule.name));
    await expect(read()).resolves.toEqual(new Uint8Array([97]));
  });

  it("keeps image files private to the selected snapshot and rechecks its rules on every request", async () => {
    const { win, input } = inputBrowser();
    const adapter = createWebVaultAdapter(win);
    const rules = selectedFile("Lab/.kbignore", "b.jpg");
    const image = selectedFile("Lab/d/b.JPG", "b");
    const blocked = selectedFile("Lab/Secrets/c.png");
    const ambiguous = [selectedFile("Lab/d/a.webp"), selectedFile("Lab/d/a.webp")];
    const malformed = selectedFile("Lab/d//bad.png");
    input.files = [selectedFile("Lab/n.md"), image, blocked, ...ambiguous, malformed, rules];
    const vault = await adapter.openVault();
    expect(vault).toMatchObject({ snapshotOnly: true, files: [{ path: "n.md" }] });
    expect(vault).not.toHaveProperty("images");
    expect(image.arrayBuffer).not.toHaveBeenCalled();
    input.files = [selectedFile("Lab/d/b.JPG", "x")];
    for (const path of ["d/b.JPG", "b.JPG", "Lab/d/b.JPG", "Secrets/c.png", "d/a.webp", "d/bad.png"]) {
      await expect(adapter.readVaultImage(path)).rejects.toThrow();
    }
    for (const item of [image, blocked, ...ambiguous, malformed]) expect(item.arrayBuffer).not.toHaveBeenCalled();
    rules.arrayBuffer.mockResolvedValueOnce(new TextEncoder().encode("c.jpg").buffer);
    await expect(adapter.readVaultImage("d/b.JPG")).resolves.toEqual(new Uint8Array([98]));
    await expect(adapter.readVaultImage("d/b.JPG")).rejects.toThrow(".kbignore");
    expect(image.arrayBuffer).toHaveBeenCalledOnce();
    await expect(adapter.saveCanvasDocument(createEmptyCanvasDocument())).rejects.toThrow("本地");
  });

  it("enforces the inclusive 8 MiB limit before reading and checks the actual byte count", async () => {
    const { win, input } = inputBrowser();
    const adapter = createWebVaultAdapter(win);
    const limit = 8 * 1024 * 1024;
    const large = selectedFile("Lab/large.png");
    Object.defineProperty(large, "size", { value: limit + 1 });
    const exact = selectedFile("Lab/exact.WeBp", new Uint8Array(limit));
    const partial = selectedFile("Lab/partial.jpg", "abc");
    partial.arrayBuffer.mockResolvedValueOnce(new ArrayBuffer(1));
    input.files = [selectedFile("Lab/n.md"), large, exact, partial];
    await adapter.openVault();
    await expect(adapter.readVaultImage("large.png")).rejects.toThrow("8 MiB");
    expect(large.arrayBuffer).not.toHaveBeenCalled();
    await expect(adapter.readVaultImage("partial.jpg")).rejects.toThrow();
    await expect(adapter.readVaultImage("exact.WeBp")).resolves.toHaveLength(limit);
  });

  it("aborts pending reads on same-name switches and never falls back to another selection", async () => {
    const old = file("a.png", "a");
    const { win, input, showDirectoryPicker } = inputBrowser(directory("Lab", old).root);
    Object.assign(win, { showDirectoryPicker });
    const adapter = createWebVaultAdapter(win);
    await adapter.openVault();
    const started = deferred<void>();
    const pending = deferred<File>();
    vi.mocked(old.getFile).mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const reading = adapter.readVaultImage("a.png");
    await started.promise;
    Object.assign(win, { showDirectoryPicker: undefined });
    const next = selectedFile("Lab/a.png", "b");
    input.files = [selectedFile("Lab/n.md"), next];
    await adapter.openVault();
    const stale = selectedFile("Lab/a.png", "a");
    pending.resolve(stale);
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(stale.arrayBuffer).not.toHaveBeenCalled();
    expect(next.arrayBuffer).not.toHaveBeenCalled();
    await expect(adapter.readVaultImage("a.png")).resolves.toEqual(new Uint8Array([98]));
    input.files = [selectedFile("Lab/n.md")];
    await adapter.openVault();
    await expect(adapter.readVaultImage("a.png")).rejects.toThrow();
    expect(next.arrayBuffer).toHaveBeenCalledOnce();
  });

  it("discards bytes that arrive after a folder switch and isolates other adapters", async () => {
    const old = file("a.png", "a");
    const next = file("a.png", "b");
    const { win, showDirectoryPicker } = browser(directory("Lab", old).root);
    const first = createWebVaultAdapter(win);
    const second = createWebVaultAdapter(win);
    await first.openVault();
    await second.openVault();
    const started = deferred<void>();
    const pending = deferred<ArrayBuffer>();
    const image = selectedFile("a.png", "a");
    image.arrayBuffer.mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    vi.mocked(old.getFile).mockResolvedValueOnce(image);
    const reading = first.readVaultImage("a.png");
    await started.promise;
    showDirectoryPicker.mockResolvedValueOnce(directory("Lab", next).root);
    await first.openVault();
    pending.resolve(new Uint8Array([97]).buffer);
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(next.getFile).not.toHaveBeenCalled();
    await expect(first.readVaultImage("a.png")).resolves.toEqual(new Uint8Array([98]));
    await expect(second.readVaultImage("a.png")).resolves.toEqual(new Uint8Array([97]));
  });

  it("stops before reading a late rule file from the previous folder", async () => {
    const rule = file(".kbignore");
    const old = file("a.png", "a");
    const next = file("a.png", "b");
    const { win, showDirectoryPicker } = browser(directory("Lab", rule, old).root);
    const adapter = createWebVaultAdapter(win);
    await adapter.openVault();
    const started = deferred<void>();
    const pending = deferred<File>();
    vi.mocked(rule.getFile).mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const reading = adapter.readVaultImage("a.png");
    await started.promise;
    showDirectoryPicker.mockResolvedValueOnce(directory("Lab", next).root);
    await adapter.openVault();
    const late = selectedFile(".kbignore");
    pending.resolve(late);
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(late.arrayBuffer).not.toHaveBeenCalled();
    expect(old.getFile).not.toHaveBeenCalled();
    expect(next.getFile).not.toHaveBeenCalled();
  });

  it("does not treat several snapshot roots as one image library", async () => {
    const { win, input } = inputBrowser();
    const image = selectedFile("Two/a.png", "a");
    input.files = [selectedFile("One/n.md"), image, selectedFile("Two/.kbignore", "*.png")];
    const adapter = createWebVaultAdapter(win);
    await adapter.openVault();
    await expect(adapter.readVaultImage("Two/a.png")).rejects.toThrow();
    expect(image.arrayBuffer).not.toHaveBeenCalled();
  });
});

describe("web vault adapter", () => {
  function publicManifest() {
    return Response.json({ version: 1, branch: "main", files: [{ path: "Intro.md", size: 3 }] });
  }

  it("detaches snapshot images for empty and public sources including the demo", async () => {
    const { win, input } = inputBrowser();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(publicManifest())
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response("abc"));
    const adapter = createWebVaultAdapter(win, fetchMock);
    const image = selectedFile("Lab/a.png", "a");
    input.files = [selectedFile("Lab/n.md"), image];
    await adapter.openVault();
    await adapter.loadInitialVault();
    await expect(adapter.readVaultImage("a.png")).rejects.toThrow();
    await adapter.openVault();
    await adapter.openPublicGitHubRepo("owner/demo");
    await expect(adapter.readVaultImage("a.png")).rejects.toThrow();
    expect(image.arrayBuffer).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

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
    const saved = createEmptyCanvasDocument("First");
    vi.mocked(original.canvas.getFile).mockResolvedValue(await file("canvas.json", JSON.stringify(saved)).getFile());
    await adapter.loadCanvasDocument();
    const metadata = deferred<BrowserFileSystemDirectoryHandle>();
    vi.mocked(original.root.getDirectoryHandle).mockReturnValue(metadata.promise);
    const reading = adapter.loadCanvasDocument();
    const writing = adapter.saveCanvasDocument(createEmptyCanvasDocument("First"));
    showDirectoryPicker.mockResolvedValueOnce(latest.root);
    await adapter.openVault();
    metadata.resolve(original.metadata);
    await expect(reading).resolves.toEqual(saved);
    await writing;
    expect(original.canvas.createWritable).toHaveBeenCalledOnce();
    expect(latest.root.getDirectoryHandle).not.toHaveBeenCalled();
  });

  it("rejects a malformed stored canvas instead of returning a blank replacement", async () => {
    const { root, canvas } = directory("Library");
    const adapter = createWebVaultAdapter(browser(root).win);
    await adapter.openVault();
    vi.mocked(canvas.getFile).mockResolvedValue(await file("canvas.json", "{}").getFile());
    await expect(adapter.loadCanvasDocument()).rejects.toThrow("画布");
    expect(canvas.createWritable).not.toHaveBeenCalled();
  });

  it("keeps the local canvas on failed GitHub loads and detaches it only on success", async () => {
    const local = directory("Research");
    const { win, location, showDirectoryPicker } = browser(local.root, "?view=graph#topic");
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(publicManifest())
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(publicManifest())
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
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
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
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
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    response.resolve(publicManifest());
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    expect(location.searchParams.has("repo")).toBe(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    await adapter.saveCanvasDocument(createEmptyCanvasDocument("Latest"));
    expect(local.canvas.createWritable).toHaveBeenCalledOnce();
  });
});
