import type { LearningSource } from "./learningArchive";

export type LearningItem = { path: string; modifiedMs: number; kind: string; title?: string; url?: string };
export type Snip = { title: string; text: string; error?: string };
export type LearningBridge = {
  choose(): Promise<string | null>;
  scan(): Promise<LearningItem[]>;
  videoTitles(): Promise<[string, string, string][]>;
  read(item: LearningItem): Promise<LearningSource>;
  clear(): Promise<void>;
  start(): Promise<void>;
  ocr(bytes: Uint8Array): Promise<string>;
  setHotkey(enabled: boolean): Promise<void>;
  subscribe(handler: (event: Snip) => void): Promise<() => void>;
};

export function cleanLink(text: string) {
  try {
    const url = new URL(text.trim());
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
    if (url.hostname === "bilibili.com" || url.hostname.endsWith(".bilibili.com")) {
      const id = url.pathname.match(/^\/video\/(BV[A-Za-z0-9]{10}|av\d+)(?:\/|$)/)?.[1];
      if (id) {
        const p = url.searchParams.get("p") ?? "";
        const t = url.searchParams.get("t") ?? "";
        const canonical = new URL("https://www.bilibili.com/video/" + id);
        if (/^\d+$/.test(p)) canonical.searchParams.set("p", p);
        if (/^\d+$/.test(t)) canonical.searchParams.set("t", t);
        return canonical.href;
      }
    }
    return url.href;
  } catch { return ""; }
}

export function videoId(value: string) {
  return value.match(/BV[a-zA-Z0-9]{10}(?![a-zA-Z0-9])/u)?.[0];
}

export function screenshotSource(event: Snip, english: boolean): LearningSource {
  const id = videoId(event.title) || videoId(event.text);
  return {
    title: event.title.replace(/\s*[-_]\s*(?:哔哩哔哩|bilibili|Google Chrome|Microsoft Edge).*$/i, "").trim(),
    url: id ? "https://www.bilibili.com/video/" + id : "",
    text: event.text, notice: english ? "Screenshot · visible text only" : "截图 · 仅识别画面文字"
  };
}

export function matchingMedia(source: LearningSource, items: LearningItem[]) {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const title = norm(source.title);
  const id = videoId(source.url) || videoId(source.text);
  return items.filter(item => {
    if (item.kind !== "video" && item.kind !== "subtitle") return false;
    const fileId = videoId(item.url ?? "") || videoId(item.path);
    if (fileId && id) return id === fileId;
    const stem = norm(item.path.split("/").pop()!.replace(/\.[^.]*$/, ""));
    const name = norm(item.title?.split(" / ")[0] ?? stem);
    return (name.length >= 4 && title.includes(name)) || (title.length >= 4 && norm(item.title || item.path).includes(title));
  }).slice(0, 4);
}

export function droppedText(raw: string, name: string, english: boolean): LearningSource {
  let text = raw.replace(/^\uFEFF/, "").trim();
  if (/\.(srt|vtt)$/i.test(name)) {
    text = text.replace(/\r\n?/g, "\n").split(/\n{2,}/).flatMap(block => {
      const lines = block.split("\n");
      const cue = lines.findIndex(line => /\d\d:\d\d[.,]\d+\s+-->\s+/.test(line));
      return cue < 0 ? [] : lines.slice(cue + 1);
    }).map(line => line.replace(/<[^>]+>/g, "")).join("\n");
    if (!text.trim()) throw new Error(english ? "No valid subtitles." : "未识别到有效字幕。");
  }
  const bookmark = /\.url$/i.test(name);
  const link = bookmark ? text.match(/^URL=(.+)$/im)?.[1] : text.match(/https?:\/\/[^\s<>【】]+/i)?.[0];
  const url = cleanLink(link ?? "");
  if (bookmark && !url) throw new Error(english ? "Invalid bookmark." : "收藏链接无效。");
  if (bookmark || (url && text === link)) text = "";
  return { title: name.replace(/\.[^.]+$/, ""), text, url, notice: "" };
}
