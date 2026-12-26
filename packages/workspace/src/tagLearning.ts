export type TagStatus = "unlearned" | "studying" | "mastered";
export type TagProgress = ReadonlyMap<string, TagStatus>;

const prefix = "knowledge-agent:tag-learning:v1:";

export function loadTagProgress(scope?: string): TagProgress {
  const progress = new Map<string, TagStatus>();
  if (scope === undefined) return progress;
  try {
    const data: unknown = JSON.parse(localStorage.getItem(prefix + scope) ?? "{}");
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [id, status] of Object.entries(data)) {
        if (status === "studying" || status === "mastered") progress.set(id, status);
      }
    }
  } catch {
    // Storage may be blocked or contain a partial record.
  }
  return progress;
}

export function saveTagProgress(scope: string, progress: TagProgress): boolean {
  try {
    localStorage.setItem(prefix + scope, JSON.stringify(Object.fromEntries(progress)));
    return true;
  } catch {
    return false;
  }
}
