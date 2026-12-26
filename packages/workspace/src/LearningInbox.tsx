import { useLocalization } from "@knowledge-agent/ui";
import { safetyDecisionForPath } from "@knowledge-agent/core";
import { CalendarPlus, ChevronLeft, Download, FilePlus2, FolderOpen, FolderSync, Inbox, LoaderCircle,
  Paperclip, RefreshCw, ScanText, Settings2, Sparkles, Video, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { KnowledgeWorkspaceAdapter } from "./KnowledgeWorkspace";
import { archiveMarkdown, archiveRequest, localPlan, parseArchive, safeFileStem, type ArchivePlan, type LearningSource } from "./learningArchive";
import { cleanLink, droppedText, matchingMedia, screenshotSource, type LearningItem } from "./learningIntake";
import { downloadText, errorMessage } from "./workspacePersistence";
import "./learningInbox.css";

export type { LearningBridge } from "./learningIntake";

type Props = {
  active: boolean;
  adapter: KnowledgeWorkspaceAdapter;
  model: string;
  configured: boolean;
  target: string | null;
  desktop: boolean;
  onActivate(): void;
  onConfigure(): void;
  onConnect(): void;
  onPending(pending: boolean, count: number): void;
  onArchive(path: string, content: string): void;
  onReview(text: string): void;
};

type Entry = {
  id: number;
  source: LearningSource;
  draft?: ArchivePlan;
  folder?: string;
  keywords?: string;
  reviewing?: boolean;
  pending?: boolean;
  error?: string;
};
const blank = (): LearningSource => ({ title: "", text: "", url: "", notice: "" });
const filled = ({ source, draft }: Entry) => Boolean(draft || source.text || source.title || source.url);
const itemId = (item: LearningItem) => item.path + ":" + item.modifiedMs;

export function LearningInbox(props: Props) {
  const { adapter, active, target } = props;
  const bridge = adapter.learning;
  const { locale } = useLocalization();
  const english = locale === "en";
  const l = (zh: string, en: string) => english ? en : zh;
  const [queue, setQueue] = useState<Entry[]>([]);
  const sequence = useRef(0);
  const entry = queue[0] ?? { id: 0, source: blank() };
  const { source, draft, pending, id } = entry;
  const [watch, setWatch] = useState<{ name: string }>();
  const [matchTitles, setMatchTitles] = useState(false);
  const [items, setItems] = useState<LearningItem[]>([]);
  const [unseen, setUnseen] = useState(0);
  const [scanError, setScanError] = useState("");
  const [hotkey, setHotkey] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const current = useRef(props);
  current.current = props;
  const count = queue.filter(filled).length;
  const isReview = draft && entry.reviewing;
  const model = props.model === "deepseek-v4-flash" ? props.model : "deepseek-v4-pro";

  function receive(...sources: LearningSource[]) {
    const added = sources.map(source => ({ id: ++sequence.current, source }));
    setQueue(old => [...added, ...old.filter(filled)]);
    setNotice("");
    current.current.onActivate();
  }

  function patch(change: Partial<Entry>) {
    setQueue(old => old.map(row => row.id === id ? { ...row, ...change } : row));
  }
  function updateSource(change: Partial<LearningSource>) {
    if (draft && !window.confirm(l("修改资料会清除当前整理稿，继续吗？", "Changing the source discards the current draft. Continue?"))) return;
    if (!id) receive({ ...source, ...change });
    else patch({ source: { ...source, ...change }, draft: undefined, keywords: undefined, error: "" });
  }
  function discard() {
    setQueue(old => old.filter(row => row.id !== id));
    setNotice("");
  }
  useEffect(() => { current.current.onPending(count > 0, count + unseen); }, [count, unseen]);
  useEffect(() => { if (active) setUnseen(0); }, [active, items]);

  useEffect(() => {
    if (!bridge) return;
    let closed = false;
    const subscription = bridge.subscribe(event => {
      if (closed) return;
      setCapturing(false);
      if (event.error) { setNotice(event.error); return; }
      receive(screenshotSource(event, english));
    });
    void subscription.catch(e => { if (!closed) setNotice(errorMessage(e)); });
    return () => { closed = true; void subscription.then(stop => stop(), () => {}); };
  }, [bridge, english]);

  useEffect(() => {
    if (!bridge || !watch) return;
    let cancelled = false;
    let timer: number;
    let last: Set<string> | undefined;
    async function poll() {
      try {
        const fresh = await bridge!.scan();
        if (cancelled) return;
        const previous = last;
        if (previous && !current.current.active) {
          const added = fresh.filter(item => !previous.has(itemId(item))).length;
          if (added) setUnseen(n => n + added);
        }
        last = new Set(fresh.map(itemId));
        if (matchTitles && fresh.some(item => /(^|\/)entry\.json$/i.test(item.path))) {
          const videos = new Map((await bridge!.videoTitles()).map(([path, title, url]) => [path, { title, url }]));
          if (cancelled) return;
          setItems(fresh.map(item => ({ ...item, ...videos.get(item.path) })));
        } else setItems(fresh);
        setScanError("");
      } catch (error) {
        if (!cancelled) { setItems([]); setScanError(errorMessage(error)); }
      } finally {
        if (!cancelled) timer = window.setTimeout(poll, 12000);
      }
    }
    void poll();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [bridge, watch, matchTitles]);

  if (!active) return null;

  async function action(run: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    try { await run(); } catch (error) { setNotice(errorMessage(error)); } finally { setBusy(false); }
  }

  async function ingest(files: File[]) {
    const incoming: LearningSource[] = [];
    const errors: string[] = [];
    for (const file of files.slice(0, 10)) {
      try {
        if (!safetyDecisionForPath(file.name).allowed) {
          errors.push(l("安全规则阻止读取：", "Blocked by safety rules: ") + file.name);
          continue;
        }
        if (file.type === "image/png" && bridge && file.size <= 4 * 1024 * 1024) {
          const text = await bridge.ocr(new Uint8Array(await file.arrayBuffer()));
          incoming.push(screenshotSource({ title: "", text }, english));
        } else if (/\.(txt|markdown|md|vtt|srt|url|csv)$/i.test(file.name) && file.size <= 1024 * 1024) {
          incoming.push(droppedText(await file.text(), file.name, english));
        } else errors.push(file.name + l("：格式不支持或文件过大", ": unsupported or too large"));
      } catch (e) { errors.push(errorMessage(e)); }
    }
    if (files.length > 10) errors.push(l("一次最多导入 10 份。", "Limit: 10 files at a time."));
    if (incoming.length) receive(...incoming);
    if (errors.length) setNotice(errors.join(" · "));
  }

  async function extract(useModel: boolean) {
    const currentSource = { ...source, url: cleanLink(source.url) };
    if (source.url && !currentSource.url) {
      patch({ error: l("请填写有效的网页地址。", "Enter a valid web address.") });
      return;
    }
    patch({ pending: true, error: "" });
    try {
      const plan = useModel && adapter.runModel && props.configured
        ? parseArchive(await adapter.runModel(archiveRequest(currentSource, model, english)), currentSource, english)
        : localPlan(currentSource, english);
      if (!currentSource.text.trim() && currentSource.url) {
        plan.body = currentSource.url;
        if (!source.title) plan.title = new URL(currentSource.url).hostname;
      }
      patch({ source: currentSource, pending: false, reviewing: true, draft: plan, keywords: plan.tags.join(", "),
        folder: plan.category ? safeFileStem(plan.category) : l("收集箱", "Inbox") });
    } catch (error) {
      patch({ pending: false, error: error instanceof Error ? error.message : l("DeepSeek 请求失败，请检查连接或使用本地整理。", "DeepSeek request failed. Check the connection or edit locally.") });
    }
  }

  const filename = safeFileStem(draft?.title ?? "") + ".md";
  const folder = entry.folder?.trim() ?? "";
  const path = folder ? folder + "/" + filename : filename;
  function save(download: boolean) {
    if (!draft) return;
    try {
      const tags = [...new Set((entry.keywords || "").split(/[,，、;；\n]/).map(tag => tag.trim().replace(/^#+/, "")).filter(Boolean))];
      const content = archiveMarkdown({ ...draft, tags }, source, english);
      if (download) { downloadText(content, filename, "text/markdown"); return; }
      if (folder && folder.split("/").some(piece => !piece || safeFileStem(piece) !== piece)) {
        throw new Error(l("目录名称无效。", "Invalid folder name."));
      }
      props.onArchive(path, content);
      discard();
    } catch (error) { patch({ error: errorMessage(error) }); }
  }

  const matches = matchingMedia(source, items);
  const label = (name: string) => ({ "aria-label": name, title: name });
  return (
    <section className="learn-inbox" aria-label={l("资料收集箱", "Inbox")}
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        if (busy) return;
        const files = Array.from(event.dataTransfer.files);
        if (files.length) void action(() => ingest(files));
        else if (event.dataTransfer.getData("text/plain")) receive(droppedText(event.dataTransfer.getData("text/plain"), "", english));
      }}
      onPaste={event => {
        if (!event.clipboardData.files.length) return;
        event.preventDefault();
        const files = Array.from(event.clipboardData.files);
        if (!busy) void action(() => ingest(files));
      }}>
      <div className="li-page">
        <header className="li-head">
          <h2><Inbox size={20}/>{l("资料收集箱", "Inbox")}</h2>
          <div className="li-actions">
            {bridge && <button type="button" disabled={busy || capturing} onClick={() => void action(async () => {
              setCapturing(true);
              try { await bridge.start(); } catch (e) { setCapturing(false); throw e; }
            })}><ScanText/>{capturing ? l("正在截图", "Capturing") : l("截图识字", "Capture")}</button>}
            <button type="button" disabled={busy} onClick={() => fileInput.current?.click()}><Paperclip/>{l("导入", "Import")}</button>
            <input type="file" hidden multiple ref={fileInput}
              accept={".md,.markdown,.txt,.csv,.srt,.vtt,.url" + (bridge ? ",.png" : "")}
              onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ""; if (files.length) void action(() => ingest(files)); }} />
            {bridge && adapter.selectAgentAttachments && <button type="button" disabled={busy} onClick={() => void action(async () => {
              const result = await adapter.selectAgentAttachments!(false);
              if (result.attachments.length) receive(...result.attachments.map(file => ({
                text: file.content, title: file.name.replace(/\.[^.]+$/, ""), notice: file.warning || (file.truncated ? l("已截断", "Truncated") : ""), url: ""
              })));
              setNotice(result.issues.join(" · "));
            })}>{l("文档与图片", "Docs & images")}</button>}
          </div>
        </header>
        {bridge && <div className="li-controls">
          <label title={l("仅在本次运行期间启用", "Enabled for this session only")}><input type="checkbox" checked={hotkey} disabled={busy}
            onChange={() => void action(async () => { await bridge.setHotkey(!hotkey); setHotkey(!hotkey); })}/>
            {l("全局截图", "Global capture")} <kbd>Ctrl+Alt+S</kbd></label>
          {watch ? <>
            <span className="li-watch" title={watch.name}><FolderSync/>{watch.name} · {items.length}</span>
            <button disabled={busy} {...label(l("刷新文件列表", "Refresh files"))} onClick={() => setWatch({ ...watch })}><RefreshCw/></button>
            <button disabled={busy} onClick={() => void action(async () => { await bridge.clear(); setWatch(undefined); setItems([]); setMatchTitles(false); setScanError(""); })}>
              <X/>{l("停止监看", "Stop watching")}</button>
          </> : <button disabled={busy} onClick={() => void action(async () => {
            const name = await bridge.choose();
            if (name) setWatch({ name });
          })}><FolderSync/>{l("监看导出或视频目录", "Watch export or video folder")}</button>}
        </div>}
        {watch && <div className="li-controls"><label>
          <input type="checkbox" checked={matchTitles} onChange={e => { setItems([]); setMatchTitles(e.target.checked); }}/>
          {l("从 entry.json 匹配 B 站视频标题和 BV 号", "Match Bilibili titles and BV IDs from entry.json")}
        </label></div>}
        {watch && bridge && <details className="li-list" open={!filled(entry)}>
          <summary>{l("本机文件 · 本次运行只读", "Local files · read-only this session")} · {items.length}</summary>
          <div>{items.map(item => <button key={itemId(item)} disabled={busy} title={item.path}
            onClick={() => void action(async () => receive(await bridge.read(item)))}>
            {item.kind === "video" ? <Video/> : <FilePlus2/>}<span>{item.title || item.path}</span>
            <time>{new Date(item.modifiedMs).toLocaleDateString(locale)}</time></button>)}</div>
          {!items.length && !scanError && <p>{l("尚未发现可导入的文件。", "No importable files found.")}</p>}
        </details>}
        {queue.length > 0 && <nav className="li-queue" aria-label={l("待整理", "Pending")}>
          {queue.map(row => <button key={row.id} aria-pressed={entry.id === row.id}
            onClick={() => setQueue(old => [row, ...old.filter(item => item.id !== row.id && filled(item))])}>
            {row.pending && <LoaderCircle className="li-spin"/>}<span>{row.draft?.title || row.source.title || row.source.text.trim().slice(0, 16) || row.source.url || l("新摘录", "New clip")}</span></button>)}
          <button disabled={!filled(entry)} {...label(l("新摘录", "New clip"))} onClick={() => receive(blank())}><FilePlus2/></button>
        </nav>}
        <div className="li-section">
          <strong>{isReview ? l("审核笔记", "Review note") : l("原始资料", "Source material")}</strong>
          {id > 0 && <button type="button" {...label(l("移出收集箱", "Dismiss item"))} onClick={() => {
            if (!filled(entry) || window.confirm(l("从本次收集箱移除？原文件不会被删除。", "Dismiss this item? Original files are untouched."))) discard();
          }}><X/></button>}
        </div>
        {source.notice && <div className="li-info">{source.notice}</div>}
        {isReview ? <>
          <label>{l("笔记标题", "Note title")}<input value={draft.title} maxLength={160} onChange={e => patch({ draft: { ...draft, title: e.target.value } })}/></label>
          <label>{l("一句话摘要", "Summary")}<textarea rows={2} value={draft.summary} onChange={e => patch({ draft: { ...draft, summary: e.target.value } })}/></label>
          <div className="li-row">
            <label>{l("分类", "Category")}<input value={draft.category} onChange={e => patch({ draft: { ...draft, category: e.target.value } })}/></label>
            <label>{l("标签", "Tags")}<input value={entry.keywords} onChange={e => patch({ keywords: e.target.value })}/></label>
          </div>
          <label>{l("正文", "Note body")}<textarea rows={9} value={draft.body} onChange={e => patch({ draft: { ...draft, body: e.target.value } })}/></label>
          <label>{l("存放目录", "Destination folder")}<input value={entry.folder ?? ""} onChange={e => patch({ folder: e.target.value })}/></label>
          <small className="li-path">{target ? target + " / " + path : filename}</small>
          <div className="li-actions">
            <button onClick={() => patch({ reviewing: false, error: "" })}><ChevronLeft/>{l("原文", "Source")}</button>
            <button onClick={() => props.onReview(draft.title)} disabled={!draft.title.trim()}><CalendarPlus/>{l("安排复习", "Plan review")}</button>
            <button onClick={() => save(true)} {...label(l("下载 Markdown", "Download Markdown"))}><Download/></button>
            {target ? <button className="li-primary" disabled={!draft.title.trim()} onClick={() => save(false)}><FilePlus2/>{props.desktop ? l("存入知识库", "Save note") : l("加入会话草稿", "Add to session")}</button>
              : <button className="li-primary" onClick={props.onConnect}><FolderOpen/>{l("连接知识库", "Connect library")}</button>}
          </div>
        </> : <>
          <label>{l("资料标题", "Source title")}<input value={source.title} disabled={pending} maxLength={256}
            placeholder={l("文章、视频或摘录标题", "Article, video or excerpt title")} onChange={e => updateSource({ title: e.target.value })}/></label>
          <label>{l("来源链接", "Source link")}<input type="url" value={source.url} disabled={pending} placeholder="https://"
            onChange={e => updateSource({ url: e.target.value })}/></label>
          <label>{l("摘录", "Excerpt")}<textarea value={source.text} disabled={pending} rows={9}
            onPaste={event => {
              if (source.text || source.url || event.clipboardData.files.length) return;
              const raw = event.clipboardData.getData("text/plain");
              if (cleanLink(raw) && !/\s/.test(raw.trim())) {
                event.preventDefault(); updateSource({ url: cleanLink(raw) });
              }
            }}
            placeholder={l("粘贴微信摘录、视频字幕或收藏链接", "Paste excerpts, subtitles or a bookmark")}
            onChange={e => updateSource({ text: e.target.value })}/></label>
          {bridge && matches.length > 0 && <div className="li-actions"><strong>{l("可能相关", "Possible matches")}</strong>
            {matches.map(item => <button disabled={pending || busy} key={itemId(item)} onClick={() => void action(async () => {
              const related = await bridge.read(item);
              if (related.text && source.text.includes(related.text)) {
                setNotice(l("字幕已经在摘录中。", "These subtitles are already in the excerpt."));
                return;
              }
              updateSource({ title: source.title || related.title, url: source.url || related.url,
                text: [source.text, related.text].filter(Boolean).join("\n\n"), notice: related.notice });
            })} title={item.path}><Video/>{item.title || item.path}</button>)}
          </div>}
          <div className="li-info">{source.text.length.toLocaleString(locale)} / 24,000 · {
            !adapter.runModel ? l("网页端本地整理", "Local editing on web") :
            l("仅「发送给 DeepSeek」会发送标题和摘录。", "Only Send to DeepSeek shares the title and excerpt.")}</div>
          <div className="li-actions">
            <button disabled={pending || !(source.text.trim() || source.url.trim())} onClick={() => draft ? patch({ reviewing: true }) : void extract(false)}>
              <FilePlus2/>{draft ? l("返回整理稿", "Back to draft") : l("本地整理", "Edit locally")}</button>
            {adapter.runModel && (props.configured ? <button className="li-primary" disabled={pending || !source.text.trim() || source.text.length > 24000}
              onClick={() => { if (!draft || window.confirm(l("用新结果替换当前整理稿？", "Replace your draft with a new result?"))) void extract(true); }}>
              {pending ? <LoaderCircle className="li-spin"/> : <Sparkles/>}{pending ? l("正在整理", "Organizing") : l("发送给 DeepSeek", "Send to DeepSeek")}</button>
              : <button onClick={props.onConfigure}><Settings2/>{l("配置 DeepSeek", "Configure DeepSeek")}</button>)}
          </div>
        </>}
        {[notice, scanError, entry.error].filter(Boolean).map((error, i) => <p key={i} role="alert">{error}</p>)}
      </div>
    </section>
  );
}
