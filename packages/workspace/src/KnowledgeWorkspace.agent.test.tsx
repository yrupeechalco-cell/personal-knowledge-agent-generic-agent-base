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

  it("does not extend permission for one named file to an unrelated note", async () => {
    const { turn, write } = await openAgent();
    turn.mockResolvedValueOnce(tool("app_request_delete_note", { path: "Second.md" }));
    send("请删除文件 Topic.md");
    await screen.findByText("completed");
    expect(write).not.toHaveBeenCalled();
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
    send("/moc");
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
