// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LanguageProvider } from "./localization";
import {
  KnowledgeCanvas,
  createEmptyCanvasDocument,
  normalizeCanvasDocument,
  readStoredCanvas,
  type KnowledgeCanvasDocument
} from "./KnowledgeCanvas";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderCanvas(initial: KnowledgeCanvasDocument = createEmptyCanvasDocument("Research"), locale: "zh-CN" | "en" = "zh-CN") {
  let latest = initial;
  function Harness() {
    const [document, setDocument] = useState(initial);
    return (
      <LanguageProvider initialLocale={locale}>
        <KnowledgeCanvas
          document={document}
          notes={[{ path: "Research/Claim.md", title: "Claim", content: "# Claim\n\nEvidence.", tags: ["evidence"] }]}
          onChange={(next) => {
            latest = next;
            setDocument(next);
          }}
          onOpenNote={() => undefined}
          saveState="saved"
        />
      </LanguageProvider>
    );
  }

  render(<Harness />);
  return () => latest;
}

describe("knowledge canvas document", () => {
  it("does not turn a damaged or unsupported canvas into a writable blank", () => {
    const saved = createEmptyCanvasDocument();
    expect(readStoredCanvas(saved)).toEqual(saved);
    for (const value of [
      {}, { ...saved, version: 2 }, { ...saved, cards: [null] },
      { ...saved, cards: [{ id: "a", type: "future" }] },
      { ...saved, cards: [{ id: "a", type: "text" }, { id: "a", type: "text" }] },
      { ...saved, connections: [{ id: "link", sourceId: "a", targetId: "b" }] }
    ]) expect(() => readStoredCanvas(value)).toThrow("画布");
  });

  it("starts blank instead of injecting example cards", () => {
    const document = createEmptyCanvasDocument("Research");

    expect(document.name).toBe("Research");
    expect(document.cards).toEqual([]);
    expect(document.connections).toEqual([]);
    expect(document.groups).toEqual([]);
  });

  it("normalizes persisted cards and drops connections to missing cards", () => {
    const document = normalizeCanvasDocument({
      version: 1,
      id: "canvas-1",
      name: "Research",
      createdAt: "2026-07-23T00:00:00.000Z",
      updatedAt: "2026-07-23T00:00:00.000Z",
      viewport: { x: 12, y: 24, scale: 99 },
      cards: [
        { id: "a", type: "text", x: 0, y: 0, width: 80, height: 70, title: "Question", text: "Why?" },
        {
          id: "b",
          type: "table",
          x: 320,
          y: 0,
          width: 380,
          height: 250,
          title: "Evidence",
          table: { columns: ["Source", "Finding"], rows: [["Paper", "Result"]] }
        }
      ],
      connections: [
        { id: "valid", sourceId: "a", targetId: "b", relationship: "supports", label: "supports" },
        { id: "missing", sourceId: "a", targetId: "c", relationship: "relates", label: "related" }
      ],
      groups: [
        { id: "group", x: -40, y: -50, width: 800, height: 400, title: "Claim", cardIds: ["a", "b", "c"] }
      ]
    });

    expect(document.cards).toHaveLength(2);
    expect(document.cards[0]?.width).toBeGreaterThanOrEqual(180);
    expect(document.connections.map((connection) => connection.id)).toEqual(["valid"]);
    expect(document.groups[0]?.cardIds).toEqual(["a", "b"]);
    expect(document.viewport.scale).toBe(2.4);
  });

  it("creates text, table, and real note cards from the toolbar", () => {
    renderCanvas();
    fireEvent.click(screen.getByTitle("添加文本卡片"));
    fireEvent.click(screen.getByTitle("添加表格卡片"));
    fireEvent.click(screen.getByTitle("添加知识库笔记"));
    fireEvent.click(screen.getByText("Claim"));

    expect(screen.getAllByRole("article")).toHaveLength(3);
    expect(screen.getByPlaceholderText("写下观点、问题或结论…")).not.toBeNull();
    expect(screen.getByText("Research/Claim.md")).not.toBeNull();
    expect(screen.getByRole("table")).not.toBeNull();
  });
});

describe("canvas editing and history", () => {
  it("leaves undo in the active editor to the browser instead of removing its card", () => {
    const current = renderCanvas();
    fireEvent.click(screen.getByTitle("添加文本卡片"));
    const editor = screen.getByRole("textbox", { name: "" });
    fireEvent.focus(editor);
    fireEvent.change(editor, { target: { value: "Draft" } });

    expect(fireEvent.keyDown(editor, { key: "z", ctrlKey: true })).toBe(true);
    expect(current().cards[0]?.text).toBe("Draft");
    fireEvent.blur(editor);
    fireEvent.click(screen.getByTitle("撤销"));
    expect(current().cards[0]?.text).toBe("");
    fireEvent.click(screen.getByTitle("重做"));
    expect(current().cards[0]?.text).toBe("Draft");
  });

  it("records one step per edited field even within one clock tick and invalidates redo immediately", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const current = renderCanvas(normalizeCanvasDocument({
      cards: [{ id: "t", type: "table", table: { columns: ["Header"], rows: [["Cell"]] } }]
    }));
    const [header, cell] = within(screen.getByRole("table")).getAllByRole("textbox");
    const undo = screen.getByTitle<HTMLButtonElement>("撤销");
    const redo = screen.getByTitle<HTMLButtonElement>("重做");
    fireEvent.focus(header);
    fireEvent.change(header, { target: { value: "H" } });
    fireEvent.change(header, { target: { value: "Heading" } });
    expect(undo.disabled).toBe(false);
    fireEvent.blur(header);
    fireEvent.focus(cell);
    fireEvent.change(cell, { target: { value: "Edited" } });
    fireEvent.blur(cell);
    fireEvent.click(undo);
    expect(current().cards[0]?.table).toEqual({ columns: ["Heading"], rows: [["Cell"]] });
    fireEvent.click(undo);
    expect(current().cards[0]?.table?.columns).toEqual(["Header"]);
    fireEvent.click(redo);
    fireEvent.focus(cell);
    fireEvent.change(cell, { target: { value: "Replacement" } });
    expect(redo.disabled).toBe(true);
  });

  it("keeps cells beyond a short header when editing the same row", () => {
    const current = renderCanvas(normalizeCanvasDocument({
      cards: [{ id: "t", type: "table", table: { columns: ["A"], rows: [["first", "keep"]] } }]
    }));
    fireEvent.change(screen.getByDisplayValue("first"), { target: { value: "changed" } });
    expect(current().cards[0]?.table?.rows).toEqual([["changed", "keep"]]);
    expect(screen.getByDisplayValue("keep")).toBeTruthy();
  });

  it("does not handle external shortcuts, note search undo or composition keys", () => {
    const current = renderCanvas();
    fireEvent.click(screen.getByTitle("添加文本卡片"));
    const external = render(<button type="button">Outside</button>).getByText("Outside");
    expect(fireEvent.keyDown(external, { key: "Delete" })).toBe(true);
    expect(fireEvent.keyDown(external, { key: "z", metaKey: true })).toBe(true);
    const toolbar = screen.getByTitle("添加知识库笔记");
    expect(fireEvent.keyDown(toolbar, { key: "Backspace", isComposing: true })).toBe(true);
    fireEvent.click(toolbar);
    expect(fireEvent.keyDown(screen.getByPlaceholderText("搜索笔记"), { key: "z", ctrlKey: true })).toBe(true);
    expect(current().cards).toHaveLength(1);
  });
});

describe("canvas selection and connections", () => {
  function linkedCanvas() {
    return renderCanvas(normalizeCanvasDocument({
      cards: [
        { id: "a", type: "text", text: "Draft" },
        { id: "b", type: "table", table: { columns: ["Source"], rows: [["Evidence"]] } }
      ],
      connections: [{ id: "edge", sourceId: "a", targetId: "b", label: "Custom reason", relationship: "relates" }]
    }));
  }

  it("does not write a dangling connection after its source is deleted", () => {
    const current = linkedCanvas();
    const [source, target] = screen.getAllByRole("article");
    fireEvent.pointerDown(source);
    fireEvent.click(within(source).getByTitle("从此卡片建立连线"));
    fireEvent.click(screen.getByTitle("删除所选内容"));
    fireEvent.pointerDown(target);
    expect(current().cards.map((card) => card.id)).toEqual(["b"]);
    expect(current().connections).toEqual([]);
    expect(() => readStoredCanvas(current())).not.toThrow();
  });

  it("clears the absent selection after undo so Delete cannot destroy redo", () => {
    const current = renderCanvas();
    const add = screen.getByTitle("添加文本卡片");
    fireEvent.click(add);
    fireEvent.keyDown(add, { key: "z", ctrlKey: true });
    expect(current().cards).toHaveLength(0);
    fireEvent.keyDown(add, { key: "Delete" });
    fireEvent.keyDown(add, { key: "z", ctrlKey: true, shiftKey: true });
    expect(current().cards).toHaveLength(1);
  });

  it("deletes the new card instead of a previously selected connection", () => {
    const current = linkedCanvas();
    fireEvent.pointerDown(screen.getByText("Custom reason"));
    fireEvent.click(screen.getByTitle("添加文本卡片"));
    fireEvent.click(screen.getByTitle("删除所选内容"));
    expect(current().cards.map((card) => card.id)).toEqual(["a", "b"]);
    expect(current().connections).toHaveLength(1);
  });

  it("inserts adjacent cards without covering any existing card or hiding the new one", () => {
    const current = renderCanvas();
    const stage = document.querySelector(".canvas-stage")!;
    vi.spyOn(stage, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 660, 480));
    for (let i = 0; i < 10; i++) {
      fireEvent.click(screen.getByTitle(i % 2 ? "添加表格卡片" : "添加文本卡片"));
      const { cards, viewport } = current();
      const last = cards.at(-1)!;
      for (const card of cards.slice(0, -1)) {
        expect(last.x >= card.x + card.width || last.x + last.width <= card.x ||
          last.y >= card.y + card.height || last.y + last.height <= card.y).toBe(true);
      }
      expect(last.x * viewport.scale + viewport.x).toBeGreaterThanOrEqual(0);
      expect(last.y * viewport.scale + viewport.y).toBeGreaterThanOrEqual(0);
      expect((last.x + last.width) * viewport.scale + viewport.x).toBeLessThanOrEqual(660);
      expect((last.y + last.height) * viewport.scale + viewport.y).toBeLessThanOrEqual(480);
    }
  });

  it("opens the relationship inspector when a table cell is the target and reuses an existing link", () => {
    const current = renderCanvas();
    fireEvent.click(screen.getByTitle("添加文本卡片"));
    fireEvent.click(screen.getByTitle("添加表格卡片"));
    const source = screen.getAllByTitle("从此卡片建立连线")[0];
    const cell = document.querySelector("td input")!;
    for (let step = 0; step < 2; step++) {
      fireEvent.click(source);
      expect(fireEvent.pointerDown(cell, { button: 0 })).toBe(false);
      expect(current().connections).toHaveLength(1);
      expect(screen.getByRole("combobox")).toBeTruthy();
      fireEvent.click(screen.getByTitle("关闭"));
    }
  });

  it("targets card bodies when connecting and selects the card being edited", () => {
    const current = linkedCanvas();
    const [text, table] = screen.getAllByRole("article");
    fireEvent.click(within(table).getByTitle("从此卡片建立连线"));
    fireEvent.pointerDown(screen.getByDisplayValue("Draft"));
    expect(current().connections[1]).toMatchObject({ sourceId: "b", targetId: "a" });
    fireEvent.pointerDown(text);
    fireEvent.pointerDown(screen.getByDisplayValue("Evidence"));
    fireEvent.click(screen.getByTitle("删除所选内容"));
    expect(current().cards.map((card) => card.id)).toEqual(["a"]);
    fireEvent.click(screen.getByTitle("撤销"));
    expect(current().connections).toHaveLength(2);
    expect(current().cards[1]?.table?.rows).toEqual([["Evidence"]]);
  });

  it("preserves the custom explanation when changing a connection's relationship", () => {
    const current = linkedCanvas();
    fireEvent.pointerDown(screen.getByText("Custom reason"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "supports" } });
    expect(current().connections[0]).toMatchObject({ relationship: "supports", label: "Custom reason" });
  });
});

describe("canvas multi-card layout", () => {
  function layoutDocument() {
    return normalizeCanvasDocument({
      viewport: { x: 120, y: -50, scale: 2 },
      cards: [
        { id: "table", type: "table", x: 300, y: 180, width: 300, height: 250,
          table: { columns: ["Source"], rows: [["Evidence"]] } },
        { id: "first", type: "text", x: -40, y: -20, width: 200, height: 140, text: "Draft" },
        { id: "last", type: "text", x: 800, y: 640, width: 240, height: 160 },
        { id: "other", type: "text", x: -900, y: 1000 }
      ],
      connections: [{ id: "edge", sourceId: "first", targetId: "table", label: "Reason" }]
    });
  }

  function selectThree() {
    const [table, first, last] = screen.getAllByRole("article");
    fireEvent.pointerDown(last);
    fireEvent.pointerDown(table, { shiftKey: true });
    fireEvent.pointerDown(first, { metaKey: true });
  }

  it.each([
    ["左对齐", "x", [-40, -40, -40]],
    ["水平居中", "x", [350, 400, 380]],
    ["右对齐", "x", [740, 840, 800]],
    ["顶端对齐", "y", [-20, -20, -20]],
    ["垂直居中", "y", [265, 320, 310]],
    ["底端对齐", "y", [550, 660, 640]],
    ["水平等间距分布", "x", [330, -40, 800]],
    ["垂直等间距分布", "y", [255, -20, 640]]
  ] as const)("applies %s in canvas coordinates without changing other data or card order", (label, axis, positions) => {
    const initial = layoutDocument();
    const current = renderCanvas(initial);
    selectThree();
    fireEvent.click(screen.getByTitle(label));
    expect(current()).toEqual({
      ...initial,
      updatedAt: expect.any(String),
      cards: initial.cards.map((card, i) => ({ ...card, [axis]: positions[i] ?? card[axis] }))
    });
  });

  it("keeps alignment, spacing and a zoomed multi-card drag as three separate undo/redo steps", () => {
    const initial = layoutDocument();
    const current = renderCanvas(initial);
    selectThree();
    fireEvent.click(screen.getByTitle("顶端对齐"));
    const aligned = current();
    fireEvent.click(screen.getByTitle("水平等间距分布"));
    const spaced = current();
    const header = screen.getAllByLabelText("卡片标题")[0].parentElement!;
    header.setPointerCapture = vi.fn();
    fireEvent.pointerDown(header, { pointerId: 1, clientX: 20, clientY: 50 });
    fireEvent.pointerMove(header, { pointerId: 1, clientX: 40, clientY: 40 });
    fireEvent.pointerMove(header, { pointerId: 1, clientX: 80, clientY: 10 });
    fireEvent.pointerUp(header, { pointerId: 1 });
    const moved = current();
    expect(moved.cards.map(({ x, y }) => [x, y])).toEqual([[360, -40], [-10, -40], [830, -40], [-900, 1000]]);
    for (const snapshot of [spaced, aligned, initial]) {
      fireEvent.click(screen.getByTitle("撤销"));
      expect(current()).toEqual(snapshot);
    }
    expect(screen.getByTitle<HTMLButtonElement>("撤销").disabled).toBe(true);
    for (const snapshot of [aligned, spaced, moved]) {
      fireEvent.click(screen.getByTitle("重做"));
      expect(current()).toEqual(snapshot);
    }
  });

  it("spreads overlapping cards in stable order and leaves redo intact on a no-op", () => {
    const initial = layoutDocument();
    initial.cards.forEach((card) => { card.x = 0; });
    const current = renderCanvas(initial);
    selectThree();
    fireEvent.click(screen.getByTitle("水平等间距分布"));
    const spaced = current();
    const [a, b, c] = spaced.cards;
    expect(a.x).toBe(0);
    expect(b.x - a.width).toBeGreaterThan(0);
    expect(c.x - b.x - b.width).toBe(b.x - a.width);
    fireEvent.click(screen.getByTitle("顶端对齐"));
    const aligned = current();
    fireEvent.click(screen.getByTitle("撤销"));
    selectThree();
    fireEvent.click(screen.getByTitle("水平等间距分布"));
    expect(current()).toBe(spaced);
    fireEvent.click(screen.getByTitle("重做"));
    expect(current()).toBe(aligned);
  });

  it("keeps native selection in the active editor and toggles other cards through their fields", () => {
    const current = renderCanvas(layoutDocument(), "en");
    const draft = screen.getByDisplayValue("Draft");
    const cell = screen.getByDisplayValue("Evidence");
    act(() => draft.focus());
    expect(fireEvent.pointerDown(draft, { shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(draft);
    expect(screen.queryByTitle("Align left")).toBeNull();
    expect(fireEvent.pointerDown(cell, { ctrlKey: true })).toBe(false);
    expect(document.activeElement).toBe(draft.closest(".knowledge-canvas"));
    expect(screen.getByTitle<HTMLButtonElement>("Distribute horizontally").disabled).toBe(true);
    fireEvent.click(screen.getByTitle("Align left"));
    expect(current().cards[0].x).toBe(-40);
    expect(fireEvent.pointerDown(draft, { shiftKey: true })).toBe(false);
    expect(screen.queryByTitle("Align left")).toBeNull();
    expect(fireEvent.pointerDown(cell)).toBe(true);
    act(() => cell.focus());
    fireEvent.change(cell, { target: { value: "Edited" } });
    expect(current().cards[0].table?.rows).toEqual([["Edited"]]);
  });

  it("does not offer layout changes on a read-only canvas", () => {
    const onChange = vi.fn();
    render(<LanguageProvider initialLocale="zh-CN">
      <KnowledgeCanvas document={layoutDocument()} notes={[]} readOnly onChange={onChange} onOpenNote={vi.fn()} />
    </LanguageProvider>);
    selectThree();
    expect(screen.queryByTitle("左对齐")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("canvas pointer history", () => {
  const down = { button: 0, pointerId: 7, clientX: 40, clientY: 20 };
  const move = { ...down, clientX: 80, clientY: 60 };

  it("does not lose redo to a resize click, and records a real resize as one step", () => {
    const current = renderCanvas();
    fireEvent.click(screen.getByTitle("添加文本卡片"));
    fireEvent.click(screen.getByTitle("添加表格卡片"));
    fireEvent.click(screen.getByTitle("撤销"));
    const grip = screen.getByLabelText("调整卡片大小");
    grip.setPointerCapture = vi.fn();
    fireEvent.pointerDown(grip, down);
    fireEvent.pointerUp(grip, down);
    fireEvent.click(screen.getByTitle("重做"));
    expect(current().cards).toHaveLength(2);

    const initial = current().cards[0];
    fireEvent.pointerDown(grip, down);
    fireEvent.pointerMove(grip, move);
    fireEvent.pointerMove(grip, { ...move, clientX: 90 });
    fireEvent.pointerUp(grip, move);
    expect(current().cards[0]?.width).toBe(initial.width + 50);
    fireEvent.click(screen.getByTitle("撤销"));
    expect(current().cards[0]).toEqual(initial);
  });

  it("ignores jitter, other pointers and moves after capture loss, then undoes the drag once", () => {
    const current = renderCanvas(normalizeCanvasDocument({
      viewport: { x: 0, y: 0, scale: 2 },
      cards: [{ id: "a", type: "text", x: 10, y: 20 }]
    }));
    const header = screen.getByLabelText("卡片标题").parentElement!;
    header.setPointerCapture = vi.fn();
    const initial = current();
    fireEvent.pointerDown(header, down);
    fireEvent.pointerMove(header, { ...down, clientX: 41 });
    fireEvent.pointerMove(header, { ...move, pointerId: 8 });
    expect(current()).toBe(initial);
    fireEvent.pointerMove(header, move);
    fireEvent.pointerMove(header, { ...move, clientX: 100 });
    fireEvent.lostPointerCapture(header, move);
    fireEvent.pointerMove(header, down);
    expect(current().cards[0]).toMatchObject({ x: 40, y: 40 });
    fireEvent.click(screen.getByTitle("撤销"));
    expect(current()).toEqual(initial);
  });

  it("does not drag a whole group when selecting its title text", () => {
    const current = renderCanvas(normalizeCanvasDocument({
      cards: [{ id: "a", type: "text" }],
      groups: [{ id: "g", cardIds: ["a"], title: "Group" }]
    }));
    const title = screen.getByLabelText("分组名称");
    const header = title.parentElement!;
    header.setPointerCapture = vi.fn();
    const initial = current();
    fireEvent.pointerDown(title, down);
    fireEvent.pointerMove(title, move);
    fireEvent.pointerUp(title, move);
    expect(current()).toBe(initial);
    fireEvent.pointerDown(header, down);
    fireEvent.pointerMove(header, move);
    fireEvent.pointerUp(header, move);
    expect(current().groups[0]?.x).toBe(40);
    expect(current().cards[0]?.x).toBe(40);
    fireEvent.click(screen.getByTitle("撤销"));
    expect(current()).toEqual(initial);
  });

  it("moves the updated multi-selection, never the cards just deselected", () => {
    const current = renderCanvas(normalizeCanvasDocument({
      cards: [{ id: "a", type: "text", x: 0 }, { id: "b", type: "text", x: 100 }]
    }));
    const [first, second] = screen.getAllByRole("article");
    const header = within(second).getByLabelText("卡片标题").parentElement!;
    header.setPointerCapture = vi.fn();
    fireEvent.pointerDown(first, down);
    fireEvent.pointerDown(header, { ...down, shiftKey: true });
    fireEvent.pointerMove(header, move);
    fireEvent.pointerUp(header, move);
    expect(current().cards.map((card) => card.x)).toEqual([40, 140]);
    const moved = current();
    fireEvent.pointerDown(header, { ...down, shiftKey: true });
    fireEvent.pointerMove(header, move);
    fireEvent.pointerUp(header, move);
    expect(current()).toBe(moved);
  });

  it("ends a drag when Delete removes the capture target so the next card can move", () => {
    const current = renderCanvas(normalizeCanvasDocument({
      cards: [{ id: "a", type: "text" }, { id: "b", type: "text" }]
    }));
    const [first, second] = screen.getAllByLabelText("卡片标题").map((input) => input.parentElement!);
    first.setPointerCapture = second.setPointerCapture = vi.fn();
    fireEvent.pointerDown(first, down);
    fireEvent.keyDown(document.activeElement!, { key: "Delete" });
    expect(current().cards.map((card) => card.id)).toEqual(["b"]);
    fireEvent.pointerDown(second, down);
    fireEvent.pointerMove(second, move);
    fireEvent.pointerUp(second, move);
    expect(current().cards[0]?.x).toBe(40);
  });
});
