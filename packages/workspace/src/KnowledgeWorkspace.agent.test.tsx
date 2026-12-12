/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSafetyManifest } from "@knowledge-agent/core";
import type { ModelRequest, ModelTurnResponse } from "@knowledge-agent/agent";
import {
  KnowledgeWorkspace, agentMutationApprovalFor, detectInterlinkedVaultRequest, detectWordDocumentRequest,
  type KnowledgeWorkspaceAdapter, type LoadedVault
} from "./KnowledgeWorkspace";

vi.mock("./TagKnowledgeMap", () => ({ TagKnowledgeMap: () => null }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function vault(name: string): LoadedVault {
  return {
    files: [{ path: "Topic.md", content: "initial" }, { path: "Second.md", content: "second" }],
    sourceKind: "desktop", sourceName: name, safetyManifest: buildSafetyManifest(["Topic.md", "Second.md"])
  };
}

const button = (name: string) => screen.getByRole("button", { name });
const chat = () => screen.getByLabelText("智能体输入") as HTMLTextAreaElement;
function send(text: string) {
  fireEvent.change(chat(), { target: { value: text } });
  fireEvent.click(button("发送"));
}

function tool(name: string, args: Record<string, string>): ModelTurnResponse {
  return { content: "", toolCalls: [{ id: "call-1", name, arguments: JSON.stringify(args) }] };
}

function pending() {
  let finish!: (value: ModelTurnResponse) => void;
  const promise = new Promise<ModelTurnResponse>((resolve) => { finish = resolve; });
  return { promise, finish };
}

async function openAgent(overrides: Partial<KnowledgeWorkspaceAdapter> = {}) {
  const turn = vi.fn(async (_: ModelRequest): Promise<ModelTurnResponse> => ({ content: "completed", toolCalls: [] }));
  const write = vi.fn(async () => ({ message: "saved" }));
  const adapter: KnowledgeWorkspaceAdapter = {
    canOpenVault: true,
    loadInitialVault: () => vault("one"),
    openVault: async () => vault("two"),
    writeChanges: write,
    runModel: async () => "response",
    runModelTurn: turn,
    selectAgentAttachments: async () => ({
      attachments: [{ id: "attachment", name: "selected.txt", kind: "text", content: "a unique attachment", size: 20 }],
      issues: []
    }),
    ...overrides
  };
  render(<KnowledgeWorkspace adapter={adapter} />);
  await screen.findByTitle("Topic.md");
  fireEvent.click(button("智能体"));
  return { turn, write };
}

describe("independent agent conversations", () => {
  it("stops a pending model tool call and stops sending older chat context after an exclusion", async () => {
    let notify!: Parameters<NonNullable<KnowledgeWorkspaceAdapter["watchVault"]>>[0];
    const { turn, write } = await openAgent({
      watchVault: (changed) => { notify = changed; return () => undefined; }
    });
    const first = pending();
    turn.mockImplementationOnce(() => first.promise);
    send("删除笔记 Topic.md");
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    const disk = vault("one");
    disk.files.shift();
    disk.safetyManifest = buildSafetyManifest(["Second.md"]);
    disk.safetyManifest.excluded.push({ path: "Topic.md", allowed: false, reason: ".kbignore" });
    act(() => notify(disk, [".kbignore"]));
    await act(async () => first.finish(tool("app_delete_note", { path: "Topic.md" })));
    expect(write).not.toHaveBeenCalled();
    expect(turn).toHaveBeenCalledOnce();
    send("重新开始");
    await waitFor(() => expect(turn).toHaveBeenCalledTimes(2));
    expect(JSON.stringify(turn.mock.calls[1][0])).not.toContain("Topic.md");
  });

  it("uses the connected Codex provider for a tag request and discards stale results on switch", async () => {
    let finish!: (text: string) => void;
    const runModel = vi.fn((_request: ModelRequest) => new Promise<string>((resolve) => { finish = resolve; }));
    const { write } = await openAgent({
      loadModelSettings: () => ({ provider: "codex", model: "codex:test", agentMode: "daily", deepSeekApiKeyConfigured: false }),
      loadCodexStatus: () => ({ authenticated: true, available: true, models: [] }),
      runModel
    });
    fireEvent.click(screen.getByTitle("Topic.md"));
    fireEvent.click(button("使用 Agent 拆解标签"));
    expect(runModel).toHaveBeenCalledOnce();
    expect(runModel.mock.calls[0][0].model).toBe("codex:test");
    fireEvent.click(button("存储空间"));
    fireEvent.click(button("打开已有文件夹"));
    await screen.findByText("two");
    await act(async () => finish('{"tags":["old-tag"]}'));
    expect(screen.queryByText(/old-tag/)).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("adds only the tags the user selects and preserves existing labels", async () => {
    const first = { path: "Topic.md", content: "---\ntags: [Keep]\n---\n# Topic\nPrism and Vector" };
    const { write } = await openAgent({
      loadInitialVault: () => ({ ...vault("tags"), files: [first] }),
      loadModelSettings: () => ({ provider: "codex", model: "codex:test", agentMode: "daily", deepSeekApiKeyConfigured: false }),
      loadCodexStatus: () => ({ authenticated: true, available: true, models: [] }),
      runModel: async () => '{"tags":["Prism","Invented","Vector"]}'
    });
    fireEvent.click(screen.getByTitle("Topic.md"));
    fireEvent.click(button("使用 Agent 拆解标签"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Vector" }));
    expect(screen.queryByText("Invented")).toBeNull();
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(button("加入 1 个标签"));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    expect(write).toHaveBeenCalledWith([expect.objectContaining({
      path: "Topic.md", after: expect.stringMatching(/Keep.*Prism|Prism.*Keep/s)
    })]);
    expect(screen.queryByRole("checkbox", { name: "Prism" })).toBeNull();
  });

  it("distinguishes a failed model from valid empty tags and does not write on dismiss", async () => {
    const first = { path: "Topic.md", content: "# Topic\nPrism Prism Prism" };
    const runModel = vi.fn(async () => '{"tags":[]}').mockRejectedValueOnce(new Error("unavailable"));
    const { write } = await openAgent({
      loadInitialVault: () => ({ ...vault("tags"), files: [first] }),
      loadModelSettings: () => ({ provider: "codex", model: "codex:test", agentMode: "daily", deepSeekApiKeyConfigured: false }),
      loadCodexStatus: () => ({ authenticated: true, available: true, models: [] }),
      runModel
    });
    fireEvent.click(screen.getByTitle("Topic.md"));
    fireEvent.click(button("使用 Agent 拆解标签"));
    await screen.findByText(/模型提取失败/);
    fireEvent.click(button("放弃候选"));
    fireEvent.click(button("使用 Agent 拆解标签"));
    await screen.findByText("未找到新的标签，原文未修改。");
    expect(write).not.toHaveBeenCalled();
  });

  it("passes a selected original only to an image-capable Codex model, without putting paths in text", async () => {
    const picture = {
      id: "p", kind: "image" as const, name: "figure.png", content: "", size: 1024, mediaType: "image/png",
      sourcePath: "local-only/figure.png", imageRevision: "private-revision"
    };
    const select = vi.fn(async () => ({ attachments: [picture], issues: [] }));
    const { turn } = await openAgent({
      loadModelSettings: () => ({ provider: "codex", model: "codex:test", agentMode: "daily", deepSeekApiKeyConfigured: false }),
      loadCodexStatus: () => ({ authenticated: true, available: true, models: [
        { id: "test", label: "Test", description: "", isDefault: true, supportsImages: true }
      ] }),
      selectAgentAttachments: select
    });
    fireEvent.click(button("添加 Agent 附件"));
    expect(select).toHaveBeenCalledWith(true);
    await screen.findByText("原图");
    send("请看图");
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    const request = turn.mock.calls[0][0];
    expect(request.attachments).toEqual([picture]);
    expect(request.system).toContain("original image");
    expect(request.system).not.toMatch(/private-revision|local-only|OCR text/);
  });

  it("does not send before a selection finishes or forward an original to a text-only model", async () => {
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    const select = vi.fn(async () => {
      await wait;
      return { attachments: [{
        id: "p", kind: "image" as const, name: "figure.png", content: "", size: 1024, mediaType: "image/png",
        sourcePath: "local-only/figure.png", imageRevision: "private-revision"
      }], issues: [] };
    });
    const { turn } = await openAgent({ selectAgentAttachments: select });
    fireEvent.click(button("添加 Agent 附件"));
    expect(select).toHaveBeenCalledWith(false);
    send("别丢我的问题");
    fireEvent.keyDown(chat(), { key: "Enter" });
    expect(turn).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(chat().value).toBe("别丢我的问题");
    fireEvent.click(button("发送"));
    fireEvent.keyDown(chat(), { key: "Enter" });
    expect(turn).not.toHaveBeenCalled();
    expect(screen.getByText(/请切换到支持图片的 Codex 模型/)).toBeTruthy();
    fireEvent.click(button("移除附件 figure.png"));
    fireEvent.click(button("发送"));
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    expect(turn.mock.calls[0][0].attachments).toEqual([]);
  });

  it("keeps the first eight files instead of silently evicting them on a ninth selection", async () => {
    const item = (id: number) => ({ id: String(id), kind: "text" as const, name: id + ".txt", content: "a", size: 1 });
    const select = vi.fn(async () => ({ attachments: [item(9)], issues: [] }))
      .mockResolvedValueOnce({ attachments: Array.from({ length: 8 }, (_, i) => item(i + 1)), issues: [] });
    const { turn } = await openAgent({ selectAgentAttachments: select });
    fireEvent.click(button("添加 Agent 附件"));
    await screen.findByRole("button", { name: "移除附件 8.txt" });
    fireEvent.click(button("添加 Agent 附件"));
    await screen.findByText(/每个会话最多 8 个附件/);
    send("阅读附件");
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    const names = turn.mock.calls[0][0].attachments?.map((a) => a.name);
    expect(names).toHaveLength(8);
    expect(names).toContain("1.txt");
    expect(names).not.toContain("9.txt");
  });

  it("keeps saved offline mode when desktop model providers exist, including attachment requests", async () => {
    const { turn } = await openAgent({
      loadModelSettings: () => ({ provider: "offline", model: "offline", agentMode: "daily", deepSeekApiKeyConfigured: true })
    });
    expect(screen.getByText("本地离线模式")).toBeTruthy();
    fireEvent.click(button("添加 Agent 附件"));
    await screen.findByRole("button", { name: "移除附件 selected.txt" });
    send("总结附件");
    await screen.findByText(/a unique attachment/);
    expect(turn).not.toHaveBeenCalled();
    fireEvent.click(button("Agent 设置"));
    expect(screen.queryByText("本机密钥已保存")).toBeNull();
    expect(screen.queryByText("轮换密钥")).toBeNull();
  });

  it("does not share a previously local attachment on the first online send", async () => {
    const { turn } = await openAgent({
      loadModelSettings: () => ({ provider: "offline", model: "offline", agentMode: "daily", deepSeekApiKeyConfigured: true })
    });
    fireEvent.click(button("添加 Agent 附件"));
    await screen.findByRole("button", { name: "移除附件 selected.txt" });
    fireEvent.click(button("Agent 设置"));
    const control = screen.getAllByRole("combobox").find((select) =>
      select.querySelector("option[value='offline']"))!;
    fireEvent.change(control, { target: { value: "deepseek-v4-pro" } });
    fireEvent.keyDown(window, { key: "Escape" });
    send("只看原文");
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    expect(turn.mock.calls[0][0].system).not.toContain("a unique attachment");
    expect(turn.mock.calls[0][0].attachments).toEqual([]);
    fireEvent.click(button("Agent 设置"));
    const onlineControl = screen.getAllByRole("combobox").find((select) =>
      select.querySelector("option[value='offline']"))!;
    fireEvent.change(onlineControl, { target: { value: "offline" } });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(button("移除附件 selected.txt")).toBeTruthy();
    expect(screen.queryByText("completed")).toBeNull();
  });

  it("routes late online replies to their source provider and keeps them out of local history", async () => {
    const { turn } = await openAgent();
    const first = pending();
    turn.mockImplementationOnce(() => first.promise);
    send("仅在线对话");
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    const switchTo = (model: string) => {
      fireEvent.click(button("Agent 设置"));
      const select = screen.getByLabelText("模型");
      fireEvent.change(select, { target: { value: model } });
      fireEvent.keyDown(window, { key: "Escape" });
    };
    switchTo("offline");
    fireEvent.change(chat(), { target: { value: "离线草稿" } });
    await act(async () => first.finish({ content: "迟到的回答", toolCalls: [] }));
    expect(screen.queryByText("迟到的回答")).toBeNull();
    expect(chat().value).toBe("离线草稿");
    switchTo("deepseek-v4-pro");
    expect(screen.getByText("迟到的回答")).toBeTruthy();
    expect(chat().value).toBe("");
  });

  it("does not send online when loading the saved provider fails", async () => {
    const { turn } = await openAgent({
      loadModelSettings: async () => { throw new Error("unreadable settings"); }
    });
    await screen.findByText("本地离线模式");
    send("总结当前笔记");
    await screen.findByText(/摘要：/);
    expect(turn).not.toHaveBeenCalled();
  });

  it("keeps tool follow-ups bound to the originating session, effort and attachments", async () => {
    const { turn } = await openAgent();
    const first = pending();
    turn.mockImplementationOnce(() => first.promise);
    fireEvent.click(button("添加 Agent 附件"));
    await screen.findByRole("button", { name: "移除附件 selected.txt" });
    send("帮我查一下笔记");
    await waitFor(() => expect(turn).toHaveBeenCalledOnce());
    fireEvent.click(button("新建子智能体"));
    send("你好");
    await screen.findByText("completed");
    await act(async () => first.finish(tool("app_list_trash", {})));
    await waitFor(() => expect(turn).toHaveBeenCalledTimes(3));
    const [a, b, c] = turn.mock.calls.map(([request]) => request);
    expect(a.conversationId).not.toBe(b.conversationId);
    expect(b.attachments).toEqual([]);
    expect(c.conversationId).toBe(a.conversationId);
    expect(c.attachments).toEqual(a.attachments);
    expect(c.attachments).toHaveLength(1);
    expect(c.reasoningEffort).toBe("medium");
  });

  it("cannot inherit delete approval from a second concurrent agent", async () => {
    const { turn, write } = await openAgent();
    const a = pending(), b = pending();
    turn.mockImplementationOnce(() => a.promise).mockImplementationOnce(() => b.promise);
    send("查一下今天的笔记");
    fireEvent.click(button("新建子智能体"));
    send("删除笔记 Topic.md");
    await act(async () => a.finish(tool("app_request_delete_note", { path: "Topic.md" })));
    expect(write).not.toHaveBeenCalled();
    await act(async () => b.finish(tool("app_request_delete_note", { path: "Topic.md" })));
    expect(write).toHaveBeenCalledExactlyOnceWith([{ kind: "deleted", path: "Topic.md", before: "initial" }]);
  });

  it("invalidates outstanding tool calls when another vault is opened", async () => {
    const { turn, write } = await openAgent();
    const old = pending();
    turn.mockImplementationOnce(() => old.promise);
    send("创建文件 old.md");
    fireEvent.click(button("存储空间"));
    fireEvent.click(button("打开已有文件夹"));
    await screen.findByText("two");
    await act(async () => old.finish(tool("app_create_note", { path: "old.md", content: "from last vault" })));
    expect(write).not.toHaveBeenCalled();
    expect(screen.queryByTitle("old.md")).toBeNull();
    expect(turn).toHaveBeenCalledOnce();
  });

  it.each([
    ["撤回刚才对 A.md 的删除", {}, "a"],
    ["撤销刚才对 A.md 的删除", {}, "a"],
    ["撤回刚才对 A.md 的删除", { path: "B.md" }, null],
    ["恢复刚才删除的 Missing.md", {}, null],
    ["撤回刚才删除的文档", {}, "b"],
    ["Restore the last deleted note", {}, "b"],
    ["Restore A.md", { path: "A.md" }, "a"]
  ] as const)("binds %s to the named trash entry before considering recency (%o)", async (message, args, expected) => {
    const entries = ["B.md", "A.md"].map((path, i) => ({
      id: i ? "a" : "b", originalPath: path, trashPath: "trash/" + path,
      deletedAtMs: Date.now() - 100 - i, purgeAfterMs: Date.now() + 86400000
    }));
    const restore = vi.fn(async (id: string) => ({
      message: "restored", restoredPath: "A restored 1.md", trashEntries: entries.filter((entry) => entry.id !== id),
      files: [...vault("one").files, { path: "A.md", content: "other" }, { path: "A restored 1.md", content: "original" }]
    }));
    const { turn } = await openAgent({ listTrashEntries: () => entries, restoreTrashEntry: restore });
    turn.mockResolvedValueOnce(tool("app_restore_note", args));
    send(message);
    await screen.findByText("completed");
    if (expected) {
      expect(restore).toHaveBeenCalledExactlyOnceWith(expected);
      expect(document.querySelector(".markdown-preview")?.textContent).toContain("original");
    } else expect(restore).not.toHaveBeenCalled();
  });

  it("does not let the same request restore two versions of the same note", async () => {
    const entries = [0, 1].map((i) => ({
      id: String(i), originalPath: "A.md", trashPath: "trash/" + i,
      deletedAtMs: Date.now() - 100 - i, purgeAfterMs: Date.now() + 86400000
    }));
    const restore = vi.fn(async () => ({ message: "ok", trashEntries: entries.slice(1) }));
    const { turn } = await openAgent({ listTrashEntries: () => entries, restoreTrashEntry: restore });
    turn.mockResolvedValueOnce(tool("app_restore_note", {})).mockResolvedValueOnce(tool("app_restore_note", {}));
    send("撤回刚才删除的文档");
    await screen.findByText("completed");
    expect(restore).toHaveBeenCalledExactlyOnceWith("0");
  });

  it("does not extend permission for one named file to an unrelated note", async () => {
    const { turn, write } = await openAgent();
    turn.mockResolvedValueOnce(tool("app_request_delete_note", { path: "Second.md" }));
    send("请删除文件 Topic.md");
    await screen.findByText("completed");
    expect(write).not.toHaveBeenCalled();
    const receipt = document.querySelector(".agent-message.tool")?.textContent;
    expect(receipt).toContain("未删除");
    expect(receipt).not.toMatch(/已执行|app_request_delete_note/);
  });

  it("keeps a real write receipt when the next model response fails", async () => {
    const { turn, write } = await openAgent();
    turn.mockResolvedValueOnce(tool("app_create_note", { path: "Fresh.md", content: "# New" }))
      .mockRejectedValueOnce(new Error("lost connection"));
    send("请新建 Fresh.md 文件");
    await screen.findByText(/智能体请求失败：lost connection/, { selector: ".agent-message.assistant *" });
    expect(document.querySelector(".agent-message.tool")?.textContent).toContain("已写入：Fresh.md");
    expect(write).toHaveBeenCalledOnce();
  });

  it("does not treat a model's answer as evidence of a file action", async () => {
    const { turn, write } = await openAgent();
    turn.mockResolvedValueOnce({ content: "已完成", toolCalls: [] });
    send("删除笔记 Topic.md");
    await screen.findByText("已完成");
    expect(write).not.toHaveBeenCalled();
    expect(document.querySelector(".agent-message.tool")?.textContent).toContain("没有执行文件操作");
  });

  it("never silently applies model-generated replacements and rejects stale text", async () => {
    const { turn, write } = await openAgent();
    turn.mockResolvedValueOnce(tool("app_replace_note", { path: "Second.md", content: "proposed text" }));
    send("帮我写一个改进提案");
    const apply = await screen.findByRole("button", { name: "确认应用" });
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(apply);
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith([
      { kind: "modified", path: "Second.md", before: "second", after: "proposed text" }
    ]));
    expect(screen.queryByRole("button", { name: "确认应用" })).toBeNull();
  });

  it("does not overwrite the editor when a user applies an outdated proposal", async () => {
    await openAgent();
    send("/organize");
    const apply = await screen.findByRole("button", { name: /确认应用|应用改动/ });
    fireEvent.click(screen.getByTitle("Second.md"));
    fireEvent.keyDown(window, { key: "e", ctrlKey: true });
    const editor = screen.getByLabelText("Markdown 编辑器") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "newer" } });
    fireEvent.click(apply);
    expect(editor.value).toBe("newer");
    expect(screen.getByText(/原文已变化/)).toBeTruthy();
  });

  it("preserves the live draft when recalling a different chat", async () => {
    await openAgent();
    fireEvent.change(chat(), { target: { value: "first draft" } });
    fireEvent.click(button("刷新当前聊天"));
    fireEvent.change(chat(), { target: { value: "second draft" } });
    fireEvent.click(button("回溯最近聊天"));
    expect(chat().value).toBe("first draft");
    fireEvent.click(button("回溯最近聊天"));
    expect(chat().value).toBe("second draft");
  });

  it("shows reported usage per chat and never fabricates a model limit", async () => {
    const { turn } = await openAgent();
    const meter = () => document.querySelector(".agent-context-meter")!;
    expect(meter().textContent).not.toContain("%");
    turn.mockResolvedValueOnce({ content: "counted", toolCalls: [], usage: { inputTokens: 1875, outputTokens: 125, contextWindow: 8000 } });
    send("第一个问题");
    await screen.findByText("counted");
    expect(meter().textContent).toBe("25%");
    fireEvent.click(button("新建子智能体"));
    expect(meter().textContent).not.toContain("%");
    turn.mockResolvedValueOnce({ content: "unbounded", toolCalls: [], usage: { inputTokens: 412 } });
    send("第二个问题");
    await screen.findByText("unbounded");
    expect(meter().textContent).toContain("412");
    expect(meter().textContent).not.toContain("%");
    fireEvent.click(button("切换到子 Agent 1"));
    expect(meter().textContent).toBe("25%");
    fireEvent.click(button("刷新当前聊天"));
    expect(meter().textContent).not.toContain("%");
    fireEvent.click(button("回溯最近聊天"));
    expect(meter().textContent).toBe("25%");
  });
});

describe("explicit file intent", () => {
  it.each(["不要删除这篇文档", "如何删除文件", "删除笔记后怎么恢复？", "不要创建文件", "给我解释一下删除文件是什么意思", "Can you explain how to delete a note?"])("does not authorize %s", (message) => {
    expect(agentMutationApprovalFor(message)).toEqual({ create: false, delete: false, restore: false });
  });
  it("does not create files when asked for information", () => {
    expect(detectInterlinkedVaultRequest("F盘的测试库里有几个文件？")).toBeNull();
    expect(detectWordDocumentRequest("不要在桌面创建 Word 文档名字叫测试")).toBeNull();
    expect(detectWordDocumentRequest("在桌面创建 Markdown 文档名字叫测试")).toBeNull();
    expect(agentMutationApprovalFor("Please delete the note Topic.md").delete).toBe(true);
  });
});
