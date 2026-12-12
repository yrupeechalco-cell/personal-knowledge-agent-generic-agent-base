import type { ModelTurnResponse } from "@knowledge-agent/agent";
import type { NoteFile } from "@knowledge-agent/core";
import type { TrashEntry } from "./KnowledgeWorkspace";

export type SessionUsage = NonNullable<ModelTurnResponse["usage"]> & { model: string };

export function reportedUsage(usage: SessionUsage | undefined, model: string, locale: "zh-CN" | "en") {
  if (!usage || usage.model !== model || !Number.isSafeInteger(usage.inputTokens) || usage.inputTokens < 0) return undefined;
  const { inputTokens, outputTokens, contextWindow } = usage;
  const usedTokens = inputTokens + (outputTokens ?? 0);
  if (!Number.isSafeInteger(usedTokens) || usedTokens < inputTokens) return undefined;
  const maxTokens = contextWindow && Number.isSafeInteger(contextWindow) && contextWindow > 0 ? contextWindow : undefined;
  const percent = maxTokens ? Math.min(100, Math.round(1000 * usedTokens / maxTokens) / 10) : undefined;
  const number = (v: number) => v.toLocaleString(locale);
  const details = outputTokens === undefined ? number(inputTokens) : number(inputTokens) + " + " + number(outputTokens);
  const counts = details + (maxTokens ? " / " + number(maxTokens) : "") + " tokens";
  const prefix = locale === "en"
    ? (outputTokens === undefined ? "Last reported input" : "Last reported input + output")
    : (outputTokens === undefined ? "上次请求的输入用量" : "上次请求的输入 + 输出用量");
  return { usedTokens, maxTokens, percent, label: prefix + ": " + counts };
}

function isInstruction(input: string) {
  return !/[?？]|如何|怎么|能否|可否|可不可以|吗[。！\s]*$|有什么|能不能|有没有|为什么|解释|举例|假如|示例|不要|别再|别给|别删|别动|不许|不准|不用|不需要|不能|禁止|无需|暂不|避免|取消|仅讨论|只读|切勿|不得|不想|如果|是否|^\s*(?:\x60|>|["“])|\b(?:not|never|don't|don’t|how|why|explain|avoid|without|instead|if|example|what|whether)\b/iu.test(input);
}

const deleteCommand = /^(?:(?:请\s*)?(?:帮我\s*)?(?:删除|移除|清除)\s*|(?:please\s+)?(?:delete|remove|trash)\s+(?:the\s+)?)/;
const currentNote = /^(?:(?:当前|这篇|这个|本篇)(?:的)?(?:笔记(?:文件)?|文件|文档)|(?:current|this)\s+(?:note|file|document))$/;
const noteKind = /^(?:笔记文件|笔记|文件|文档|notes?|files?|documents?)\s+/;
const listSeparator = /[,，、;；\n]|(?<=\s)and(?=\s)|(?<=\.md)\s*(?:和|以及|及)/;
const quotes = new Map([['"', '"'], ["'", "'"], ["`", "`"], ["“", "”"], ["「", "」"]]);

function pathKey(path: string) {
  return path.replaceAll("\\", "/").toLowerCase();
}

// Consume the whole instruction. A mention elsewhere in the message is not a delete target.
function deleteTargets(message: string): (string | null)[] | undefined {
  const input = pathKey(message.trim().replace(/[.。!！]$/, ""));
  if (!deleteCommand.test(input)) return;
  if (currentNote.test(input.replace(deleteCommand, ""))) return [null]; // Resolve only against the current path.

  const targets: string[] = [];
  for (const part of input.split(listSeparator)) {
    let name = part.trim().replace(deleteCommand, "").replace(noteKind, "");
    const endQuote = quotes.get(name[0]);
    if (endQuote) {
      if (!name.endsWith(endQuote)) return;
      name = name.slice(1, -1);
    } else if (/\s|^(?:文件夹|目录|保留)|\.md(?!$)/.test(name)) return;
    if (!/^[\p{L}\p{N}_.()（） /-]+\.md$/u.test(name) || /(?:^|\/)\.{0,2}\//.test(name)) return;
    targets.push(name);
  }
  return targets;
}

export function agentMutationApprovalFor(input: string) {
  if (!isInstruction(input)) return { create: false, delete: false, restore: false };
  const document = /文件|文档|笔记|markdown|\b(?:notes?|files?|documents?|md)\b/i.test(input);
  const restore = /恢复|撤回|撤销|还原|回溯|\b(?:restore|undo|recover)\b/i.test(input);
  return {
    create: document && /新建|创建|生成|建立|写入|产出|建个|建一个|\b(?:create|generate|make)\b/i.test(input),
    delete: !restore && deleteTargets(input) !== undefined,
    restore: restore && (document || /删除|刚才|上次|刚刚|最近|回收|deletion|trash/i.test(input))
  };
}

// Resolve one request against the trash snapshot at send time. A model may
// omit a name, but it must not override the user's target or select a newer deletion.
export function restoreTarget(message: string, requested: string, entries: TrashEntry[]) {
  if (!agentMutationApprovalFor(message).restore) return;
  const input = pathKey(message.trim().replace(/[.。!！]$/, ""));
  const latestOnly = /^(?:(?:请|帮我|请帮我)?\s*(?:撤销|撤回|恢复|还原|回溯)\s*(?:刚才|刚刚|上次|最近|最后一次)(?:的)?(?:删除|移除)?(?:的)?(?:那篇|一篇|一个|那份)?(?:文档|笔记|文件|操作)?|(?:please\s+)?(?:undo|recover|restore)\s+(?:the\s+)?(?:last|latest|most recent)\s+(?:deletion|(?:deleted\s+)?(?:file|note|document)))$/i.test(input);
  let candidate: TrashEntry | undefined;
  if (latestOnly) {
    candidate = entries[0];
  } else {
    const unique = [...new Set(entries.map((entry) => entry.originalPath))].map((path) => ({ path, content: "" }));
    const matches = unique.filter(({ path }) => requestedTarget(message, path, "", unique));
    if (matches.length !== 1) return;
    candidate = entries.find((entry) => entry.originalPath === matches[0].path);
  }
  if (candidate && (!requested || pathKey(requested) === pathKey(candidate.originalPath))) return candidate;
}

export function requestedTarget(message: string, path: string, current: string, files: NoteFile[]) {
  const targets = deleteTargets(message);
  if (targets) {
    const paths = files.map((file) => pathKey(file.path));
    const requested = pathKey(path);
    let authorized = false;
    for (const target of targets) {
      const key = target ?? pathKey(current);
      const byName = target !== null && !key.includes("/");
      const matches = paths.filter((candidate) => candidate === key || (byName && candidate.endsWith("/" + key)));
      if (matches.length !== 1) return false;
      if (matches[0] === requested) authorized = true;
    }
    return authorized;
  }

  // Restore requests also support references without the Markdown extension.
  if (!agentMutationApprovalFor(message).restore) return false;
  const input = message.replaceAll("\\", "/").toLowerCase();
  const key = path.toLowerCase();
  const stem = key.replace(/\.md$/, "");
  const leaf = stem.split("/").pop()!;
  const mentions = (name: string) => {
    const escaped = name.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
    return new RegExp("(?<![a-z0-9_./-])" + escaped + "(?:\\.md)?(?![a-z0-9_/-]|\\.[a-z0-9])", "i").test(input);
  };
  const unique = files.filter((file) => file.path.toLowerCase().split("/").pop() === leaf + ".md").length === 1;
  if ((stem.includes("/") && mentions(stem)) || (unique && mentions(leaf))) return true;
  return current.toLowerCase() === key && /(?:当前|这篇|这个|本篇)(?:的)?(?:笔记|文件|文档)|\b(?:current|this) (?:note|file|document)\b/i.test(input)
    && !/\.md\b/.test(input);
}
