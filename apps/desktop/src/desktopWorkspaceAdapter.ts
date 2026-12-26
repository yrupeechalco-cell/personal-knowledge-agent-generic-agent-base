import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ModelRequest, ModelTurnResponse } from "@knowledge-agent/agent";
import { buildSafetyManifest, type NoteFile, type SafetyDecision } from "@knowledge-agent/core";
import { readStoredCanvas, type KnowledgeCanvasDocument } from "@knowledge-agent/ui";
import {
  createEmptyVault,
  PartialWriteError,
  type AgentAttachmentSelection,
  type CodexConnectionStatus,
  type DraftChange,
  type KnowledgeWorkspaceAdapter,
  type LoadedVault,
  type ModelConnectionSettings,
  type PathMove,
  type ReadOnlyDirectoryListing,
  type ReadOnlyFilePreview,
  type StorageRoot,
  type TrashEntry,
  type TrashEntryPreview,
  type WriteChangesResult
} from "@knowledge-agent/workspace";

interface AppSettings {
  vaultPath?: string;
  githubRepo?: string;
  modelProvider?: string;
  model?: string;
  agentMode?: string;
  deepSeekApiKeyConfigured?: boolean;
}

interface VaultChangedPayload {
  root: string;
  paths: string[];
}

class TrashRestoreReloadError extends Error {
  readonly name = "TrashRestoreReloadError";
  readonly restoredPath: string;

  constructor(restoredPath: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`文档已恢复至「${restoredPath}」，但刷新失败。请重新加载知识库：${detail}`, { cause });
    this.restoredPath = restoredPath;
  }
}

export function createDesktopWorkspaceAdapter(): KnowledgeWorkspaceAdapter {
  let activeVaultPath = "";
  let canvas: { revision: string | null } = { revision: null };
  let selection = 0;
  let watcher = 0;

  async function connect(root: string, request: number, remember = true) {
    const vault = await loadVault(root);
    if (selection !== request) throw new Error("已切换到其他知识库。");
    if (remember) await invoke("save_app_settings", { settings: { vaultPath: root } satisfies AppSettings });
    if (selection !== request) throw new Error("已切换到其他知识库。");
    activeVaultPath = root;
    canvas = { revision: null };
    return vault;
  }

  async function browse(root: string, request: number) {
    const vault = await loadReadOnlyRoot(root);
    if (selection !== request) throw new Error("已切换到其他知识库。");
    activeVaultPath = "";
    canvas = { revision: null };
    return vault;
  }

  return {
    canOpenVault: true,
    learning: {
      choose: () => invoke("choose_learning_folder"),
      scan: () => invoke("scan_learning_folder"),
      videoTitles: () => invoke("learning_video_titles"),
      read: ({ path, modifiedMs }) => invoke("read_learning_item", { path, modifiedMs }),
      clear: () => invoke("clear_learning_folder"),
      start: () => invoke("start_capture"),
      ocr: (bytes) => invoke("ocr_pasted_png", { bytes: Array.from(bytes) }),
      setHotkey: (enabled) => invoke("set_capture_hotkey", { enabled }),
      subscribe: (handler) => listen<Parameters<typeof handler>[0]>("learning-capture", event => handler(event.payload))
    },
    windowControls: {
      close: () => getCurrentWindow().close(),
      onCloseRequested: (prepare) => getCurrentWindow().onCloseRequested(async (event) => {
        try {
          if (!await prepare()) event.preventDefault();
        } catch {
          event.preventDefault();
        }
      }),
      minimize: () => getCurrentWindow().minimize(),
      startDragging: () => getCurrentWindow().startDragging(),
      toggleMaximize: () => getCurrentWindow().toggleMaximize()
    },
    async loadInitialVault() {
      const request = ++selection;
      let settings: AppSettings;
      try {
        settings = await invoke<AppSettings>("load_app_settings");
      } catch (error) {
        return createEmptyVault(`桌面设置暂不可用：${String(error)}`);
      }
      if (!settings.vaultPath) return createEmptyVault("请选择一个本地知识库文件夹；桌面端会记住上次路径。");
      try {
        return await connect(settings.vaultPath, request, false);
      } catch (error) {
        return createEmptyVault(`无法打开上次的知识库：${String(error)}`);
      }
    },
    async openVault() {
      const request = ++selection;
      const selected = await invoke<string | null>("select_vault_dir");
      if (!selected) {
        throw new Error("已取消打开文件夹，当前知识库保持不变。");
      }
      return connect(selected, request);
    },
    async openReadOnlyStructure() {
      const request = ++selection;
      const selected = await invoke<string | null>("select_read_only_structure_dir");
      if (!selected) {
        throw new Error("已取消只读结构扫描，当前知识库保持不变。");
      }
      return browse(selected, request);
    },
    async openReadOnlyRoot(root) {
      return browse(root, ++selection);
    },
    listStorageRoots() {
      return invoke<StorageRoot[]>("list_storage_roots");
    },
    listReadOnlyDirectory(root, path) {
      return invoke<ReadOnlyDirectoryListing>("list_directory_read_only", { root, path });
    },
    readReadOnlyFile(root, path) {
      return invoke<ReadOnlyFilePreview>("read_file_preview_read_only", { root, path });
    },
    async createVaultFolder(folderName) {
      const request = ++selection;
      const created = await invoke<string | null>("create_vault_dir", { name: folderName });
      if (!created) {
        throw new Error("已取消新建文件夹。");
      }
      return connect(created, request);
    },
    async createInterlinkedVault(options) {
      const request = ++selection;
      const created = await invoke<string>("create_interlinked_demo_vault", {
        parent: options.parentPath,
        folderName: options.folderName,
        count: options.count
      });
      return connect(created, request);
    },
    async createWordDocumentOnDesktop(request) {
      const path = await invoke<string>("create_word_document_on_desktop", { name: request.name });
      return { path };
    },
    async watchVault(onChange, onError) {
      if (!activeVaultPath) return () => undefined;
      const watchedRoot = activeVaultPath;
      const id = ++watcher;
      let revision = 0;
      const current = () => watcher === id && activeVaultPath === watchedRoot;
      let reloadTimer: ReturnType<typeof setTimeout> | undefined;
      const unlisten = await listen<VaultChangedPayload>("vault-changed", (event) => {
        if (event.payload.root !== watchedRoot || !current()) return;
        const read = ++revision;
        if (reloadTimer) clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => {
          if (!current()) return;
          loadVault(watchedRoot)
            .then((vault) => {
              if (current() && revision === read) onChange(vault, event.payload.paths);
            })
            .catch((error: unknown) => {
              if (current() && revision === read) onError?.(error);
            });
        }, 220);
      });
      if (!current()) {
        unlisten();
        return () => undefined;
      }
      try {
        await invoke("start_vault_watcher", { root: watchedRoot });
      } catch (error) {
        unlisten();
        throw error;
      }
      return () => {
        if (reloadTimer) clearTimeout(reloadTimer);
        unlisten();
        if (watcher !== id) return;
        watcher++;
        void invoke("stop_vault_watcher").catch(() => undefined);
      };
    },
    async readVaultImage(path) {
      const root = activeVaultPath;
      if (!root) throw new Error("尚未打开本地知识库。");
      const request = selection;
      const bytes = await invoke<ArrayBuffer>("read_vault_image", { root, path });
      if (request !== selection || root !== activeVaultPath) throw new Error("已切换到其他知识库。");
      return new Uint8Array(bytes);
    },
    async readActiveVault() {
      if (!activeVaultPath) throw new Error("尚未打开本地知识库。");
      return loadVault(activeVaultPath);
    },
    async writeChanges(changes) {
      if (!activeVaultPath) {
        throw new Error("还没有选择本地 vault，不能写回。");
      }
      return writeChangesToVault(activeVaultPath, changes);
    },
    async moveNotes(moves: PathMove[], edits = []) {
      if (!activeVaultPath) {
        throw new Error("还没有选择本地 vault，不能移动文档。");
      }
      const root = activeVaultPath;
      await invoke("move_notes_atomic", { root, moves, ...(edits.length ? { edits } : {}) });
      const reloaded = await loadVault(root);
      const trashEntries = await invoke<TrashEntry[]>("list_trash_entries", { root });
      return {
        message: `已通过原子事务移动 ${moves.length} 篇文档。`,
        files: reloaded.files,
        safetyManifest: reloaded.safetyManifest,
        trashEntries
      };
    },
    async listTrashEntries() {
      if (!activeVaultPath) return [];
      return invoke<TrashEntry[]>("list_trash_entries", { root: activeVaultPath });
    },
    async previewTrashEntry(id) {
      if (!activeVaultPath) {
        throw new Error("还没有选择本地 vault，不能预览回收站文档。");
      }
      return invoke<TrashEntryPreview>("preview_trash_entry", { root: activeVaultPath, id });
    },
    async restoreTrashEntry(id) {
      if (!activeVaultPath) {
        throw new Error("还没有选择本地 vault，不能恢复回收站文档。");
      }
      const root = activeVaultPath;
      const restoredPath = await invoke<string>("restore_trash_entry", { root, id });
      try {
        const reloaded = await loadVault(root);
        const trashEntries = await invoke<TrashEntry[]>("list_trash_entries", { root });
        return {
          message: "已从回收站恢复文档。",
          restoredPath,
          files: reloaded.files,
          safetyManifest: reloaded.safetyManifest,
          trashEntries
        };
      } catch (error) {
        throw new TrashRestoreReloadError(restoredPath, error);
      }
    },
    async loadCanvasDocument() {
      if (!activeVaultPath) return null;
      const current = canvas;
      const snapshot = await invoke<{ document: KnowledgeCanvasDocument; revision: string } | null>(
        "load_canvas_document", { root: activeVaultPath }
      );
      if (snapshot && !snapshot.revision) throw new Error("画布格式不兼容，已阻止写入。");
      const document = snapshot === null ? null : readStoredCanvas(snapshot.document);
      current.revision = snapshot?.revision ?? null;
      return document;
    },
    async saveCanvasDocument(document) {
      if (!activeVaultPath) {
        throw new Error("请先打开一个本地知识库，再保存画布。");
      }
      const current = canvas;
      current.revision = await invoke<string>("save_canvas_document", {
        root: activeVaultPath, document, expectedRevision: current.revision
      });
    },
    loadCodexStatus() {
      return invoke<CodexConnectionStatus>("codex_status");
    },
    loadModelSettings() {
      return invoke<ModelConnectionSettings>("load_model_settings");
    },
    saveModelSettings(settings) {
      return invoke<ModelConnectionSettings>("save_model_settings", {
        provider: settings.provider,
        model: settings.model,
        agentMode: settings.agentMode
      });
    },
    saveDeepSeekApiKey(apiKey) {
      return invoke<ModelConnectionSettings>("save_deepseek_api_key", { apiKey });
    },
    deleteDeepSeekApiKey() {
      return invoke<ModelConnectionSettings>("delete_deepseek_api_key");
    },
    validateDeepSeekApiKey() {
      return invoke<ModelConnectionSettings>("validate_deepseek_api_key");
    },
    selectAgentAttachments(originalImages = false) {
      return invoke<AgentAttachmentSelection>("select_agent_attachments", { originalImages });
    },
    runModel(request: ModelRequest) {
      return invoke<string>(
        request.model?.startsWith("codex:") ? "codex_chat_completion" : "deepseek_chat_completion",
        { request }
      );
    },
    runModelTurn(request: ModelRequest) {
      return invoke<ModelTurnResponse>(
        request.model?.startsWith("codex:") ? "codex_tool_completion" : "deepseek_tool_completion",
        { request }
      );
    },
    getSourceLabel(sourceKind) {
      if (sourceKind === "desktop") return "桌面 vault";
      if (sourceKind === "structure") return "只读磁盘结构";
      return sourceKind === "empty" ? "未连接" : "本地知识库";
    }
  };
}

async function loadReadOnlyRoot(root: string): Promise<LoadedVault> {
  const listing = await invoke<ReadOnlyDirectoryListing>("list_directory_read_only", { root, path: "" });
  return {
    files: [],
    sourceName: root,
    sourceKind: "structure",
    safetyManifest: buildSafetyManifest([]),
    readOnlyStructure: {
      folderCount: listing.entries.filter((entry) => entry.kind === "directory").length,
      fileCount: listing.entries.filter((entry) => entry.kind === "file").length,
      truncated: listing.truncated,
      listing
    }
  };
}

async function loadVault(root: string): Promise<LoadedVault> {
  const { files, excluded } = await invoke<{ files: NoteFile[]; excluded: SafetyDecision[] }>("load_vault_snapshot", { root });
  const safetyManifest = buildSafetyManifest(files.map((file) => file.path));
  if (!Array.isArray(excluded) || safetyManifest.excluded.length) throw new Error("知识库扫描结果无效。");
  safetyManifest.excluded = excluded;
  return {
    files,
    sourceName: root,
    sourceKind: "desktop",
    safetyManifest
  };
}

export async function writeChangesToVault(root: string, changes: DraftChange[]): Promise<WriteChangesResult> {
  const completed: DraftChange[] = [];
  try {
    for (const change of changes) {
      if (change.kind === "deleted") {
        await invoke("delete_note", { root, path: change.path, expectedContent: change.before });
        completed.push(change);
        continue;
      }
      await invoke("save_note", {
        root, path: change.path, content: change.after ?? "",
        expectedContent: change.before, createOnly: change.kind === "created"
      });
      completed.push(change);
    }

    const deleted = changes.some((change) => change.kind === "deleted");
    const reloaded = deleted ? await loadVault(root) : undefined;
    const trashEntries = deleted ? await invoke<TrashEntry[]>("list_trash_entries", { root }) : undefined;
    return {
      message: deleted ? `已写回 ${changes.length} 个改动。删除的文档已移入回收站并保留 30 天。` : `已写回 ${changes.length} 个改动。`,
      files: reloaded?.files,
      safetyManifest: reloaded?.safetyManifest,
      trashEntries
    };
  } catch (error) {
    if (!completed.length) throw error;
    throw new PartialWriteError(error instanceof Error ? error.message : String(error), completed);
  }
}
