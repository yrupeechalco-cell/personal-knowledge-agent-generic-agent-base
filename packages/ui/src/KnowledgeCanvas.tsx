import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceBetween,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceBetween,
  BoxSelect,
  FileText,
  Group,
  Link2,
  Maximize2,
  Plus,
  Redo2,
  Search,
  Table2,
  Trash2,
  Type,
  Undo2,
  X
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent
} from "react";
import { useLocalization } from "./localization";

export type CanvasCardType = "text" | "table" | "note";
export type CanvasRelationship = "relates" | "supports" | "contradicts" | "depends" | "references";

export interface CanvasTableData {
  columns: string[];
  rows: string[][];
}

export interface CanvasCard {
  id: string;
  type: CanvasCardType;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  text?: string;
  table?: CanvasTableData;
  notePath?: string;
}

export interface CanvasConnection {
  id: string;
  sourceId: string;
  targetId: string;
  label: string;
  relationship: CanvasRelationship;
}

export interface CanvasGroup {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  title: string;
  cardIds: string[];
}

export interface CanvasViewport {
  x: number;
  y: number;
  scale: number;
}

export interface KnowledgeCanvasDocument {
  version: 1;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  cards: CanvasCard[];
  connections: CanvasConnection[];
  groups: CanvasGroup[];
  viewport: CanvasViewport;
}

export interface CanvasNoteReference {
  path: string;
  title: string;
  content: string;
  tags?: string[];
}

export type CanvasSaveState = "idle" | "temporary" | "loading" | "load-error" | "saving" | "saved" | "error" | "read-only";

interface KnowledgeCanvasProps {
  document: KnowledgeCanvasDocument;
  notes: CanvasNoteReference[];
  readOnly?: boolean;
  saveState?: CanvasSaveState;
  onChange(document: KnowledgeCanvasDocument): void;
  onOpenNote(path: string): void;
}

interface DragState {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  scale: number;
  target: { cards: Map<string, CanvasCard>; group?: CanvasGroup } | { resize: CanvasCard };
  moved: boolean;
}

type HistoryMode = "commit" | "edit" | "skip";

const MIN_SCALE = 0.28;
const MAX_SCALE = 2.4;
const HISTORY_LIMIT = 80;
const CARD_MIN_WIDTH = 180;
const CARD_MIN_HEIGHT = 120;
const CARD_LAYOUTS = [
  { axis: "x", mode: "start", Icon: AlignStartVertical, "zh-CN": "左对齐", en: "Align left" },
  { axis: "x", mode: "center", Icon: AlignCenterVertical, "zh-CN": "水平居中", en: "Align horizontal centers" },
  { axis: "x", mode: "end", Icon: AlignEndVertical, "zh-CN": "右对齐", en: "Align right" },
  { axis: "y", mode: "start", Icon: AlignStartHorizontal, "zh-CN": "顶端对齐", en: "Align top" },
  { axis: "y", mode: "center", Icon: AlignCenterHorizontal, "zh-CN": "垂直居中", en: "Align vertical centers" },
  { axis: "y", mode: "end", Icon: AlignEndHorizontal, "zh-CN": "底端对齐", en: "Align bottom" },
  { axis: "x", mode: "space", Icon: AlignHorizontalSpaceBetween, "zh-CN": "水平等间距分布", en: "Distribute horizontally" },
  { axis: "y", mode: "space", Icon: AlignVerticalSpaceBetween, "zh-CN": "垂直等间距分布", en: "Distribute vertically" }
] as const;
const RELATIONSHIP_LABELS: Record<CanvasRelationship, string> = {
  relates: "相关",
  supports: "支持",
  contradicts: "冲突",
  depends: "依赖",
  references: "引用"
};

export function createEmptyCanvasDocument(name = "知识画布"): KnowledgeCanvasDocument {
  const now = new Date().toISOString();
  return {
    version: 1,
    id: createId("canvas"),
    name,
    createdAt: now,
    updatedAt: now,
    cards: [],
    connections: [],
    groups: [],
    viewport: { x: 0, y: 0, scale: 1 }
  };
}

export function normalizeCanvasDocument(value: unknown, fallbackName = "知识画布"): KnowledgeCanvasDocument {
  if (!isRecord(value)) return createEmptyCanvasDocument(fallbackName);
  const fallback = createEmptyCanvasDocument(fallbackName);
  const cards = Array.isArray(value.cards) ? value.cards.map(normalizeCard).filter(isCanvasCard) : [];
  const cardIds = new Set(cards.map((card) => card.id));
  const connections = Array.isArray(value.connections)
    ? value.connections.map(normalizeConnection).filter((connection): connection is CanvasConnection => (
      connection !== null
      && cardIds.has(connection.sourceId)
      && cardIds.has(connection.targetId)
      && connection.sourceId !== connection.targetId
    ))
    : [];
  const groups = Array.isArray(value.groups)
    ? value.groups.map((group) => normalizeGroup(group, cardIds)).filter((group): group is CanvasGroup => group !== null)
    : [];
  const viewport = isRecord(value.viewport)
    ? {
        x: finiteNumber(value.viewport.x, 0),
        y: finiteNumber(value.viewport.y, 0),
        scale: clamp(finiteNumber(value.viewport.scale, 1), MIN_SCALE, MAX_SCALE)
      }
    : fallback.viewport;
  return {
    version: 1,
    id: safeString(value.id, fallback.id),
    name: safeString(value.name, fallbackName),
    createdAt: safeString(value.createdAt, fallback.createdAt),
    updatedAt: safeString(value.updatedAt, fallback.updatedAt),
    cards,
    connections,
    groups,
    viewport
  };
}

// Normalization may drop unknown cards or dangling relationships. Never silently
// accept that as a writable replacement for an existing document.
export function readStoredCanvas(raw: unknown, fallbackName?: string): KnowledgeCanvasDocument {
  function invalid(): never {
    throw new Error("画布格式不兼容，已阻止写入。");
  }
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.cards)) return invalid();
  const document = normalizeCanvasDocument(raw, fallbackName);
  for (const field of ["cards", "connections", "groups"] as const) {
    const values = raw[field] ?? [];
    if (!Array.isArray(values) || values.length !== document[field].length) return invalid();
    const seen = new Set<string>();
    for (const value of values) {
      if (!isRecord(value) || typeof value.id !== "string" || !value.id.trim() || seen.has(value.id)) return invalid();
      seen.add(value.id);
    }
  }
  return document;
}

export function KnowledgeCanvas({
  document,
  notes,
  readOnly = false,
  saveState = "idle",
  onChange,
  onOpenNote
}: KnowledgeCanvasProps) {
  const { t, locale } = useLocalization();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const documentRef = useRef(document);
  const dragRef = useRef<DragState | null>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; viewport: CanvasViewport } | null>(null);
  const editingRef = useRef(false);
  const undoStackRef = useRef<KnowledgeCanvasDocument[]>([]);
  const redoStackRef = useRef<KnowledgeCanvasDocument[]>([]);
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [notePickerOpen, setNotePickerOpen] = useState(false);
  const [noteQuery, setNoteQuery] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const status = t({
    idle: "画布", temporary: "临时画布", loading: "正在载入画布", "load-error": "载入失败 · 只读",
    saving: "正在保存", error: "保存失败", "read-only": "只读画布", saved: "已保存"
  }[saveState]);

  useEffect(() => {
    documentRef.current = document;
  }, [document]);

  useEffect(() => {
    editingRef.current = false;
    dragRef.current = null;
    panRef.current = null;
    undoStackRef.current = [];
    redoStackRef.current = [];
    resetSelection();
    setHistoryRevision((value) => value + 1);
  }, [document.id]);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey) return;
    if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      deleteSelection();
    }
    if (event.key === "Escape") resetSelection();
  }

  const notesByPath = useMemo(() => new Map(notes.map((note) => [note.path, note])), [notes]);
  const filteredNotes = useMemo(() => {
    const query = noteQuery.trim().toLocaleLowerCase();
    if (!query) return notes.slice(0, 80);
    return notes
      .filter((note) => `${note.title} ${note.path}`.toLocaleLowerCase().includes(query))
      .slice(0, 80);
  }, [noteQuery, notes]);
  const cardsById = useMemo(() => new Map(document.cards.map((card) => [card.id, card])), [document.cards]);
  const selectedConnection = document.connections.find((connection) => connection.id === selectedConnectionId) ?? null;
  const selectedCards = document.cards.filter((card) => selectedCardIds.includes(card.id));

  function resetSelection(cardIds: string[] = []) {
    setSelectedCardIds(cardIds);
    setSelectedConnectionId(null);
    setSelectedGroupId(null);
    setConnectSourceId(null);
  }

  function publish(nextDocument: KnowledgeCanvasDocument, history: HistoryMode = "skip") {
    const next = {
      ...nextDocument,
      updatedAt: new Date().toISOString()
    };
    // The first change owns the undo step, even if the field unmounts before blur.
    if (history === "commit" || (history === "edit" && !editingRef.current)) {
      pushUndo(documentRef.current);
      redoStackRef.current = [];
      setHistoryRevision((value) => value + 1);
    }
    if (history !== "skip") editingRef.current = history === "edit";
    documentRef.current = next;
    onChange(next);
  }

  function pushUndo(snapshot: KnowledgeCanvasDocument) {
    undoStackRef.current = [...undoStackRef.current.slice(-(HISTORY_LIMIT - 1)), snapshot];
  }

  function restoreHistory(snapshot: KnowledgeCanvasDocument) {
    editingRef.current = false;
    dragRef.current = null;
    panRef.current = null;
    resetSelection();
    documentRef.current = snapshot;
    onChange(snapshot);
    setHistoryRevision((value) => value + 1);
  }

  function undo() {
    const previous = undoStackRef.current.at(-1);
    if (!previous || readOnly) return;
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current.slice(-(HISTORY_LIMIT - 1)), documentRef.current];
    restoreHistory(previous);
  }

  function redo() {
    const next = redoStackRef.current.at(-1);
    if (!next || readOnly) return;
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    pushUndo(documentRef.current);
    restoreHistory(next);
  }

  function insertCard(card: Omit<CanvasCard, "x" | "y">) {
    if (readOnly) return;
    const current = documentRef.current;
    const anchor = current.cards.find((item) => item.id === selectedCardIds.at(-1));
    const bounds = stageRef.current?.getBoundingClientRect();
    const placement = placeCard(current, card, anchor, bounds);
    publish({
      ...current,
      cards: [...current.cards, { ...card, x: placement.x, y: placement.y }],
      viewport: placement.viewport
    }, "commit");
    resetSelection([card.id]);
  }

  function addTextCard() {
    insertCard({ id: createId("text"), type: "text", width: 260, height: 170, title: t("新文本"), text: "" });
  }

  function addTableCard() {
    insertCard({
      id: createId("table"), type: "table", width: 380, height: 250, title: t("新表格"),
      table: { columns: [t("列 1"), t("列 2"), t("列 3")], rows: [["", "", ""], ["", "", ""]] }
    });
  }

  function addNoteCard(note: CanvasNoteReference) {
    insertCard({ id: createId("note"), type: "note", width: 300, height: 200, title: note.title, notePath: note.path });
    setNotePickerOpen(false);
    setNoteQuery("");
  }

  function updateCard(cardId: string, updater: (card: CanvasCard) => CanvasCard, history: HistoryMode = "edit") {
    const current = documentRef.current;
    publish({
      ...current,
      cards: current.cards.map((card) => (card.id === cardId ? updater(card) : card))
    }, history);
  }

  function selectCard(event: ReactPointerEvent, cardId: string) {
    if (event.button !== 0 || dragRef.current || panRef.current) return;
    if (connectSourceId) {
      // The click completes a link, not a cell edit. Focusing the cell would clear the inspector.
      event.preventDefault();
      if (connectSourceId !== cardId) createConnection(connectSourceId, cardId);
      return;
    }
    const selected = selectedCardIds.includes(cardId);
    let ids = selected ? selectedCardIds : [cardId];
    if (event.shiftKey || event.ctrlKey || event.metaKey) {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        // Keep native text selection inside the active field, but don't let a new field collapse a multi-selection.
        if (event.target === event.target.ownerDocument.activeElement) return;
        event.preventDefault();
        event.currentTarget.closest<HTMLElement>(".knowledge-canvas")?.focus({ preventScroll: true });
      }
      ids = selected ? selectedCardIds.filter((id) => id !== cardId) : [...selectedCardIds, cardId];
    }
    resetSelection(ids);
    return ids;
  }

  function cardPositions(ids: string[]) {
    return new Map(documentRef.current.cards.filter((card) => ids.includes(card.id)).map((card) => [card.id, card]));
  }

  function beginDrag(event: ReactPointerEvent<HTMLElement>, target: DragState["target"]) {
    if (readOnly || event.button !== 0 || dragRef.current || panRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      scale: documentRef.current.viewport.scale,
      target,
      moved: false
    };
  }

  function moveDrag(event: ReactPointerEvent<HTMLDivElement>, drag: DragState) {
    if (readOnly || event.pointerId !== drag.pointerId) return;
    const dx = (event.clientX - drag.startClientX) / drag.scale;
    const dy = (event.clientY - drag.startClientY) / drag.scale;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) <= 1) return;
    const history = drag.moved ? "skip" : "commit";
    const current = documentRef.current;
    if ("resize" in drag.target) {
      const { resize } = drag.target;
      const width = Math.max(CARD_MIN_WIDTH, resize.width + dx);
      const height = Math.max(CARD_MIN_HEIGHT, resize.height + dy);
      const card = current.cards.find((item) => item.id === resize.id);
      if (!card || (width === card.width && height === card.height)) return;
      updateCard(resize.id, (item) => ({ ...item, width, height }), history);
      drag.moved = true;
      return;
    }
    const { cards, group } = drag.target;
    publish({
      ...current,
      groups: group ? current.groups.map((item) => (
        item.id === group.id ? { ...item, x: group.x + dx, y: group.y + dy } : item
      )) : current.groups,
      cards: current.cards.map((card) => {
        const start = cards.get(card.id);
        return start ? { ...card, x: start.x + dx, y: start.y + dy } : card;
      })
    }, history);
    drag.moved = true;
  }

  function createConnection(sourceId: string, targetId: string) {
    resetSelection();
    if (readOnly || sourceId === targetId) return;
    const current = documentRef.current;
    if (!current.cards.some((card) => card.id === sourceId) || !current.cards.some((card) => card.id === targetId)) return;
    const existing = current.connections.find((edge) => edge.sourceId === sourceId && edge.targetId === targetId);
    const id = existing?.id ?? createId("edge");
    if (!existing) {
      const edge: CanvasConnection = { id, sourceId, targetId, label: RELATIONSHIP_LABELS.relates, relationship: "relates" };
      publish({ ...current, connections: [...current.connections, edge] }, "commit");
    }
    setSelectedConnectionId(id);
  }

  function arrangeSelection({ axis, mode }: typeof CARD_LAYOUTS[number]) {
    if (readOnly || dragRef.current || panRef.current || selectedCards.length < (mode === "space" ? 3 : 2)) return;
    const size = axis === "x" ? "width" : "height";
    const start = Math.min(...selectedCards.map((card) => card[axis]));
    const end = Math.max(...selectedCards.map((card) => card[axis] + card[size]));
    const positions = new Map<string, number>();
    if (mode === "space") {
      const ordered = [...selectedCards].sort((a, b) => a[axis] - b[axis]);
      const room = end - start - ordered.reduce((sum, card) => sum + card[size], 0);
      // Keep the outer edges fixed unless doing so would force overlaps.
      const gap = room < 0 ? 16 : room / (ordered.length - 1);
      let cursor = start;
      for (const card of ordered) {
        positions.set(card.id, cursor);
        cursor += card[size] + gap;
      }
    } else {
      const anchor = { start: 0, center: 0.5, end: 1 }[mode];
      for (const card of selectedCards) {
        positions.set(card.id, start + (end - start - card[size]) * anchor);
      }
    }
    const current = documentRef.current;
    const cards = current.cards.map((card) => {
      const value = positions.get(card.id);
      return value === undefined || Math.abs(value - card[axis]) < 1e-7 ? card : { ...card, [axis]: value };
    });
    if (cards.some((card, i) => card !== current.cards[i])) publish({ ...current, cards }, "commit");
  }

  function groupSelection() {
    if (readOnly || selectedCards.length < 2) return;
    const padding = 42;
    const left = Math.min(...selectedCards.map((card) => card.x)) - padding;
    const top = Math.min(...selectedCards.map((card) => card.y)) - padding - 20;
    const right = Math.max(...selectedCards.map((card) => card.x + card.width)) + padding;
    const bottom = Math.max(...selectedCards.map((card) => card.y + card.height)) + padding;
    const group: CanvasGroup = {
      id: createId("group"),
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      title: t("主题分组"),
      cardIds: selectedCards.map((card) => card.id)
    };
    publish({ ...documentRef.current, groups: [...documentRef.current.groups, group] }, "commit");
    setSelectedGroupId(group.id);
    setSelectedCardIds([]);
  }

  function deleteSelection() {
    if (readOnly) return;
    // Removing the captured element can prevent pointerup from reaching the stage.
    dragRef.current = null;
    const current = documentRef.current;
    if (selectedConnectionId) {
      publish({
        ...current,
        connections: current.connections.filter((connection) => connection.id !== selectedConnectionId)
      }, "commit");
      setSelectedConnectionId(null);
      return;
    }
    if (selectedGroupId) {
      publish({ ...current, groups: current.groups.filter((group) => group.id !== selectedGroupId) }, "commit");
      setSelectedGroupId(null);
      return;
    }
    if (selectedCardIds.length === 0) return;
    const selected = new Set(selectedCardIds);
    publish({
      ...current,
      cards: current.cards.filter((card) => !selected.has(card.id)),
      connections: current.connections.filter((connection) => (
        !selected.has(connection.sourceId) && !selected.has(connection.targetId)
      )),
      groups: current.groups
        .map((group) => ({ ...group, cardIds: group.cardIds.filter((id) => !selected.has(id)) }))
        .filter((group) => group.cardIds.length > 0)
    }, "commit");
    resetSelection();
  }

  function fitToContent() {
    const stage = stageRef.current;
    if (!stage) return;
    const items = [
      ...documentRef.current.cards.map((card) => ({ x: card.x, y: card.y, width: card.width, height: card.height })),
      ...documentRef.current.groups
    ];
    if (items.length === 0) {
      publish({ ...documentRef.current, viewport: { x: 0, y: 0, scale: 1 } });
      return;
    }
    const left = Math.min(...items.map((item) => item.x));
    const top = Math.min(...items.map((item) => item.y));
    const right = Math.max(...items.map((item) => item.x + item.width));
    const bottom = Math.max(...items.map((item) => item.y + item.height));
    const padding = Math.min(88, Math.max(22, Math.min(stage.clientWidth, stage.clientHeight) * 0.12));
    const scale = clamp(Math.min(
      (stage.clientWidth - padding * 2) / Math.max(1, right - left),
      (stage.clientHeight - padding * 2) / Math.max(1, bottom - top)
    ), MIN_SCALE, 1.3);
    publish({
      ...documentRef.current,
      viewport: {
        scale,
        x: (stage.clientWidth - (right - left) * scale) / 2 - left * scale,
        y: (stage.clientHeight - (bottom - top) * scale) / 2 - top * scale
      }
    });
  }

  function handleStagePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget || dragRef.current || panRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    resetSelection();
    panRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      viewport: documentRef.current.viewport
    };
  }

  function handleStagePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current) return moveDrag(event, dragRef.current);
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    publish({
      ...documentRef.current,
      viewport: {
        ...pan.viewport,
        x: pan.viewport.x + event.clientX - pan.x,
        y: pan.viewport.y + event.clientY - pan.y
      }
    });
  }

  function handleStagePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
    if (panRef.current?.pointerId === event.pointerId) panRef.current = null;
  }

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    event.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;
    const bounds = stage.getBoundingClientRect();
    const current = documentRef.current;
    const pointerX = event.clientX - bounds.left;
    const pointerY = event.clientY - bounds.top;
    const worldX = (pointerX - current.viewport.x) / current.viewport.scale;
    const worldY = (pointerY - current.viewport.y) / current.viewport.scale;
    const factor = Math.exp(-event.deltaY * 0.0012);
    const scale = clamp(current.viewport.scale * factor, MIN_SCALE, MAX_SCALE);
    publish({
      ...current,
      viewport: {
        scale,
        x: pointerX - worldX * scale,
        y: pointerY - worldY * scale
      }
    });
  }

  return (
    <section
      className="knowledge-canvas"
      aria-label={t("知识画布")}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onBlurCapture={() => { editingRef.current = false; }}
      onPointerDownCapture={(event) => {
        if (event.button === 0 && event.target instanceof Element && !event.target.closest("button, input, textarea, select")) {
          event.currentTarget.focus({ preventScroll: true });
        }
      }}
    >
      <div className="canvas-toolbar" data-readonly={readOnly && document.cards.length === 0}>
        <div className="canvas-toolbar-group">
          <button type="button" onClick={addTextCard} disabled={readOnly} title={t("添加文本卡片")}>
            <Type size={15} />
            <span>{t("文本")}</span>
          </button>
          <button type="button" onClick={addTableCard} disabled={readOnly} title={t("添加表格卡片")}>
            <Table2 size={15} />
            <span>{t("表格")}</span>
          </button>
          <button
            type="button"
            onClick={() => setNotePickerOpen((open) => !open)}
            disabled={readOnly || notes.length === 0}
            title={t("添加知识库笔记")}
          >
            <FileText size={15} />
            <span>{t("笔记")}</span>
          </button>
        </div>
        <div className="canvas-toolbar-group">
          <button
            type="button"
            onClick={groupSelection}
            disabled={readOnly || selectedCards.length < 2}
            title={t("将所选卡片组成主题分组")}
          >
            <Group size={15} />
          </button>
          <button
            type="button"
            onClick={() => undo()}
            disabled={readOnly || undoStackRef.current.length === 0}
            title={t("撤销")}
            data-history-revision={historyRevision}
          >
            <Undo2 size={15} />
          </button>
          <button
            type="button"
            onClick={() => redo()}
            disabled={readOnly || redoStackRef.current.length === 0}
            title={t("重做")}
          >
            <Redo2 size={15} />
          </button>
          <button type="button" onClick={fitToContent} title={t("适应全部内容")}>
            <Maximize2 size={15} />
          </button>
          <button
            type="button"
            onClick={deleteSelection}
            disabled={readOnly || (selectedCardIds.length === 0 && !selectedConnectionId && !selectedGroupId)}
            title={t("删除所选内容")}
          >
            <Trash2 size={15} />
          </button>
        </div>
        {!readOnly && selectedCards.length >= 2 && (
          <div className="canvas-toolbar-group" style={{ flexWrap: "wrap" }}>
            {CARD_LAYOUTS.map((layout) => (
              <button
                type="button"
                key={layout.en}
                title={layout[locale]}
                aria-label={layout[locale]}
                disabled={layout.mode === "space" && selectedCards.length < 3}
                onClick={() => arrangeSelection(layout)}
              >
                <layout.Icon size={15} />
              </button>
            ))}
          </div>
        )}
        <div role="status" className={`canvas-save-state is-${saveState}`}>
          <span aria-hidden="true" />
          {status}
        </div>
      </div>

      {notePickerOpen ? (
        <aside className="canvas-note-picker">
          <div className="canvas-note-picker-header">
            <strong>{t("添加知识库笔记")}</strong>
            <button type="button" onClick={() => setNotePickerOpen(false)} title={t("关闭")}>
              <X size={15} />
            </button>
          </div>
          <label>
            <Search size={14} />
            <input
              value={noteQuery}
              onChange={(event) => setNoteQuery(event.target.value)}
              placeholder={t("搜索笔记")}
              autoFocus
            />
          </label>
          <div className="canvas-note-picker-list">
            {filteredNotes.map((note) => (
              <button type="button" key={note.path} onClick={() => addNoteCard(note)}>
                <FileText size={14} />
                <span>
                  <strong>{note.title}</strong>
                  <small>{note.path}</small>
                </span>
              </button>
            ))}
            {filteredNotes.length === 0 ? <p>{t("没有匹配的笔记")}</p> : null}
          </div>
        </aside>
      ) : null}

      <div
        ref={stageRef}
        className={`canvas-stage${panRef.current ? " is-panning" : ""}${connectSourceId ? " is-connecting" : ""}`}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onLostPointerCapture={handleStagePointerUp}
        onDoubleClick={(event) => {
          if (event.target === event.currentTarget) addTextCard();
        }}
        onWheel={handleWheel}
      >
        {document.cards.length === 0 ? (
          <div className="canvas-empty-state">
            <BoxSelect size={28} />
            <strong>{readOnly
              ? saveState === "loading" ? t("正在载入画布")
                : saveState === "load-error" ? t("未能读取原画布")
                  : t("当前来源没有可显示的画布")
              : t("从卡片开始组织知识")}</strong>
            {!readOnly && <span>{t("添加文本、表格或真实笔记，再用有意义的连线表达关系。")}</span>}
          </div>
        ) : null}
        <div
          className="canvas-world"
          style={{
            transform: `translate3d(${document.viewport.x}px, ${document.viewport.y}px, 0) scale(${document.viewport.scale})`
          }}
        >
          <svg className="canvas-connections" aria-hidden="true">
            <defs>
              <marker id="canvas-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 Z" />
              </marker>
            </defs>
            {document.connections.map((connection) => {
              const source = cardsById.get(connection.sourceId);
              const target = cardsById.get(connection.targetId);
              if (!source || !target) return null;
              const line = connectionLine(source, target);
              const defaultLabel = RELATIONSHIP_LABELS[connection.relationship];
              const label = !connection.label || connection.label === defaultLabel ? t(defaultLabel) : connection.label;
              const letters = Array.from(label);
              const visible = letters.length > line.capacity ? letters.slice(0, line.capacity - 1).join("") + "…" : label;
              const width = Math.max(44, Array.from(visible).length * 11 + 16);
              const selected = selectedConnectionId === connection.id;
              return (
                <g
                  key={connection.id}
                  className={`canvas-connection is-${connection.relationship}${selected ? " is-selected" : ""}`}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    setConnectSourceId(null);
                    setSelectedConnectionId(connection.id);
                    setSelectedCardIds([]);
                    setSelectedGroupId(null);
                  }}
                >
                  <path className="canvas-connection-hit" d={line.path} />
                  <path className="canvas-connection-line" d={line.path} markerEnd="url(#canvas-arrow)" />
                  <g transform={`translate(${line.labelX} ${line.labelY})`}>
                    {visible !== label && <title>{label}</title>}
                    <rect x={-width / 2} y={-11} width={width} height={22} rx={5} />
                    <text textAnchor="middle" dominantBaseline="central">{visible}</text>
                  </g>
                </g>
              );
            })}
          </svg>

          {document.groups.map((group) => (
            <div
              key={group.id}
              className={`canvas-group${selectedGroupId === group.id ? " is-selected" : ""}`}
              style={{ left: group.x, top: group.y, width: group.width, height: group.height }}
              onPointerDown={(event) => {
                event.stopPropagation();
                resetSelection();
                setSelectedGroupId(group.id);
              }}
            >
              <div
                className="canvas-group-header"
                onPointerDown={(event) => {
                  if (!(event.target instanceof HTMLInputElement)) {
                    beginDrag(event, { cards: cardPositions(group.cardIds), group });
                  }
                }}
              >
                <Group size={14} />
                <input
                  value={group.title}
                  disabled={readOnly}
                  onChange={(event) => {
                    const current = documentRef.current;
                    publish({
                      ...current,
                      groups: current.groups.map((item) => (
                        item.id === group.id ? { ...item, title: event.target.value } : item
                      ))
                    }, "edit");
                  }}
                  aria-label={t("分组名称")}
                />
              </div>
            </div>
          ))}

          {document.cards.map((card) => {
            const selected = selectedCardIds.includes(card.id);
            const note = card.notePath ? notesByPath.get(card.notePath) : undefined;
            return (
              <article
                key={card.id}
                className={`canvas-card canvas-card-${card.type}${selected ? " is-selected" : ""}${connectSourceId === card.id ? " is-link-source" : ""}`}
                style={{ left: card.x, top: card.y, width: card.width, height: card.height }}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  selectCard(event, card.id);
                }}
                onFocus={(event) => {
                  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
                    resetSelection([card.id]);
                  }
                }}
              >
                <div
                  className="canvas-card-header"
                  onPointerDown={(event) => {
                    if (event.target instanceof HTMLInputElement) return;
                    event.stopPropagation();
                    const ids = selectCard(event, card.id);
                    if (ids?.includes(card.id)) beginDrag(event, { cards: cardPositions(ids) });
                  }}
                >
                  {card.type === "text" ? <Type size={14} /> : card.type === "table" ? <Table2 size={14} /> : <FileText size={14} />}
                  <input
                    value={card.type === "note" && note ? note.title : card.title}
                    disabled={readOnly || card.type === "note"}
                    onChange={(event) => updateCard(card.id, (current) => ({ ...current, title: event.target.value }))}
                    aria-label={t("卡片标题")}
                  />
                  <button
                    type="button"
                    className={connectSourceId === card.id ? "is-active" : ""}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      resetSelection([card.id]);
                      if (connectSourceId !== card.id) setConnectSourceId(card.id);
                    }}
                    disabled={readOnly}
                    title={t("从此卡片建立连线")}
                  >
                    <Link2 size={14} />
                  </button>
                </div>

                {card.type === "text" ? (
                  <textarea
                    value={card.text ?? ""}
                    disabled={readOnly}
                    onChange={(event) => updateCard(card.id, (current) => ({ ...current, text: event.target.value }))}
                    placeholder={t("写下观点、问题或结论…")}
                  />
                ) : null}

                {card.type === "note" ? (
                  <button
                    type="button"
                    className="canvas-note-card-body"
                    onDoubleClick={() => card.notePath && onOpenNote(card.notePath)}
                  >
                    <p>{note ? noteExcerpt(note.content) : t("原笔记已不存在")}</p>
                    <div>
                      {(note?.tags ?? []).slice(0, 4).map((tag) => <span key={tag}>#{tag}</span>)}
                    </div>
                    <small>{card.notePath}</small>
                  </button>
                ) : null}

                {card.type === "table" ? (
                  <CanvasTableEditor
                    card={card}
                    readOnly={readOnly}
                    onChange={(table) => updateCard(card.id, (current) => ({ ...current, table }))}
                    onCommit={(table) => updateCard(card.id, (current) => ({ ...current, table }), "commit")}
                  />
                ) : null}

                <button
                  type="button"
                  className="canvas-card-resize"
                  disabled={readOnly}
                  aria-label={t("调整卡片大小")}
                  onPointerDown={(event) => {
                    event.stopPropagation();
                    if (event.button !== 0 || dragRef.current || panRef.current) return;
                    resetSelection([card.id]);
                    beginDrag(event, { resize: card });
                  }}
                />
              </article>
            );
          })}
        </div>
      </div>

      {selectedConnection ? (
        <aside className="canvas-connection-inspector">
          <div>
            <strong>{t("连线含义")}</strong>
            <button type="button" onClick={() => setSelectedConnectionId(null)} title={t("关闭")}>
              <X size={14} />
            </button>
          </div>
          <label>
            <span>{t("关系")}</span>
            <select
              value={selectedConnection.relationship}
              disabled={readOnly}
              onChange={(event) => {
                const relationship = event.target.value as CanvasRelationship;
                const current = documentRef.current;
                publish({
                  ...current,
                  connections: current.connections.map((connection) => (
                    connection.id === selectedConnection.id
                      ? {
                          ...connection,
                          relationship,
                          label: !connection.label.trim() || connection.label === RELATIONSHIP_LABELS[connection.relationship]
                            ? RELATIONSHIP_LABELS[relationship]
                            : connection.label
                        }
                      : connection
                  ))
                }, "commit");
              }}
            >
              {(Object.keys(RELATIONSHIP_LABELS) as CanvasRelationship[]).map((relationship) => (
                <option key={relationship} value={relationship}>{t(RELATIONSHIP_LABELS[relationship])}</option>
              ))}
            </select>
          </label>
          <label>
            <span>{t("自定义说明")}</span>
            <input
              placeholder={t(RELATIONSHIP_LABELS[selectedConnection.relationship])}
              value={selectedConnection.label === RELATIONSHIP_LABELS[selectedConnection.relationship] ? "" : selectedConnection.label}
              disabled={readOnly}
              onChange={(event) => {
                const current = documentRef.current;
                publish({
                  ...current,
                  connections: current.connections.map((connection) => (
                    connection.id === selectedConnection.id ? { ...connection, label: event.target.value } : connection
                  ))
                }, "edit");
              }}
            />
          </label>
        </aside>
      ) : null}

      {connectSourceId ? (
        <div className="canvas-connect-hint">
          <Link2 size={14} />
          <span>{t("请选择另一张卡片完成连线")}</span>
          <button type="button" onClick={() => setConnectSourceId(null)} title={t("取消")}>
            <X size={14} />
          </button>
        </div>
      ) : null}
    </section>
  );
}

function CanvasTableEditor({
  card,
  readOnly,
  onChange,
  onCommit
}: {
  card: CanvasCard;
  readOnly: boolean;
  onChange(table: CanvasTableData): void;
  onCommit(table: CanvasTableData): void;
}) {
  const { t } = useLocalization();
  const source = card.table ?? { columns: [t("列 1")], rows: [[""]] };
  // A saved row can be wider than the headers. Keep those cells editable.
  const width = source.rows.reduce((max, row) => Math.max(max, row.length), source.columns.length);
  const table = {
    columns: Array.from({ length: width }, (_, index) => source.columns[index] ?? ""),
    rows: source.rows
  };
  return (
    <div className="canvas-table-wrap">
      <table>
        <thead>
          <tr>
            {table.columns.map((column, columnIndex) => (
              <th key={`${card.id}-column-${columnIndex}`}>
                <input
                  value={column}
                  disabled={readOnly}
                  onChange={(event) => onChange({
                    ...table,
                    columns: table.columns.map((item, index) => index === columnIndex ? event.target.value : item)
                  })}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={`${card.id}-row-${rowIndex}`}>
              {table.columns.map((_, columnIndex) => (
                <td key={`${card.id}-cell-${rowIndex}-${columnIndex}`}>
                  <input
                    value={row[columnIndex] ?? ""}
                    disabled={readOnly}
                    onChange={(event) => onChange({
                      ...table,
                      rows: table.rows.map((currentRow, currentRowIndex) => (
                        currentRowIndex === rowIndex
                          ? table.columns.map((__, currentColumnIndex) => (
                              currentColumnIndex === columnIndex ? event.target.value : currentRow[currentColumnIndex] ?? ""
                            ))
                          : currentRow
                      ))
                    })}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!readOnly ? (
        <div className="canvas-table-actions" onPointerDown={(event) => event.stopPropagation()}>
          <button
            type="button"
            onClick={() => onCommit({
              ...table,
              rows: [...table.rows, table.columns.map(() => "")]
            })}
          >
            <Plus size={13} />
            {t("行")}
          </button>
          <button
            type="button"
            onClick={() => onCommit({
              columns: [...table.columns, `${t("列")} ${table.columns.length + 1}`],
              rows: table.rows.map((row) => [...row, ""])
            })}
          >
            <Plus size={13} />
            {t("列")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function placeCard(
  { cards, viewport }: KnowledgeCanvasDocument,
  { width, height }: Pick<CanvasCard, "width" | "height">,
  anchor: CanvasCard | undefined,
  bounds?: DOMRect
) {
  const w = bounds?.width || 900;
  const h = bounds?.height || 600;
  const cx = (w / 2 - viewport.x) / viewport.scale;
  const cy = (h / 2 - viewport.y) / viewport.scale;
  const scale = Math.max(MIN_SCALE, Math.min(viewport.scale, (w - 28) / width, (h - 76) / height));
  const camera = { x: w / 2 - cx * scale, y: h / 2 - cy * scale, scale };

  // Bound the number of probes. Falling back beyond the rightmost card always leaves a free slot.
  const slots = [{ x: cx - width / 2, y: cy - height / 2 }];
  const recent = cards.slice(-12).reverse();
  if (anchor) recent.unshift(anchor);
  for (const card of recent) {
    const x = card.x + (card.width - width) / 2;
    const y = card.y + (card.height - height) / 2;
    slots.push({ x: card.x + card.width + 112, y }, { x: card.x - width - 112, y },
      { x, y: card.y + card.height + 72 }, { x, y: card.y - height - 72 });
  }
  slots.push({ x: cards.reduce((right, card) => Math.max(right, card.x + card.width), cx) + 112, y: cy - height / 2 });
  let best = { ...slots[0], viewport: camera };
  let score = Infinity;
  for (const { x, y } of slots) {
    if (cards.some((card) => x < card.x + card.width + 16 && x + width + 16 > card.x &&
      y < card.y + card.height + 16 && y + height + 16 > card.y)) continue;
    const left = x * scale + camera.x;
    const top = y * scale + camera.y;
    const dx = Math.max(14 - left, Math.min(0, w - 14 - width * scale - left));
    const dy = Math.max(62 - top, Math.min(0, h - 14 - height * scale - top));
    const distance = Math.hypot(x + width / 2 - cx, y + height / 2 - cy);
    const cost = Math.hypot(dx, dy) * 4 + distance * scale;
    if (cost >= score) continue;
    score = cost;
    best = { x, y, viewport: { ...camera, x: camera.x + dx, y: camera.y + dy } };
    if (score === 0) break;
  }
  return best;
}

function connectionLine(source: CanvasCard, target: CanvasCard) {
  let x1 = source.x + source.width / 2;
  let y1 = source.y + source.height / 2;
  let x2 = target.x + target.width / 2;
  let y2 = target.y + target.height / 2;
  const gapX = Math.abs(x2 - x1) - (source.width + target.width) / 2;
  const gapY = Math.abs(y2 - y1) - (source.height + target.height) / 2;
  const horizontal = gapX >= gapY;
  if (horizontal) {
    const direction = Math.sign(x2 - x1) || 1;
    x1 += direction * source.width / 2;
    x2 -= direction * (target.width / 2 + 3);
  } else {
    const direction = Math.sign(y2 - y1) || 1;
    y1 += direction * source.height / 2;
    y2 -= direction * (target.height / 2 + 3);
  }
  const labelX = (x1 + x2) / 2;
  const labelY = (y1 + y2) / 2;
  const handles = horizontal ? `${labelX} ${y1}, ${labelX} ${y2}` : `${x1} ${labelY}, ${x2} ${labelY}`;
  return {
    path: `M ${x1} ${y1} C ${handles}, ${x2} ${y2}`,
    capacity: horizontal ? clamp(Math.floor((gapX - 34) / 11), 2, 14) : 14,
    labelX, labelY
  };
}

function normalizeCard(value: unknown): CanvasCard | null {
  if (!isRecord(value)) return null;
  const type = value.type === "table" || value.type === "note" ? value.type : value.type === "text" ? "text" : null;
  if (!type) return null;
  const table = isRecord(value.table)
    ? {
        columns: Array.isArray(value.table.columns) ? value.table.columns.map((column) => safeString(column, "")) : [],
        rows: Array.isArray(value.table.rows)
          ? value.table.rows.map((row) => Array.isArray(row) ? row.map((cell) => safeString(cell, "")) : [])
          : []
      }
    : undefined;
  return {
    id: safeString(value.id, createId(type)),
    type,
    x: finiteNumber(value.x, 0),
    y: finiteNumber(value.y, 0),
    width: Math.max(CARD_MIN_WIDTH, finiteNumber(value.width, type === "table" ? 380 : 260)),
    height: Math.max(CARD_MIN_HEIGHT, finiteNumber(value.height, type === "table" ? 250 : 170)),
    title: safeString(value.title, ""),
    text: typeof value.text === "string" ? value.text : undefined,
    table,
    notePath: typeof value.notePath === "string" ? value.notePath : undefined
  };
}

function normalizeConnection(value: unknown): CanvasConnection | null {
  if (!isRecord(value)) return null;
  const relationship = isRelationship(value.relationship) ? value.relationship : "relates";
  return {
    id: safeString(value.id, createId("edge")),
    sourceId: safeString(value.sourceId, ""),
    targetId: safeString(value.targetId, ""),
    label: safeString(value.label, RELATIONSHIP_LABELS[relationship]),
    relationship
  };
}

function normalizeGroup(value: unknown, cardIds: Set<string>): CanvasGroup | null {
  if (!isRecord(value)) return null;
  const validCardIds = Array.isArray(value.cardIds)
    ? value.cardIds.filter((id): id is string => typeof id === "string" && cardIds.has(id))
    : [];
  if (validCardIds.length === 0) return null;
  return {
    id: safeString(value.id, createId("group")),
    x: finiteNumber(value.x, 0),
    y: finiteNumber(value.y, 0),
    width: Math.max(240, finiteNumber(value.width, 520)),
    height: Math.max(180, finiteNumber(value.height, 360)),
    title: safeString(value.title, "主题分组"),
    cardIds: validCardIds
  };
}

function isCanvasCard(value: CanvasCard | null): value is CanvasCard {
  return value !== null;
}

function isRelationship(value: unknown): value is CanvasRelationship {
  return value === "relates"
    || value === "supports"
    || value === "contradicts"
    || value === "depends"
    || value === "references";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function safeString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value : fallback;
}

function noteExcerpt(content: string): string {
  return content
    .replace(/^---[\s\S]*?---\s*/u, "")
    .replace(/!\[\[[^\]]+\]\]/gu, "")
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|([^\]]+))?\]\]/gu, (_, target: string, alias?: string) => alias ?? target)
    .replace(/[#>*_`~-]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 220);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function createId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
