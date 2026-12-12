import { describe, expect, it, vi } from "vitest";
import { githubRepositorySlug, loadPublicGitHubVault, parseGitHubRepository } from "./githubVaultSource";

const API = "https://api.github.com/repos/owner/repo";
const RAW = "https://raw.githubusercontent.com/owner/repo";
const MANIFEST = `${RAW}/HEAD/.knowledge-agent-vault.json`;
const COMMIT = "a".repeat(40);
const TREE = "b".repeat(40);
const MiB = 1024 * 1024;

function apiFetch(tree: unknown, read: typeof fetch, branch = "main") {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === MANIFEST) return new Response(null, { status: 404 });
    if (url === API) return jsonResponse({ default_branch: branch, full_name: "owner/repo", private: false });
    if (url === `${API}/git/ref/heads/${branch}`) return jsonResponse({ object: { type: "commit", sha: COMMIT } });
    if (url.startsWith(`${API}/git/trees/`)) return jsonResponse(tree);
    return read(input, init);
  });
}

function manifestFetch(files: unknown[], read: typeof fetch, branch = "main") {
  return vi.fn<typeof fetch>(async (input, init) =>
    String(input) === MANIFEST ? jsonResponse({ version: 1, branch, files }) : read(input, init)
  );
}

function notePaths(count: number, size = 1) {
  return Array.from({ length: count }, (_, i) => ({ path: `note-${i}.md`, size }));
}

describe("GitHub public vault source", () => {
  it("parses repository slugs and GitHub homepage URLs", () => {
    expect(parseGitHubRepository("owner/repo")).toEqual({ owner: "owner", repo: "repo" });
    expect(parseGitHubRepository("https://github.com/owner/repo.git/")).toEqual({ owner: "owner", repo: "repo" });
    expect(githubRepositorySlug("https://github.com/owner/repo")).toBe("owner/repo");
  });

  it("rejects non-GitHub and non-repository URLs", () => {
    expect(() => parseGitHubRepository("https://example.com/owner/repo")).toThrow("只支持 github.com");
    expect(() => parseGitHubRepository("https://github.com/owner/repo/tree/main")).toThrow("仓库首页地址");
    expect(() => parseGitHubRepository("https://user@example.invalid@github.com/owner/repo")).toThrow();
    expect(() => parseGitHubRepository("../repo")).toThrow();
    expect(() => parseGitHubRepository("owner/..")).toThrow();
  });

  it("loads safe Markdown and excludes sensitive paths", async () => {
    const index = "# 索引\n\n[[知识/图论]]";
    const fetchMock = apiFetch({
      sha: TREE,
      truncated: false,
      tree: [
        { path: "00-索引.md", size: new TextEncoder().encode(index).length, type: "blob" },
        { path: "知识/图论.md", size: 8, type: "blob" },
        { path: "Secrets/token.md", size: 10, type: "blob" },
        { path: "assets/graph.png", size: 100, type: "blob" },
        { path: ".kb/internal.md", size: 1, type: "blob" },
        { path: "notes/.draft.md", size: 1, type: "blob" },
        { path: "link.md", size: 1, type: "blob", mode: "120000" }
      ]
    }, async (input) => {
      const url = String(input);
      if (url.endsWith("/00-%E7%B4%A2%E5%BC%95.md")) return new Response(index);
      if (url.endsWith("/%E7%9F%A5%E8%AF%86/%E5%9B%BE%E8%AE%BA.md")) return new Response("# 图论");
      return new Response("not found", { status: 404 });
    });

    const vault = await loadPublicGitHubVault("owner/repo", fetchMock);

    expect(vault.sourceKind).toBe("github-public");
    expect(vault.sourceName).toBe("github.com/owner/repo · main");
    expect(vault.files.map((file) => file.path)).toEqual(["00-索引.md", "知识/图论.md"]);
    expect(vault.safetyManifest.excluded.map((item) => item.path)).toEqual(
      expect.arrayContaining(["Secrets/token.md", ".kb/internal.md", "notes/.draft.md", "link.md"])
    );
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("pins both the tree and all bodies to a commit even if the branch moves to equal-size content", async () => {
    const fetchMock = apiFetch({
      sha: TREE, truncated: false, tree: notePaths(2).map((note) => ({ ...note, type: "blob" }))
    }, async (input) => new Response(String(input).startsWith(`${RAW}/${COMMIT}/`) ? "A" : "B"), "release/docs");

    const vault = await loadPublicGitHubVault("owner/repo", fetchMock);

    expect(vault.sourceName).toBe("github.com/owner/repo · release/docs");
    expect(vault.files.map((file) => file.content)).toEqual(["A", "A"]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      MANIFEST, API, `${API}/git/ref/heads/release/docs`, `${API}/git/trees/${COMMIT}?recursive=1`,
      `${RAW}/${COMMIT}/note-0.md`, `${RAW}/${COMMIT}/note-1.md`
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.credentials).toBe("omit");
      expect(init?.referrerPolicy).toBe("no-referrer");
      expect(init?.method ?? "GET").toBe("GET");
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
  });

  it("uses a repository manifest without spending anonymous GitHub API requests", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/HEAD/.knowledge-agent-vault.json")) {
        return jsonResponse({
          version: 1,
          branch: "main",
          files: [
            { path: "开始.md", size: 8 },
            { path: "密码/账号.md", size: 20 }
          ]
        });
      }
      if (url.endsWith("/%E5%BC%80%E5%A7%8B.md")) return new Response("# 开始");
      return new Response("not found", { status: 404 });
    });

    const vault = await loadPublicGitHubVault("owner/repo", fetchMock);

    expect(vault.files).toEqual([{ path: "开始.md", content: "# 开始" }]);
    expect(vault.safetyManifest.excluded.map((item) => item.path)).toContain("密码/账号.md");
    expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith("https://api.github.com"))).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([, init]) => init?.credentials === "omit")).toBe(true);
    expect(fetchMock.mock.calls[1][1]?.cache).toBe("no-store");
  });

  it("honors an immutable manifest ref without spending API requests", async () => {
    const fetchMock = manifestFetch(notePaths(2), async () => new Response("a"), COMMIT);
    await loadPublicGitHubVault("owner/repo", fetchMock);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      MANIFEST, `${RAW}/${COMMIT}/note-0.md`, `${RAW}/${COMMIT}/note-1.md`
    ]);
  });

  it("does not load a partial manifest or fall back to the API", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({ version: 1, branch: "main", truncated: true, files: [] })
    );
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(/不完整/);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects traversal paths declared by a repository manifest", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        version: 1,
        branch: "main",
        files: [{ path: "../outside.md", size: 20 }]
      })
    );

    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow("不安全路径");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports private or missing repositories without requesting content", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("{}", { status: 404 }));

    await expect(loadPublicGitHubVault("owner/private", fetchMock)).rejects.toThrow("没有找到这个公开仓库");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports anonymous API rate limits", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) =>
      String(input).includes("raw.githubusercontent.com")
        ? new Response("{}", { status: 404 })
        : new Response("{}", {
        status: 403,
        headers: { "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60) }
      })
    );

    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow("GitHub 匿名 API 请求已被限流");
  });

  it("refuses a truncated repository tree instead of showing an incomplete graph", async () => {
    const fetchMock = apiFetch({ truncated: true, tree: [] }, vi.fn());

    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow("不会读取不完整的知识库");
  });

  it.each([404, 429, 503])("does not fall back to a moving branch when ref lookup fails (%i)", async (status) => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(jsonResponse({ default_branch: "main", private: false }))
      .mockResolvedValueOnce(new Response(null, { status }));

    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(status === 429 ? /限流/ : String(status));
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([MANIFEST, API, `${API}/git/ref/heads/main`]);
  });

  it("requires a full commit id, never a tree id or a ref supplied as a sha", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(jsonResponse({ default_branch: "main", private: false }))
      .mockResolvedValueOnce(jsonResponse({ object: { type: "commit", sha: "main" } }));

    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(/提交/);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    { truncated: false },
    { tree: [{ path: "note.md", type: "blob" }] },
    { tree: [{ path: "note.md", type: "blob", size: -1 }] },
    { tree: [{ path: "/foo.md", type: "blob", size: 1 }] },
    { tree: [{ path: "ok/../foo.md", type: "blob", size: 1 }] },
    { tree: notePaths(2).map(() => ({ path: "same.md", type: "blob", size: 1 })) }
  ])("rejects malformed API trees before fetching notes: %j", async (tree) => {
    const read = vi.fn<typeof fetch>(async () => new Response("a"));
    await expect(loadPublicGitHubVault("owner/repo", apiFetch(tree, read))).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });

  it.each(["/note.md", "C:/note.md", "folder\\note.md", "folder//note.md", "n\u0000ote.md"])(
    "rejects a non-canonical manifest path %j before normalizing", async (path) => {
      const fetchMock = manifestFetch([{ path, size: 1 }], async () => new Response("a"));
      await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow("不安全路径");
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  );

  it.each(["..", "a/../b", "/main"])("rejects unsafe manifest ref %j", async (branch) => {
    const fetchMock = manifestFetch(notePaths(1), async () => new Response("a"), branch);
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    { count: 1, size: MiB + 1, message: "单篇" },
    { count: 501, size: 1, message: "500" },
    { count: 21, size: MiB, message: "总量" }
  ])("rejects an over-limit snapshot before reading any files ($message)", async ({ count, size, message }) => {
    const fetchMock = manifestFetch(notePaths(count, size), async () => new Response("a"));
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(message);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([403, 429])("reports HTTP %i on raw content without inventing a reset time", async (status) => {
    const fetchMock = manifestFetch(notePaths(1), async () => new Response(null, { status }));
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(/限流。$/);
  });

  it("rejects a partial response even if its byte count happens to match", async () => {
    const fetchMock = manifestFetch(notePaths(1), async () => new Response("a", { status: 206 }));
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow("206");
  });

  it.each(["", "abcd"])("checks actual bytes of both API and manifest notes (%j)", async (body) => {
    const read = async () => new Response(body);
    const tree = { tree: [{ path: "note.md", type: "blob", size: 3 }], truncated: false };
    for (const fetchMock of [apiFetch(tree, read), manifestFetch(notePaths(1, 3), read)]) {
      await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(/大小|字节/);
    }
  });

  it("counts the UTF-8 BOM and multibyte characters before decoding", async () => {
    const fetchMock = manifestFetch(notePaths(1, 6), async () => new Response("\uFEFF文"));
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).resolves.toMatchObject({
      files: [{ path: "note-0.md", content: "文" }]
    });
  });

  it.each([
    { size: MiB, message: "单篇" },
    { size: 1, message: "字节" }
  ])("stops a stream as soon as it exceeds $size bytes without Content-Length", async ({ size, message }) => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(size + 1)); },
      pull(controller) { controller.enqueue(new Uint8Array(1)); controller.close(); },
      cancel
    });
    const fetchMock = manifestFetch(notePaths(1, size), async () => new Response(stream));
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(message);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("limits parallel downloads and preserves sorted order", async () => {
    let active = 0;
    let peak = 0;
    const files = notePaths(18);
    const fetchMock = manifestFetch(files, async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return new Response("a");
    });
    const vault = await loadPublicGitHubVault("owner/repo", fetchMock);
    expect(peak).toBe(8);
    expect(vault.files.map((file) => file.path)).toEqual(files.map((item) => item.path).sort());
    expect(vault.safetyManifest.allowed.map((item) => item.path)).toEqual(vault.files.map((file) => file.path));
  });

  it("aborts the other downloads and stops the queue on a single missing file", async () => {
    const pending: AbortSignal[] = [];
    const fetchMock = manifestFetch(notePaths(20), async (input, init) => {
      if (String(input).endsWith("/note-0.md")) return new Response(null, { status: 404 });
      if (init?.signal) pending.push(init.signal);
      return new Response("a");
    });
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toThrow(/note-0.md.*404/);
    expect(pending).toHaveLength(7);
    expect(pending.every((signal) => signal.aborted)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(9);
  });

  it("honors cancellation before the first request and after a late successful response", async () => {
    const controller = new AbortController();
    const fetchMock = manifestFetch(notePaths(1), async () => {
      controller.abort();
      return new Response("a");
    });
    await expect(loadPublicGitHubVault("owner/repo", fetchMock, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await expect(loadPublicGitHubVault("owner/repo", fetchMock, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not relabel cancellation of a manifest stream as invalid JSON", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException("cancelled", "AbortError")); }
    })));
    await expect(loadPublicGitHubVault("owner/repo", fetchMock)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" }
  });
}
