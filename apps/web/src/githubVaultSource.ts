import {
  isMarkdownFile,
  normalizePath,
  safetyDecisionForPath,
  type NoteFile,
  type SafetyManifest
} from "@knowledge-agent/core";
import type { LoadedVault } from "@knowledge-agent/workspace";

const GITHUB_API = "https://api.github.com";
const GITHUB_RAW = "https://raw.githubusercontent.com";
const MAX_MARKDOWN_FILES = 500;
const MAX_NOTE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const RAW_FETCH_CONCURRENCY = 8;
const STATIC_MANIFEST_FILE = ".knowledge-agent-vault.json";
const COMMIT_SHA = /^[a-f0-9]{40}$/i;

export const OFFICIAL_DEMO_REPOSITORY = "yrupeechalco-cell/knowledge-agent-public-demo-vault";

export interface GitHubRepositoryRef {
  owner: string;
  repo: string;
}

interface GitHubRepositoryResponse {
  default_branch?: string;
  full_name?: string;
  private?: boolean;
}

interface GitHubTreeItem {
  path?: string;
  size?: number;
  type?: string;
  mode?: string;
}

interface GitHubHeadResponse {
  object?: { type?: string; sha?: string };
}

interface GitHubTreeResponse {
  tree?: GitHubTreeItem[];
  truncated?: boolean;
}

interface PublicVaultManifest {
  version?: number;
  branch?: string;
  truncated?: boolean;
  files?: Array<{ path?: string; size?: number }>;
}

interface GitHubVaultListing {
  branch: string;
  ref: string;
  fullName: string;
  markdownItems: GitHubTreeItem[];
}

interface MarkdownItem {
  path: string;
  size: number;
}

export function parseGitHubRepository(value: string): GitHubRepositoryRef {
  const input = value.trim();
  if (!input) throw new Error("请输入 GitHub 公开仓库地址或 owner/repo。");

  let path = input;
  if (/^https?:\/\//i.test(input)) {
    let url: URL;
    try {
      url = new URL(input);
    } catch {
      throw new Error("GitHub 仓库地址格式不正确。");
    }
    if (url.hostname.toLowerCase() !== "github.com" && url.hostname.toLowerCase() !== "www.github.com") {
      throw new Error("当前只支持 github.com 的公开仓库。");
    }
    if (url.username || url.password) throw new Error("GitHub 仓库地址格式不正确。");
    path = url.pathname;
  }

  const segments = path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (segments.length !== 2) {
    throw new Error("请填写仓库首页地址，例如 https://github.com/owner/repo。");
  }

  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, "");
  const validSegment = /^(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
  if (!owner || !repo || !validSegment.test(owner) || !validSegment.test(repo)) {
    throw new Error("GitHub 仓库名称包含不支持的字符。");
  }
  return { owner, repo };
}

export function githubRepositorySlug(value: string): string {
  const { owner, repo } = parseGitHubRepository(value);
  return `${owner}/${repo}`;
}

export async function loadPublicGitHubVault(
  repository: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<LoadedVault> {
  const { owner, repo } = parseGitHubRepository(repository);
  const controller = new AbortController();
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const request: typeof fetch = async (input, init) => {
    requestSignal.throwIfAborted();
    const response = await fetchImpl(input, {
      ...init,
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: requestSignal
    });
    requestSignal.throwIfAborted();
    if (response.status !== 200 || response.headers.has("content-range")) {
      void response.body?.cancel().catch(() => {});
    }
    if (response.status === 403 || response.status === 429) {
      const reset = new Date(Number(response.headers.get("x-ratelimit-reset")) * 1000);
      const resetHint = reset.getTime() > Date.now() ? `，可在 ${reset.toLocaleTimeString()} 后重试` : "";
      throw new Error(`GitHub 匿名 API 请求已被限流${resetHint}。`);
    }
    if (response.status === 206 || response.headers.has("content-range")) {
      throw new Error(`GitHub 返回了不完整的内容（HTTP ${response.status}）。`);
    }
    return response;
  };

  const listing =
    (await tryLoadStaticManifest(owner, repo, request)) ??
    (await loadGitHubApiListing(owner, repo, request));
  const { branch, ref, fullName, markdownItems } = listing;
  const { safetyManifest, allowedItems } = selectMarkdownItems(markdownItems);

  if (allowedItems.length > MAX_MARKDOWN_FILES) {
    throw new Error(`公开仓库包含 ${allowedItems.length} 篇安全 Markdown，超过网页端 ${MAX_MARKDOWN_FILES} 篇读取上限。`);
  }
  const totalBytes = allowedItems.reduce((total, item) => total + item.size, 0);
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new Error(`公开仓库 Markdown 总量约 ${formatMiB(totalBytes)} MiB，超过网页端 ${formatMiB(MAX_TOTAL_BYTES)} MiB 读取上限。`);
  }

  const rawRoot = `${GITHUB_RAW}/${owner}/${repo}/${encodeURIComponent(ref)}`;
  const cache = COMMIT_SHA.test(ref) ? "default" : "no-store";
  const files = new Array<NoteFile>(allowedItems.length);
  let nextIndex = 0;
  async function readNotes() {
    try {
      while (nextIndex < allowedItems.length && !requestSignal.aborted) {
        const index = nextIndex++;
        const item = allowedItems[index];
        const response = await request(`${rawRoot}/${encodePath(item.path)}`, { cache });
        if (response.status !== 200) throw new Error(`读取 ${item.path} 失败（HTTP ${response.status}）。`);
        files[index] = { path: item.path, content: await readGitHubText(response, item) };
      }
    } catch (error) {
      controller.abort(error);
      throw error;
    }
  }
  await Promise.all(Array.from({ length: Math.min(RAW_FETCH_CONCURRENCY, allowedItems.length) }, readNotes));
  requestSignal.throwIfAborted();

  return {
    files,
    sourceName: `github.com/${fullName} · ${branch}`,
    sourceKind: "github-public",
    safetyManifest
  };
}

async function tryLoadStaticManifest(
  owner: string,
  repo: string,
  fetchImpl: typeof fetch
): Promise<GitHubVaultListing | null> {
  const url = `${GITHUB_RAW}/${owner}/${repo}/HEAD/${STATIC_MANIFEST_FILE}`;
  const response = await fetchImpl(url, { cache: "no-store" });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new Error(`读取公开知识库清单失败（HTTP ${response.status}）。`);

  const text = await readGitHubText(response);
  let manifest: PublicVaultManifest;
  try {
    manifest = JSON.parse(text) as PublicVaultManifest;
  } catch {
    throw new Error(`公开知识库的 ${STATIC_MANIFEST_FILE} 不是有效 JSON。`);
  }
  const branch = typeof manifest?.branch === "string" ? manifest.branch.trim() : "";
  if (manifest?.version !== 1 || !isSafeRelativePath(branch) || !Array.isArray(manifest.files)) {
    throw new Error(`公开知识库的 ${STATIC_MANIFEST_FILE} 格式不受支持。`);
  }
  if (manifest.truncated) throw new Error("GitHub 返回的仓库文件树不完整。");

  // Version 1 manifests supply their own ref and sizes without a GitHub API lookup.
  return {
    branch,
    ref: branch,
    fullName: `${owner}/${repo}`,
    markdownItems: manifest.files
  };
}

async function loadGitHubApiListing(
  owner: string,
  repo: string,
  fetchImpl: typeof fetch
): Promise<GitHubVaultListing> {
  const api = `${GITHUB_API}/repos/${owner}/${repo}`;
  const repositoryResponse = await githubJson<GitHubRepositoryResponse>(
    api, fetchImpl, "没有找到这个公开仓库。请检查地址；私有仓库在未登录时也会返回 404。"
  );
  if (repositoryResponse.private) {
    throw new Error("这个仓库不是公开仓库；Web 只读入口不会请求私人仓库权限。");
  }

  const branch = repositoryResponse.default_branch;
  if (typeof branch !== "string" || !isSafeRelativePath(branch)) throw new Error("GitHub 没有返回仓库默认分支。");
  // The recursive tree response identifies a tree, not a commit usable on the raw host.
  const head = await githubJson<GitHubHeadResponse>(`${api}/git/ref/heads/${encodePath(branch)}`, fetchImpl);
  const commit = head?.object?.sha;
  if (head?.object?.type !== "commit" || typeof commit !== "string" || !COMMIT_SHA.test(commit)) {
    throw new Error("GitHub 没有返回默认分支的有效提交。");
  }
  const treeResponse = await githubJson<GitHubTreeResponse>(
    `${api}/git/trees/${commit}?recursive=1`,
    fetchImpl
  );
  if (treeResponse?.truncated) {
    throw new Error("仓库文件树超过 GitHub 递归接口上限，当前版本不会读取不完整的知识库。");
  }
  if (!Array.isArray(treeResponse?.tree) || treeResponse.tree.some((item) =>
    typeof item?.path !== "string" || !item.type || !["blob", "tree", "commit"].includes(item.type)
  )) {
    throw new Error("GitHub 返回的仓库文件树不完整。");
  }

  return {
    branch,
    ref: commit,
    fullName: repositoryResponse.full_name || `${owner}/${repo}`,
    markdownItems: treeResponse.tree.filter((item) => item.type === "blob" && isMarkdownFile(item.path!))
  };
}

function isSafeRelativePath(path: string): boolean {
  return normalizePath(path) === path && !/^[A-Za-z]:|[\x00-\x1f\x7f]/.test(path)
    && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

function selectMarkdownItems(items: GitHubTreeItem[]) {
  const safetyManifest: SafetyManifest = { allowed: [], excluded: [] };
  const allowedItems: MarkdownItem[] = [];
  const seen = new Set<string>();
  const validated = items.map((item) => {
    const { path, size, mode } = item ?? {};
    if (typeof path !== "string" || !isMarkdownFile(path) || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
      throw new Error("公开知识库清单包含无效文件记录。");
    }
    if (!isSafeRelativePath(path)) throw new Error(`公开知识库清单包含不安全路径：${path}。`);
    if (seen.has(path)) throw new Error(`公开知识库清单包含重复路径：${path}。`);
    seen.add(path);
    return { path, size, mode };
  }).sort((left, right) => left.path.localeCompare(right.path));
  for (const { path, size, mode } of validated) {
    const decision = safetyDecisionForPath(path);
    if (!decision.allowed) {
      safetyManifest.excluded.push(decision);
    } else if (path.split("/").some((part) => part.startsWith(".")) || (mode && mode !== "100644" && mode !== "100755")) {
      safetyManifest.excluded.push({ path, allowed: false, reason: "hidden or non-regular file" });
    } else {
      if (size > MAX_NOTE_BYTES) throw noteSizeError(path);
      safetyManifest.allowed.push(decision);
      allowedItems.push({ path, size });
    }
  }
  return { safetyManifest, allowedItems };
}

async function githubJson<T>(url: string, fetchImpl: typeof fetch, notFound?: string): Promise<T> {
  const response = await fetchImpl(url, {
    cache: "no-store",
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  if (response.status === 200) return JSON.parse(await readGitHubText(response)) as T;

  if (response.status === 404 && notFound) throw new Error(notFound);
  throw new Error(`GitHub 请求失败（HTTP ${response.status}）。`);
}

function noteSizeError(path: string): Error {
  return new Error(`${path} 超过网页端 ${formatMiB(MAX_NOTE_BYTES)} MiB 单篇读取上限。`);
}

async function readGitHubText(response: Response, item?: MarkdownItem): Promise<string> {
  const limit = item ? MAX_NOTE_BYTES : MAX_TOTAL_BYTES;
  const tooLarge = () => item ? noteSizeError(item.path) : new Error("GitHub 返回的文件清单超过网页端读取上限。");
  const reader = response.body?.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  try {
    if (Number(response.headers.get("content-length")) > limit) throw tooLarge();
    // Count decoded transport bytes before UTF-8 conversion, which strips the BOM.
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw tooLarge();
      if (item && bytes > item.size) break;
      text += decoder.decode(value, { stream: true });
    }
    if (item && bytes !== item.size) {
      throw new Error(`${item.path} 的实际字节数与清单不符，请重新读取公开仓库。`);
    }
    return text + decoder.decode();
  } catch (error) {
    void reader?.cancel().catch(() => {});
    throw error;
  } finally {
    reader?.releaseLock();
  }
}

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0);
}
