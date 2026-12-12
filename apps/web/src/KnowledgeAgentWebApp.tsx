import {
  KnowledgeWorkspace,
  type AgentAttachmentSelection,
  type KnowledgeWorkspaceAdapter
} from "@knowledge-agent/workspace";
import { safetyDecisionForPath } from "@knowledge-agent/core";
import { chooseFiles, readText } from "./localFilePicker";
import { LanguageProvider } from "@knowledge-agent/ui";
import { OFFICIAL_DEMO_REPOSITORY } from "./githubVaultSource";
import { createWebVaultAdapter } from "./vaultSources";

const webWorkspaceAdapter: KnowledgeWorkspaceAdapter = {
  ...createWebVaultAdapter(),
  selectAgentAttachments: selectBrowserAgentAttachments,
  publicGitHubExampleRepository: OFFICIAL_DEMO_REPOSITORY,
  getSourceLabel(sourceKind) {
    if (sourceKind === "github-public") return "GitHub 公开库 · 只读";
    return sourceKind === "empty" ? "未连接" : "本地知识库";
  }
};

const TEXT_EXTENSIONS = new Set([
  "md", "txt", "json", "csv", "tsv", "html", "xml", "yaml", "yml", "toml", "log", "js", "jsx", "ts",
  "tsx", "py", "rs", "go", "java", "c", "h", "cpp", "hpp", "cs", "sql", "tex", "rtf"
]);

export async function selectBrowserAgentAttachments(): Promise<AgentAttachmentSelection> {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = [...TEXT_EXTENSIONS].map((ext) => "." + ext).join(",");
  let files: File[];
  try {
    files = await chooseFiles(window, input);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return { attachments: [], issues: [] };
    throw error;
  }
  const attachments: AgentAttachmentSelection["attachments"] = [];
  const issues: string[] = [];
  for (const [index, file] of files.slice(0, 8).entries()) {
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!safetyDecisionForPath(file.name).allowed) {
      issues.push(`${file.name}: 安全规则已阻止读取`);
      continue;
    }
    if (!TEXT_EXTENSIONS.has(extension)) {
      issues.push(
        `${file.name}: 浏览器端当前只提取文本文件；Word 和图片 OCR 请使用 Windows 桌面 App`
      );
      continue;
    }
    if (file.size > 2 * 1_048_576) {
      issues.push(`${file.name}: 文件超过 2 MB，未读取`);
      continue;
    }
    let text: string;
    try {
      text = await readText(window, file);
    } catch {
      issues.push(`${file.name}: 无法读取此文件`);
      continue;
    }
    if (!text.trim()) {
      issues.push(`${file.name}: 文件没有可发送给 Agent 的文字内容`);
      continue;
    }
    // At most two UTF-16 units per code point; avoid expanding large files into a full array.
    const content = [...text.slice(0, 24_000)].slice(0, 12_000).join("");
    attachments.push({
      id: `browser-attachment-${Date.now()}-${index}`,
      name: file.name,
      kind: "text",
      content,
      size: file.size,
      mediaType: file.type || undefined,
      truncated: content.length < text.length
    });
  }
  if (files.length > 8) issues.push("一次最多读取 8 个附件，其余文件未加入");
  return { attachments, issues };
}

export function KnowledgeAgentWebApp() {
  return (
    <LanguageProvider>
      <KnowledgeWorkspace adapter={webWorkspaceAdapter} />
    </LanguageProvider>
  );
}
