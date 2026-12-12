// @vitest-environment jsdom

import type { NoteGraph } from "@knowledge-agent/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StarGraph, type StarGraphProps } from "./StarGraph";

const graph: NoteGraph = {
  center: "",
  nodes: ["A.md", "B.md", "C.md"].map((id) => ({
    id, label: id, depth: 1, resolved: true, direction: "related"
  })),
  edges: []
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(overrides: Partial<StarGraphProps> = {}) {
  let serial = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++serial, callback);
    return serial;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  function frame(count = 1) {
    act(() => {
      for (let i = 0; i < count; i++) {
        for (const [id, callback] of [...frames]) {
          if (frames.delete(id)) callback(0);
        }
      }
    });
  }

  const onSelect = vi.fn();
  const onDelete = vi.fn();
  const onDeleteMany = vi.fn();
  const onSelectionChange = vi.fn();
  const onViewportChange = vi.fn();
  const props = {
    graph, onSelect, onDelete, onDeleteMany, onSelectionChange, onViewportChange,
    viewport: { x: 0, y: 0, scale: 1 },
    ...overrides
  };
  const { container, rerender } = render(<StarGraph {...props} />);
  const svg = container.querySelector<SVGSVGElement>("svg[role=img]")!;
  const trash = container.querySelector<HTMLButtonElement>(".graph-trash")!;
  // Screen origin (40, 110), including vertical letterboxing; two CSS pixels per SVG unit.
  Object.assign(svg, {
    getBoundingClientRect: () => new DOMRect(40, 30, 1520, 1200),
    getScreenCTM: () => ({
      inverse: () => ({ a: 0.5, d: 0.5, b: 0, c: 0, e: -20, f: -55 })
    }),
    createSVGPoint: () => ({
      x: 0, y: 0,
      matrixTransform(m: DOMMatrix) {
        return { x: this.x * m.a + m.e, y: this.y * m.d + m.f };
      }
    })
  });
  if (trash) trash.getBoundingClientRect = () => new DOMRect(1480, 1090, 40, 40);
  frame();
  const nodes = Array.from(svg.querySelectorAll<SVGGElement>(".graph-node"));
  for (const element of [svg, ...nodes]) {
    Object.assign(element, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn(), hasPointerCapture: () => true });
  }
  function point(index: number) {
    const dot = nodes[index].querySelector("circle.graph-node-dot")!;
    const { x, y, scale } = props.viewport;
    return at(40 + 2 * (x + Number(dot.getAttribute("cx")) * scale), 110 + 2 * (y + Number(dot.getAttribute("cy")) * scale));
  }
  return {
    svg, nodes, trash, frame, point, onDelete, onDeleteMany, onSelect, onSelectionChange, onViewportChange,
    update: (next: Partial<StarGraphProps>) => rerender(<StarGraph {...props} {...next} />)
  };
}

function at(clientX: number, clientY: number) {
  return { clientX, clientY, button: 0, pointerId: 7, isPrimary: true };
}
const overTrash = at(1500, 1110);

describe("file graph selection", () => {
  it("uses the release point for a reverse Ctrl drag from a node, even after releasing Ctrl", () => {
    const { nodes, point, onSelect, onSelectionChange, onDelete, onViewportChange } =
      mount({ viewport: { x: 31, y: -20, scale: 0.7 } });
    const start = point(1);
    const end = point(0);
    fireEvent.pointerDown(nodes[1], { ...at(start.clientX + 2, start.clientY + 2), ctrlKey: true });
    fireEvent.pointerMove(nodes[1], at(start.clientX - 10, start.clientY - 10));
    fireEvent.pointerUp(nodes[1], at(end.clientX - 2, end.clientY - 2));
    expect(onSelectionChange.mock.calls).toEqual([[["A.md", "B.md"]]]);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(onViewportChange).not.toHaveBeenCalled();
  });

  it("holds the layout still while drawing a box, then resumes it", () => {
    const { svg, frame, point, onSelectionChange } = mount();
    const a = point(0);
    fireEvent.pointerDown(svg, { ...at(a.clientX - 3, a.clientY - 3), ctrlKey: true });
    fireEvent.pointerMove(svg, at(a.clientX + 3, a.clientY + 3));
    frame(10);
    expect(point(0)).toEqual(a);
    fireEvent.pointerUp(svg, at(a.clientX + 3, a.clientY + 3));
    expect(onSelectionChange.mock.calls).toEqual([[["A.md"]]]);
    frame();
    expect(point(0)).not.toEqual(a);
  });

  it("toggles one node with Shift, without opening it, and clears with a blank click", () => {
    const { svg, nodes, point, onSelect, onSelectionChange, update } = mount({ selectedPaths: ["A.md"] });
    const extra = { ...point(1), shiftKey: true };
    fireEvent.pointerDown(nodes[1], extra);
    fireEvent.pointerUp(nodes[1], extra);
    update({ selectedPaths: ["A.md", "B.md"] });
    fireEvent.pointerDown(nodes[0], { ...point(0), shiftKey: true });
    fireEvent.pointerUp(nodes[0], point(0));
    update({ selectedPaths: ["B.md"] });
    fireEvent.pointerDown(svg, at(100, 180));
    fireEvent.pointerUp(svg, at(100, 180));
    expect(onSelectionChange.mock.calls).toEqual([[["A.md", "B.md"]], [["B.md"]], [[]]]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not open or clear on an unmatched release, right click or cancelled box", () => {
    const { svg, nodes, point, onSelect, onSelectionChange } = mount({ selectedPaths: ["A.md"] });
    fireEvent.pointerUp(nodes[0], point(0));
    const right = { ...point(1), button: 2 };
    fireEvent.pointerDown(nodes[1], right);
    fireEvent.pointerUp(nodes[1], right);
    fireEvent.pointerDown(svg, { ...at(100, 180), ctrlKey: true });
    fireEvent.pointerMove(svg, at(250, 300));
    fireEvent.pointerCancel(svg, at(250, 300));
    expect(svg.querySelector(".graph-selection-box")).toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });
});

describe("file graph trash", () => {
  it("routes a click through the pointer-transparent trash to exactly the visible selection", () => {
    const { svg, nodes, onDeleteMany, onDelete, onSelect, onSelectionChange } =
      mount({ selectedPaths: ["A.md", "B.md"] });
    // The trash has pointer-events: none, so a node or the SVG underneath receives the press.
    fireEvent.pointerDown(svg, overTrash);
    fireEvent.pointerUp(svg, overTrash);
    expect(onDeleteMany.mock.calls).toEqual([[["A.md", "B.md"]]]);
    fireEvent.pointerDown(nodes[2], overTrash);
    fireEvent.pointerUp(nodes[2], overTrash);
    expect(onDeleteMany).toHaveBeenCalledTimes(2);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("never treats passing over the trash, a cancelled click or a changed selection as batch confirmation", () => {
    const { svg, nodes, point, update, onDeleteMany, onDelete, onSelect } = mount({ selectedPaths: ["A.md"] });
    fireEvent.pointerDown(nodes[0], point(0));
    fireEvent.pointerMove(nodes[0], overTrash);
    fireEvent.pointerUp(nodes[0], at(1479, 1110));
    fireEvent.pointerDown(svg, at(1420, 1110));
    fireEvent.pointerUp(svg, overTrash);
    fireEvent.pointerDown(svg, overTrash);
    fireEvent.pointerMove(svg, at(1300, 1110));
    fireEvent.pointerUp(svg, overTrash);
    fireEvent.pointerDown(svg, overTrash);
    fireEvent.pointerCancel(svg, overTrash);
    fireEvent.pointerDown(svg, overTrash);
    update({ selectedPaths: ["B.md"] });
    fireEvent.pointerUp(svg, overTrash);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onDeleteMany).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("ignores a secondary touch even if it starts before a primary gesture", () => {
    const { nodes, point, onDelete, onSelect } = mount();
    const secondary = { pointerType: "touch", isPrimary: false };
    fireEvent.pointerDown(nodes[0], { ...point(0), ...secondary });
    fireEvent.pointerMove(nodes[0], { ...overTrash, ...secondary });
    fireEvent.pointerUp(nodes[0], { ...overTrash, ...secondary });
    expect(onDelete).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("cancels a stale drag on filtering and never arms deletion in a read-only view", () => {
    const { svg, nodes, point, update, onDelete, onDeleteMany, onSelect } = mount();
    fireEvent.pointerDown(nodes[0], point(0));
    fireEvent.pointerMove(nodes[0], overTrash);
    update({ filterText: "B.md" });
    fireEvent.pointerUp(svg, overTrash);
    expect(svg.querySelectorAll(".graph-node")).toHaveLength(1);
    update({ onDelete: undefined, onDeleteMany: undefined });
    expect(svg.parentElement!.querySelector(".graph-trash")).toBeNull();
    fireEvent.pointerDown(nodes[1], point(1));
    fireEvent.pointerMove(nodes[1], overTrash);
    fireEvent.pointerUp(nodes[1], overTrash);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onDeleteMany).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("does not upgrade a drag that began in a read-only graph into a deletion", () => {
    const { svg, nodes, point, update, onDelete } = mount({ onDelete: undefined });
    fireEvent.pointerDown(nodes[0], point(0));
    fireEvent.pointerMove(nodes[0], at(1420, 1110));
    update({ onDelete });
    const trash = svg.parentElement!.querySelector<HTMLButtonElement>(".graph-trash")!;
    trash.getBoundingClientRect = () => new DOMRect(1480, 1090, 40, 40);
    fireEvent.pointerUp(nodes[0], overTrash);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it.each(["pointercancel", "lostpointercapture", "blur"])("does not commit a drag interrupted by %s", (reason) => {
    const { nodes, point, onDelete, onSelect, onSelectionChange } = mount({ selectedPaths: ["B.md"] });
    fireEvent.pointerDown(nodes[0], point(0));
    fireEvent.pointerMove(nodes[0], overTrash);
    if (reason === "blur") fireEvent.blur(window);
    else fireEvent(nodes[0], new PointerEvent(reason, { ...overTrash, bubbles: true }));
    fireEvent.pointerUp(nodes[0], overTrash);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(nodes[0].classList.contains("dragging")).toBe(false);
  });

  it("accepts only the initiating pointer and only the grabbed file on drop", () => {
    const { nodes, point, onDelete, onDeleteMany, onSelect } = mount({ selectedPaths: ["A.md", "B.md"] });
    fireEvent.pointerDown(nodes[0], point(0));
    fireEvent.pointerMove(nodes[0], overTrash);
    fireEvent.pointerUp(nodes[1], { ...overTrash, pointerId: 9 });
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.pointerUp(nodes[0], overTrash);
    expect(onDelete.mock.calls).toEqual([["A.md"]]);
    expect(onDeleteMany).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("cannot request deletion of hidden, stale, unresolved or duplicate paths", () => {
    const mixed = { ...graph, nodes: graph.nodes.map((node) => ({ ...node, resolved: node.id !== "C.md" })) };
    const { trash, update, onDeleteMany: remove } = mount({
      graph: mixed, selectedPaths: ["A.md", "B.md", "B.md", "C.md", "gone.md"]
    });
    fireEvent.click(trash);
    expect(remove.mock.calls).toEqual([[["A.md", "B.md"]]]);
    update({ filterText: "B.md" });
    fireEvent.click(trash);
    expect(remove.mock.calls[1]).toEqual([["B.md"]]);
    update({ filterText: "nothing" });
    fireEvent.click(trash);
    expect(remove).toHaveBeenCalledTimes(2);
  });
});

describe("file graph screen coordinates", () => {
  it("notifies the current viewport owner even when the listener changes during smooth zoom", () => {
    const { svg, frame, update, onViewportChange } = mount();
    fireEvent.wheel(svg, { ...at(640, 510), deltaY: -120 });
    frame(2);
    onViewportChange.mockClear();
    const current = vi.fn();
    update({ onViewportChange: current });
    frame(5);
    expect(current).toHaveBeenCalled();
    expect(onViewportChange).not.toHaveBeenCalled();
  });

  it("keeps both cursor anchors when two opposite wheel events arrive in one frame", () => {
    const { svg, frame, update, onViewportChange } = mount();
    const zoomIn = { ...at(640, 510), deltaY: -120 };
    const zoomOut = { ...at(1040, 710), deltaY: 120 };
    fireEvent.wheel(svg, zoomIn);
    frame(60);
    fireEvent.wheel(svg, zoomOut);
    frame(60);
    const separate = onViewportChange.mock.lastCall![0];
    expect(separate.x).toBeGreaterThan(0);
    update({ viewport: { x: 0, y: 0, scale: 1 } });
    onViewportChange.mockClear();
    fireEvent.wheel(svg, zoomIn);
    fireEvent.wheel(svg, zoomOut);
    frame(60);
    expect(onViewportChange.mock.lastCall![0]).toEqual(separate);
  });

  it("anchors each wheel zoom at the cursor and ignores wheels during a box gesture", () => {
    const viewport = { x: -32, y: 17, scale: 0.75 };
    const { svg, frame, onViewportChange } = mount({ viewport });
    const wheel = { ...at(640, 510), deltaY: -120 };
    fireEvent.wheel(svg, wheel);
    frame(60);
    const camera = onViewportChange.mock.lastCall![0];
    expect(camera.scale).toBeGreaterThan(viewport.scale);
    expect((300 - camera.x) / camera.scale).toBeCloseTo((300 - viewport.x) / viewport.scale);
    expect((200 - camera.y) / camera.scale).toBeCloseTo((200 - viewport.y) / viewport.scale);
    onViewportChange.mockClear();
    fireEvent.pointerDown(svg, { ...at(100, 180), ctrlKey: true });
    fireEvent.wheel(svg, wheel);
    frame(5);
    expect(onViewportChange).not.toHaveBeenCalled();
  });

  it("treats a two pixel movement as a click even at minimum zoom", () => {
    const { nodes, point, onSelect } = mount({ viewport: { x: 30, y: 40, scale: 0.08 } });
    const a = point(0);
    fireEvent.pointerDown(nodes[0], a);
    fireEvent.pointerMove(nodes[0], at(a.clientX + 2, a.clientY));
    fireEvent.pointerUp(nodes[0], at(a.clientX + 2, a.clientY));
    expect(onSelect.mock.calls).toEqual([["A.md"]]);
    expect(point(0)).toEqual(a);
  });

  it("preserves the grab offset and applies the exact screen displacement at high zoom", () => {
    const { nodes, point, onSelect } = mount({ viewport: { x: -1000, y: -400, scale: 3.5 } });
    const a = point(0);
    fireEvent.pointerDown(nodes[0], at(a.clientX + 8, a.clientY));
    fireEvent.pointerMove(nodes[0], at(a.clientX + 16, a.clientY));
    fireEvent.pointerUp(nodes[0], at(a.clientX + 18, a.clientY));
    expect(onSelect).not.toHaveBeenCalled();
    expect(point(0).clientX).toBeCloseTo(a.clientX + 10);
  });

  it("pans by the final viewBox delta without clearing selection or consuming a pending wheel", () => {
    const viewport = { x: 20, y: 40, scale: 0.25 };
    const { svg, frame, onSelectionChange, onViewportChange } = mount({ viewport, selectedPaths: ["A.md"] });
    fireEvent.wheel(svg, { ...at(600, 500), deltaY: -120 });
    fireEvent.pointerDown(svg, at(400, 260));
    fireEvent.pointerMove(svg, at(404, 260));
    fireEvent.pointerUp(svg, at(410, 254));
    frame();
    frame();
    expect(onViewportChange).toHaveBeenLastCalledWith({ x: 25, y: 37, scale: 0.25 });
    expect(onSelectionChange).not.toHaveBeenCalled();
  });
});

describe("file graph layout work", () => {
  it("does not rescan every input node per id when synchronizing the visible graph", () => {
    let reads = 0;
    const nodes = Array.from({ length: 160 }, (_, index) => ({
      ...graph.nodes[0],
      get id() {
        reads++;
        return `synthetic-${index}.md`;
      }
    }));
    mount({ graph: { ...graph, nodes }, showLabels: false });
    expect(reads).toBeLessThan(20 * nodes.length);
  });

  it("stops redrawing a settled layout, but wakes after moving a node", () => {
    const { svg, nodes, point, frame } = mount({ graph: { ...graph, nodes: [graph.nodes[0]] } });
    frame(600);
    const tick = svg.parentElement!.dataset.tick;
    frame(30);
    expect(svg.parentElement!.dataset.tick).toBe(tick);
    const a = point(0);
    fireEvent.pointerDown(nodes[0], a);
    fireEvent.pointerMove(nodes[0], at(a.clientX + 100, a.clientY));
    fireEvent.pointerUp(nodes[0], at(a.clientX + 100, a.clientY));
    const dropped = point(0);
    frame(5);
    expect(point(0)).not.toEqual(dropped);
  });
});
