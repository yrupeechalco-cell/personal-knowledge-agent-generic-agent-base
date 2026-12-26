/** @vitest-environment jsdom */
import { buildVaultIndex } from "@knowledge-agent/core";
import { LanguageProvider } from "@knowledge-agent/ui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { PerspectiveCamera, Scene, Sprite } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TagKnowledgeMap, type TagMapMemory } from "./TagKnowledgeMap";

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
let resize: () => void;

function nextFrame() {
  const pending = [...frames.values()];
  frames.clear();
  act(() => pending.forEach((draw) => draw(16)));
}

function settleScene() {
  for (let i = 0; i < 240 && frames.size; i++) nextFrame();
  expect(frames.size).toBe(0);
}

beforeEach(() => {
  vi.resetAllMocks();
  let frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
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
  it("isolates progress by vault and paints the 3D core and label when returning to the map", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value)
    });
    const view = (scope: string) => <TagKnowledgeMap index={index} learningScope={scope}
      memory={{ selectedId: "optics" }} theme="light" onSelectNote={onSelectNote} />;
    const { rerender, container } = render(view("one"));
    fireEvent.click(screen.getByRole("button", { name: "已掌握" }));
    expect([...storage.values()].map(value => JSON.parse(value))).toEqual([{ optics: "mastered" }]);
    rerender(view("two"));
    expect(screen.getByRole("button", { name: "未学习", pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "研究中" }));
    function checkScene(label: string, tint: number) {
      fireEvent.click(screen.getByTitle("返回宏观知识地形"));
      settleScene();
      expect(container.querySelector(".tag-knowledge-label-layer")?.textContent).toContain(label);
      const scene = gpu.render.mock.lastCall![0] as Scene;
      const node = scene.children.flatMap(group => group.children).find(child => child.userData.id === "optics")!;
      expect((node.children[2] as Sprite).material.color.getHex()).toBe(tint);
    }
    checkScene("◐ Optics", 0xf4ac19);
    rerender(view("one"));
    expect(screen.getByRole("button", { name: "已掌握", pressed: true })).toBeTruthy();
    checkScene("✓ Optics", 0x19bb61);
    rerender(view("two"));
    fireEvent.click(screen.getByRole("button", { name: "未学习" }));
    expect([...storage.values()]).toContain("{}");
  });

  it("follows evidenced recommendations, plans the displayed tag and retraces the trail", () => {
    const plan = vi.fn();
    const storage = { getItem: vi.fn(), setItem: vi.fn() };
    vi.stubGlobal("localStorage", storage);
    render(<LanguageProvider initialLocale="en">
      <TagKnowledgeMap index={index} theme="dark" onSelectNote={onSelectNote}
        memory={{ view: "list", selectedId: "optics" }} onPlanTag={plan} />
    </LanguageProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Studying" }));
    fireEvent.click(screen.getByRole("button", { name: /Explore next.*#Lens.*Not started/ }));
    fireEvent.click(screen.getByRole("button", { name: "Plan review" }));
    expect(plan).toHaveBeenCalledWith("Lens");
    fireEvent.click(screen.getByRole("button", { name: "Mastered" }));
    fireEvent.click(screen.getByRole("button", { name: /Back to.*Optics/ }));
    expect(screen.getByRole("button", { name: "Studying", pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Explore next.*#Spectrum/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /#Lens.*Mastered/ })).toBeTruthy();
    expect(screen.queryByText(/#Geometry/)).toBeNull();
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps edits in vault memory when storage is blocked and opens root evidence", () => {
    const blocked = () => { throw new Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
    const memory: TagMapMemory = { selectedId: "optics" };
    const mount = () => render(<TagKnowledgeMap index={index} theme="dark" memory={memory}
      learningScope="blocked" onSelectNote={onSelectNote} />);
    const first = mount();
    fireEvent.click(screen.getByRole("button", { name: "研究中" }));
    first.unmount();
    mount();
    expect(screen.getByText(/仅本次会话有效/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "研究中", pressed: true })).toBeTruthy();
    expect(screen.queryByText("安排复习")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看关系依据：Optics · Lens" }));
    expect(screen.getByRole("region", { name: "关系依据" })).toBeTruthy();
  });

  it("traces both kinds of evidence and jumps to the first real reference, even beyond three neighbours", () => {
    const data = buildVaultIndex([
      { path: "A.md", content: "# First\r\n#Wave #Light #Sound #Water #Lens\r\n`[[B]]`\r\n查阅 [[B]] [[B]]" },
      { path: "B.md", content: "# Other\n#Light [[A]]" }
    ]);
    const jump = vi.fn();
    render(<TagKnowledgeMap index={data} theme="dark" onSelectNote={onSelectNote} onCitation={jump} />);
    fireEvent.click(screen.getByTitle("关系列表"));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "#light" } });
    fireEvent.click(screen.getByText(/更多关系/));
    fireEvent.click(screen.getByRole("button", { name: "查看关系依据：Light · Wave" }));
    const evidence = screen.getByRole("region", { name: "关系依据" });
    expect(within(evidence).getByText("同篇共现")).toBeTruthy();
    fireEvent.click(within(evidence).getByText(/查阅/));
    expect(jump).toHaveBeenCalledWith("A.md", undefined, 4);
    fireEvent.click(within(evidence).getByText("B.md:2 → A.md"));
    expect(jump).toHaveBeenCalledWith("B.md", undefined, 2);
  });

  it("stops scheduling WebGL frames once the scene settles and wakes up for zoom", () => {
    const { container } = render(<TagKnowledgeMap index={index} theme="light" onSelectNote={onSelectNote} />);
    settleScene();
    expect(gpu.render).toHaveBeenCalled();
    gpu.render.mockClear();
    nextFrame();
    expect(gpu.render).not.toHaveBeenCalled();

    const canvas = container.querySelector("canvas")!;
    fireEvent.wheel(canvas, { deltaY: -200 });
    fireEvent.wheel(canvas, { deltaY: -100 });
    expect(frames.size).toBe(1);
    settleScene();
    expect(gpu.render).toHaveBeenCalled();
  });

  it.each([0, 2])("continues a button %i drag through damping and then idles", (button) => {
    const { container } = render(<TagKnowledgeMap index={index} theme="dark" onSelectNote={onSelectNote} />);
    settleScene();
    const camera = gpu.render.mock.lastCall![1] as PerspectiveCamera;
    const canvas = container.querySelector("canvas")!;
    Object.defineProperty(canvas, "clientHeight", { value: 670 });
    canvas.setPointerCapture = vi.fn();
    canvas.releasePointerCapture = vi.fn();
    const event = { button, clientX: 20, clientY: 30, pointerId: 1, pointerType: "mouse", isPrimary: true };
    fireEvent.pointerDown(canvas, event);
    fireEvent.pointerMove(canvas, { ...event, clientX: 150 });
    fireEvent.pointerUp(canvas, { ...event, clientX: 150 });
    const released = camera.position.clone();
    nextFrame();
    expect(camera.position.distanceTo(released)).toBeGreaterThan(0.01);
    expect(frames.size).toBe(1);
    settleScene();
    expect(gpu.create).toHaveBeenCalledOnce();
  });

  it("redraws labels and the minimap on demand after the scene is idle", () => {
    let viewport = new DOMRect(0, 0, 920, 670);
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-tag-overlay") ? new DOMRect(0, 0, 80, 30) : viewport;
    });
    const { container, unmount } = render(<TagKnowledgeMap index={index} theme="light" onSelectNote={onSelectNote} />);
    settleScene();
    const label = container.querySelector<HTMLElement>(".tag-knowledge-label")!;
    const before = label.style.transform;
    expect(label.style.visibility).toBe("visible");
    viewport = new DOMRect(0, 0, 760, 480);
    resize();
    resize();
    expect(frames.size).toBe(1);
    settleScene();
    expect(label.style.visibility).toBe("visible");
    expect(label.style.transform).not.toBe(before);

    for (let i = 0; i < 2; i++) {
      fireEvent.click(screen.getByTitle("显示小地图"));
      const minimap = container.querySelector<HTMLCanvasElement>(".tag-knowledge-minimap")!;
      const draw = vi.spyOn(minimap, "getContext").mockClear();
      nextFrame();
      expect(draw).toHaveBeenCalledWith("2d");
      expect(frames.size).toBe(0);
      fireEvent.click(screen.getByTitle("隐藏小地图"));
      settleScene();
    }
    unmount();
    resize();
    expect(frames.size).toBe(0);
  });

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

  it.each([false, true])("stops rendering after context loss (idle: %s), retries and handles a later frame failure", (idle) => {
    const { container, unmount } = render(<TagKnowledgeMap index={index} theme="dark" onSelectNote={onSelectNote} />);
    const canvas = container.querySelector("canvas")!;
    expect(frames.size).toBe(1);
    if (idle) settleScene();
    const staleResize = resize;
    fireEvent(canvas, new Event("webglcontextlost", { cancelable: true }));
    expect(screen.getByRole("searchbox")).toBeTruthy();
    expect(container.querySelector("canvas")).toBeNull();
    expect(frames.size).toBe(0);
    expect(gpu.dispose).toHaveBeenCalledTimes(1);
    staleResize();
    fireEvent(canvas, new Event("webglcontextrestored"));
    expect(frames.size).toBe(0);
    fireEvent.click(screen.getByTitle("重试三维图谱"));
    const retryCanvas = container.querySelector("canvas")!;
    expect(retryCanvas).not.toBe(canvas);
    expect(frames.size).toBe(1);
    settleScene();
    fireEvent(retryCanvas, new Event("webglcontextrestored"));
    expect(frames.size).toBe(1);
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
    settleScene();
    fireEvent.pointerMove(canvas, event);
    expect(container.querySelector(".tag-knowledge-insight")).toBeTruthy();
    expect(frames.size).toBe(1);
    nextFrame();
    expect(frames.size).toBe(1);
    settleScene();
    fireEvent.pointerMove(canvas, event);
    expect(frames.size).toBe(0);
    fireEvent.pointerLeave(canvas);
    expect(frames.size).toBe(1);
    settleScene();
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
    settleScene();
    const initial = camera().position.clone();
    fireEvent.wheel(container.querySelector("canvas")!, { deltaY: -300 });
    nextFrame();
    const zoomed = camera().position.clone();
    expect(zoomed.distanceTo(initial)).toBeGreaterThan(0.01);
    settleScene();
    fireEvent.click(screen.getByRole("tab", { name: "脉络域" }));
    nextFrame();
    expect(frames.size).toBe(1);
    expect(camera().position.distanceTo(zoomed)).toBeGreaterThan(0.01);
    settleScene();
    fireEvent.click(screen.getByRole("tab", { name: "分类域" }));
    nextFrame();
    expect(camera().position.distanceTo(zoomed)).toBeLessThan(0.001);
    settleScene();
    rerender(<TagKnowledgeMap index={index} theme="dark" onSelectNote={onSelectNote} />);
    expect(camera().position.distanceTo(zoomed)).toBeLessThan(0.001);
    settleScene();
    fireEvent.click(screen.getByTitle("重置镜头"));
    expect(camera().position.distanceTo(initial)).toBeLessThan(0.001);
    expect(frames.size).toBe(1);
    settleScene();
    fireEvent.click(screen.getByTitle("适配全部节点"));
    expect(frames.size).toBe(1);
    settleScene();
  });

  it("restores the last domain, zoom, minimap and root across a trip to a note, never to a new vault", () => {
    const memory: TagMapMemory = {};
    const camera = () => (gpu.render.mock.lastCall![1] as PerspectiveCamera).position.clone();
    const mount = (state: TagMapMemory) => render(
      <TagKnowledgeMap memory={state} index={index} theme="light" onSelectNote={onSelectNote} />
    );
    const first = mount(memory);
    settleScene();
    fireEvent.click(screen.getByRole("tab", { name: "脉络域" }));
    fireEvent.click(screen.getByTitle("显示小地图"));
    settleScene();
    const original = camera();
    fireEvent.wheel(first.container.querySelector(".tag-knowledge-scene canvas")!, { deltaY: -300 });
    settleScene();
    const zoomed = camera();
    expect(zoomed.distanceTo(original)).toBeGreaterThan(0.01);
    first.unmount();
    expect(frames.size).toBe(0);

    const second = mount(memory);
    settleScene();
    expect(screen.getByRole("tab", { name: "脉络域" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTitle("隐藏小地图")).toBeTruthy();
    expect(camera().distanceTo(zoomed)).toBeLessThan(0.001);
    fireEvent.click(screen.getByTitle("关系列表"));
    fireEvent.change(second.container.querySelector(".tag-list-search input")!, { target: { value: "Optics" } });
    fireEvent.click(second.container.querySelector(".tag-list-tag")!);
    expect(second.container.querySelector(".tag-root-view")).toBeTruthy();
    second.unmount();
    const third = mount(memory);
    expect(third.container.querySelector(".tag-root-view")).toBeTruthy();
    third.unmount();

    const fresh = mount({});
    expect(fresh.container.querySelector(".tag-knowledge-scene canvas")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "分类域" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTitle("显示小地图")).toBeTruthy();
    expect(camera().distanceTo(zoomed)).toBeGreaterThan(0.01);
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
