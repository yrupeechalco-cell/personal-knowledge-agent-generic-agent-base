import { buildSafetyManifest, normalizePath, planLinkedMove, type NoteFile } from "@knowledge-agent/core";
import type { PathMove } from "./KnowledgeWorkspace";

export type ReviewedMove = ReturnType<typeof prepareMove>;

export function prepareMove(before: NoteFile[], moves: PathMove[], fromClipboard: boolean) {
  const normalized = new Map<string, string>();
  const paths = new Set(before.map((file) => file.path.toLowerCase()));
  for (const { from, to } of moves) {
    if (!paths.delete(from.toLowerCase())) throw new Error("文档已变化，请重新操作。");
    normalized.set(from.toLowerCase(), to);
  }
  for (const { to } of moves) {
    const invalid = to !== normalizePath(to) || !/\.md$/i.test(to) || /[<>:"|?*\u0000-\u001f]/.test(to)
      || to.split("/").some((part) => !part || part === "." || part === ".." || /[. ]$/.test(part));
    if (invalid) throw new Error("请输入知识库内的有效文档路径。");
    if (paths.has(to.toLowerCase())) throw new Error("目标位置已有同名文档。");
    paths.add(to.toLowerCase());
  }
  const safety = buildSafetyManifest(moves.flatMap(({ from, to }) => [from, to]));
  if (safety.excluded.length) throw new Error("安全规则不允许移动到该路径。");
  const plan = planLinkedMove(before, moves);
  if (plan.unresolved) throw new Error("无法安全更新所有引用，未移动文档。");
  return { ...plan, before, moves, normalized, fromClipboard };
}
