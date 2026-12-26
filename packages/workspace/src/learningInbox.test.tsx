/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LanguageProvider } from "@knowledge-agent/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyVault } from "./KnowledgeWorkspace";
import { LearningInbox } from "./LearningInbox";
import { cleanLink, droppedText, matchingMedia, screenshotSource, type Snip } from "./learningIntake";

afterEach(cleanup);
const url = "https://www.bilibili.com/video/BV0123456789";
const item = { path: "123/entry.json", kind: "video", modifiedMs: 3 };

describe("local learning intake", () => {
  it("keeps video position but strips share tracking and rejects non-web bookmarks", () => {
    expect(cleanLink(url + "/?p=4&t=82&share_source=share")).toBe(url + "?p=4&t=82");
    expect(droppedText("[InternetShortcut]\r\nURL=" + url, "test.url", true).url).toBe(url);
    expect(() => droppedText("URL=file:///tmp/x", "test.url", true)).toThrow();
    expect(cleanLink("https://abc:123@example.com")).toBe("");
  });

  it("matches only the right BV and converts local subtitles into source lines", () => {
    const source = screenshotSource({ title: "课程视频 - bilibili", text: "BV0123456789" }, false);
    expect(source.url).toBe(url);
    expect(matchingMedia(source, [{ ...item, title: "课程视频", url: url.replace("89","88") }, { ...item, url }])).toHaveLength(1);
    expect(droppedText("WEBVTT\n\n00:01.100 --> 00:05.120\nHello\n\n00:05.120 --> 00:06.000\nWorld", "a.vtt", true).text).toBe("Hello\nWorld");
    expect(() => droppedText("bad", "a.srt", true)).toThrow();
  });

  it("discovers metadata locally, requests text only by click and revokes the session", async () => {
    const { read, clear, runModel, videoTitles } = mount();
    fireEvent.click(screen.getByText("Watch export or video folder"));
    await screen.findByText(item.path);
    expect(read).not.toHaveBeenCalled();
    expect(videoTitles).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/Match Bilibili/));
    fireEvent.click(await screen.findByText("Algebra"));
    await screen.findByDisplayValue("An observation.");
    expect(read).toHaveBeenCalledOnce();
    expect(runModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Stop watching"));
    await waitFor(() => expect(clear).toHaveBeenCalledOnce());
  });

  it("isolates incoming snips from pending answers and never forwards the link or Codex selection", async () => {
    const { runModel, emit, onArchive } = mount();
    let resolve!: (value: string) => void;
    runModel.mockReturnValueOnce(new Promise<string>(r => { resolve = r; }));
    act(() => emit({ text: "First source", title: "First" }));
    fireEvent.change(screen.getByLabelText("Source link"), { target: { value: "https://example.com/hide" } });
    expect(runModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Send to DeepSeek"));
    const request = runModel.mock.calls[0][0];
    expect(request.model).toBe("deepseek-v4-pro");
    expect(JSON.stringify(request)).not.toContain("example.com");
    expect(request.tools).toBeUndefined();
    act(() => emit({ text: "Second source", title: "Second" }));
    await act(async () => resolve(JSON.stringify({
      title: "Note one", summary: "Brief.", category: "Class", tags: ["point"], outline: ["Statement"],
      quote: "First source", question: "Why?"
    })));
    expect(screen.getByDisplayValue("Second source")).toBeTruthy();
    fireEvent.click(screen.getByText("Note one"));
    expect(onArchive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Save note"));
    expect(onArchive).toHaveBeenCalledWith("Class/Note one.md", expect.stringContaining("First source"));
    expect(onArchive.mock.calls[0][1]).not.toContain("Second source");
    expect(screen.getByDisplayValue("Second source")).toBeTruthy();
  });
});

function mount() {
  let notify!: (event: Snip) => void;
  const read = vi.fn(async () => ({ text: "An observation.", title: "Algebra", url, notice: "" }));
  const videoTitles = vi.fn(async (): Promise<[string,string,string][]> => [[item.path,"Algebra",url]]);
  const clear = vi.fn(async () => {});
  const runModel = vi.fn();
  const onArchive = vi.fn();
  const bridge = {
    choose: async () => "Exports", scan: async () => [item], read, clear, videoTitles,
    start: vi.fn(), ocr: vi.fn(), setHotkey: vi.fn(),
    subscribe: async (fn: (event: Snip) => void) => { notify = fn; return () => {}; }
  };
  const adapter = { learning: bridge, runModel, canOpenVault: true, loadInitialVault: () => createEmptyVault(), openVault: async () => createEmptyVault() };
  render(<LanguageProvider initialLocale="en"><LearningInbox adapter={adapter} active configured desktop
    model="codex:default" target="Library" onArchive={onArchive} onActivate={vi.fn()} onReview={vi.fn()}
    onPending={vi.fn()} onConfigure={vi.fn()} onConnect={vi.fn()}/></LanguageProvider>);
  return { emit: (event: Snip) => notify(event), runModel, onArchive, read, clear, videoTitles };
}
