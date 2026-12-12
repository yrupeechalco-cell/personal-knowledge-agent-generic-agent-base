import type { ModelTurnResponse } from "@knowledge-agent/agent";
import type { NoteFile } from "@knowledge-agent/core";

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

export function agentMutationApprovalFor(input: string) {
  if (!isInstruction(input)) return { create: false, delete: false, restore: false };
  const document = /文件|文档|笔记|markdown|\b(?:notes?|files?|documents?|md)\b/i.test(input);
  const restore = /恢复|撤回|还原|回溯|\b(?:restore|undo|recover)\b/i.test(input);
  return {
    create: document && /新建|创建|生成|建立|写入|产出|建个|建一个|\b(?:create|generate|make)\b/i.test(input),
    delete: !restore && document && /删除|移除|清除|\b(?:delete|remove|trash)\b/i.test(input),
    restore: restore && (document || /删除|刚才|上次|回收|deletion|trash/i.test(input))
  };
}

// Only a unique filename or an explicit path can authorize a specific note.
export function requestedTarget(message: string, path: string, current: string, files: NoteFile[]) {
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
