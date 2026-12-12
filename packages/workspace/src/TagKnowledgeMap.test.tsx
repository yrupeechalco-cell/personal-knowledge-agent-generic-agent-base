/** @vitest-environment jsdom */
import { buildVaultIndex } from "@knowledge-agent/core";
import { LanguageProvider } from "@knowledge-agent/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PerspectiveCamera, Scene } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TagKnowledgeMap } from "./TagKnowledgeMap";

const gpu = vi.hoisted(() => ({
  create: vi.fn(),
  dispose: vi.fn(),
  render: vi.fn()
}));

vi.mock("three", async (importOriginal) => ({
  ...await importOriginal<typeof import("three")>(),
  WebGLRenderer: class {
    domElement = document.createElement("canvas");
    constructor() { gpu.create(); }
    setClearColor() {}
    setPixelRatio() {}
    setSize() {}
    render = gpu.render;
    dispose = gpu.dispose;
  }
}));

const index = buildVaultIndex([
  { path: "Lab/Alpha.md", content: "---\ntags: [Optics, Lens]\n---\n# Refraction\n[[Beta]]" },
  { path: "Lab/Beta.md", content: "---\ntags: [Optics, Spectrum]\n---\n# Color" },
  { path: "More/Gamma.md", content: "---\ntags: [Geometry]\n---\n# Geometry" }
]);
const onSelectNote = vi.fn();
const frames = new Map<number, FrameRequestCallback>();

function nextFrame() {
  const pending = [...frames.values()];
  frames.clear();
  act(() => pending.forEach((draw) => draw(16)));
}

beforeEach(() => {
  vi.resetAllMocks();
  let frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 920, 670));
});

afterEach(() => {
  cleanup();
  frames.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TagKnowledgeMap", () => {
  it("keeps sources, domain tabs and the SVG root usable when WebGL creation fails", () => {
    gpu.create.mockImplementation(() => { throw new Error("No WebGL"); });
    render(<TagKnowledgeMap index={index} theme="light" onSelectNote={onSelectNote} />);
    expect(screen.queryByTitle("重置镜头")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "来源域" }));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "missing" } });
    expect(screen.getByText("没有匹配结果")).toBeTruthy();
    fireEvent.change(search, { target: { value: " LAB/alpha " } });
    expect(screen.queryByText("Geometry")).toBeNull();
    expect(screen.getAllByText(/相对贡献/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getAllByTitle("Lab/Alpha.md")[0]);
    expect(onSelectNote).toHaveBeenCalledWith("Lab/Alpha.md");
    fireEvent.change(search, { target: { value: "#OPTICS" } });
    fireEvent.click(screen.getByRole("button", { name: "Optics" }));
    const root = screen.getByRole("region", { name: "Optics 知识根系" });
    expect(root.querySelectorAll(".knowledge-contribution")).toHaveLength(2);
    fireEvent.click(within(root).getByTitle("返回宏观知识地形"));
    expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("#OPTICS");
    expect(screen.getByRole("tab", { name: "来源域", selected: true })).toBeTruthy();
    expect(gpu.create).toHaveBeenCalledTimes(1);
  });

  it("stops rendering after context loss, retries on request and handles a later frame failure", () => {
    const { container, unmount } = render(<TagKnowledgeMap index={index} theme="dark" onSelectNote={onSelectNote} />);
    const canvas = container.querySelector("canvas")!;
    expect(frames.size).toBe(1);
    fireEvent(canvas, new Event("webglcontextlost", { cancelable: true }));
    expect(screen.getByRole("searchbox")).toBeTruthy();
    expect(container.querySelector("canvas")).toBeNull();
    expect(frames.size).toBe(0);
    expect(gpu.dispose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTitle("重试三维图谱"));
    expect(container.querySelector("canvas")).toBeTruthy();
    gpu.render.mockImplementationOnce(() => { throw new Error("Driver error"); });
    nextFrame();
    expect(screen.getByRole("searchbox")).toBeTruthy();
    expect(frames.size).toBe(0);
    unmount();
    expect(gpu.dispose).toHaveBeenCalledTimes(2);
  });

  it("can open the list even with WebGL and returns from a removed selection without a stale root", () => {
    const view = (data: typeof index) => <TagKnowledgeMap index={data} theme="light" onSelectNote={onSelectNote} />;
    const { rerender } = render(view(index));
    fireEvent.click(screen.getByTitle("关系列表"));
    fireEvent.click(screen.getByRole("button", { name: "Optics" }));
    rerender(view(buildVaultIndex([{ path: "test.md", content: "# Test\n#NewTag" }])));
    expect(screen.getByRole("button", { name: "NewTag" })).toBeTruthy();
    rerender(view(index));
    fireEvent.click(screen.getByTitle("三维图谱"));
    expect(gpu.create).toHaveBeenCalledTimes(2);
    expect(frames.size).toBe(1);
  });

  it("keeps untagged notes reachable and never starts a renderer for an empty graph", () => {
    const { rerender } = render(<TagKnowledgeMap index={buildVaultIndex([])} theme="light" onSelectNote={onSelectNote} />);
    expect(screen.getByRole("region", { name: "标签知识图谱" })).toBeTruthy();
    rerender(<TagKnowledgeMap index={buildVaultIndex([{ path: "Untitled.md", content: "# Untitled" }])} theme="dark" onSelectNote={onSelectNote} />);
    fireEvent.click(screen.getByTitle("Untitled.md"));
    expect(onSelectNote).toHaveBeenCalledWith("Untitled.md");
    expect(gpu.create).not.toHaveBeenCalled();
  });

  it("restores the scene if the selected 3D tag disappears and keeps articles reachable from the root", () => {
    const single = buildVaultIndex([{ path: "One.md", content: "---\ntags: [Solo]\n---\n# One" }]);
    const view = (data: typeof index) => <TagKnowledgeMap index={data} theme="dark" onSelectNote={onSelectNote} />;
    const { container, rerender } = render(view(single));
    const canvas = container.querySelector("canvas")!;
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    const event = { button: 0, clientX: 460, clientY: 335, pointerId: 1, pointerType: "mouse", isPrimary: true };
    fireEvent.pointerDown(canvas, event);
    fireEvent.pointerUp(canvas, event);
    expect(screen.getByRole("region", { name: "Solo 知识根系" })).toBeTruthy();
    expect(frames.size).toBe(0);
    fireEvent.click(screen.getByTitle("One.md"));
    expect(onSelectNote).toHaveBeenCalledWith("One.md");
    rerender(view(index));
    expect(container.querySelector("canvas")).toBeTruthy();
    expect(frames.size).toBe(1);
    rerender(view(single));
    expect(screen.queryByRole("region", { name: "Solo 知识根系" })).toBeNull();
  });

  it("surfaces untagged sources in a mixed vault without inventing a tag", () => {
    const data = buildVaultIndex([
      { path: "Tagged.md", content: "# Heading\n#Topic" },
      { path: "Drafts/Raw.md", content: "# Awaiting review" }
    ]);
    render(<TagKnowledgeMap index={data} theme="light" onSelectNote={onSelectNote} />);
    fireEvent.click(screen.getByTitle("关系列表"));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "awaiting" } });
    expect(screen.queryByText("没有匹配结果")).toBeNull();
    fireEvent.click(screen.getByTitle("Drafts/Raw.md"));
    expect(onSelectNote).toHaveBeenCalledWith("Drafts/Raw.md");
    fireEvent.change(search, { target: { value: "#Topic" } });
    expect(screen.queryByTitle("Drafts/Raw.md")).toBeNull();
    expect(screen.getByTitle("Tagged.md")).toBeTruthy();
  });

  it("separates co-tagging from linked pairs and opens the root with the keyboard", () => {
    const data = buildVaultIndex([
      { path: "A.md", content: "# First\n#Wave #Light [[B]] [[B]]" },
      { path: "B.md", content: "# Other\n#Light [[A]]" }
    ]);
    render(<TagKnowledgeMap index={data} theme="dark" onSelectNote={onSelectNote} />);
    fireEvent.click(screen.getByTitle("关系列表"));
    const link = screen.getByRole("button", { name: /#Wave/ });
    expect(link.textContent).toContain("原文双链 1");
    expect(link.textContent).toContain("同篇共现 1");
    fireEvent.click(screen.getByRole("button", { name: "Wave" }));
    const item = screen.getByRole("button", { name: "First · A.md" });
    fireEvent.focus(item);
    expect(screen.getByText(/被 1 篇文档引用/)).toBeTruthy();
    fireEvent.keyDown(item, { key: "Enter" });
    expect(onSelectNote).toHaveBeenCalledWith("A.md");
  });

  it("limits a related-tag filter to tags, not unrelated articles with the same file name", () => {
    const data = buildVaultIndex([
      { path: "A.md", content: "---\ntags: [Light, Wave]\n---\n# A" },
      { path: "Wave.md", content: "---\ntags: [Other]\n---\n# Wave" }
    ]);
    gpu.create.mockImplementation(() => { throw new Error("No WebGL"); });
    render(<TagKnowledgeMap index={data} theme="light" onSelectNote={onSelectNote} />);
    fireEvent.click(screen.getByRole("button", { name: /#Wave/ }));
    expect(screen.getByRole("button", { name: "Wave" })).toBeTruthy();
    expect(screen.queryByTitle("Wave.md")).toBeNull();
  });

  it("keeps English controls available after an initial render failure", () => {
    gpu.render.mockImplementationOnce(() => { throw new Error("No graphics"); });
    render(<LanguageProvider initialLocale="en"><TagKnowledgeMap index={index} theme="dark" onSelectNote={onSelectNote} /></LanguageProvider>);
    expect(screen.getByRole("searchbox", { name: "Search tags or source articles" })).toBeTruthy();
    expect(screen.getByTitle("Retry 3D map")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Sources" })).toBeTruthy();
    expect(gpu.dispose).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it("finds an article by heading even beyond the source preview and shows its related tags", () => {
    const data = buildVaultIndex(Array.from({ length: 16 }, (_, i) => ({
      path: `S/Doc${i}.md`, content: `---\ntags: [Light, Wave]\n---\n# Heading ${i}`
    })));
    gpu.create.mockImplementation(() => { throw new Error("No WebGL"); });
    render(<TagKnowledgeMap index={data} theme="dark" onSelectNote={onSelectNote} />);
    expect(screen.getAllByText(/同篇共现/).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "heading 9" } });
    expect(screen.queryByTitle("S/Doc0.md")).toBeNull();
    fireEvent.click(screen.getAllByTitle("S/Doc9.md")[0]);
    expect(onSelectNote).toHaveBeenCalledWith("S/Doc9.md");
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(screen.getByRole("region", { name: "Light 知识根系" }).querySelectorAll(".knowledge-contribution")).toHaveLength(12);
  });

  it("remembers a user-adjusted camera by domain across a theme change and clears it on reset", () => {
    const camera = () => gpu.render.mock.lastCall![1] as PerspectiveCamera;
    const { container, rerender } = render(<TagKnowledgeMap index={index} theme="light" onSelectNote={onSelectNote} />);
    const initial = camera().position.clone();
    fireEvent.wheel(container.querySelector("canvas")!, { deltaY: -300 });
    nextFrame();
    const zoomed = camera().position.clone();
    expect(zoomed.distanceTo(initial)).toBeGreaterThan(0.01);
    fireEvent.click(screen.getByRole("tab", { name: "脉络域" }));
    nextFrame();
    expect(camera().position.distanceTo(zoomed)).toBeGreaterThan(0.01);
    fireEvent.click(screen.getByRole("tab", { name: "分类域" }));
    nextFrame();
    expect(camera().position.distanceTo(zoomed)).toBeLessThan(0.001);
    rerender(<TagKnowledgeMap index={index} theme="dark" onSelectNote={onSelectNote} />);
    expect(camera().position.distanceTo(zoomed)).toBeLessThan(0.001);
    fireEvent.click(screen.getByTitle("重置镜头"));
    expect(camera().position.distanceTo(initial)).toBeLessThan(0.001);
  });

  it("keeps off-center application clusters in frame on narrow screens", () => {
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 340, 680));
    const data = buildVaultIndex(Array.from({ length: 48 }, (_, i) => ({
      path: `S/Doc${i}.md`, content: `---\ntags: [Topic${i}]\n---\n# Doc${i}`
    })));
    render(<TagKnowledgeMap index={data} theme="dark" onSelectNote={onSelectNote} />);
    fireEvent.click(screen.getByRole("tab", { name: "应用域" }));
    for (let i = 0; i < 90; i++) nextFrame();
    const [scene, camera] = gpu.render.mock.lastCall as [Scene, PerspectiveCamera];
    const projections = scene.children.flatMap((group) => group.children
      .filter((child) => child.userData.id)
      .map((node) => node.position.clone().project(camera)));
    expect(projections).toHaveLength(48);
    expect(Math.max(...projections.map(({ x }) => Math.abs(x)))).toBeLessThan(0.98);
  });
});
