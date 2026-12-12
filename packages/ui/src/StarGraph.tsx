import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from "react";
import type { GraphEdge, GraphNode, NoteGraph } from "@knowledge-agent/core";
import { Focus, FolderTree, Map as MapIcon, RotateCcw } from "lucide-react";
import { useLocalization } from "./localization";

interface SimNode extends GraphNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  fixed?: boolean;
}

export interface Viewport {
  x: number;
  y: number;
  scale: number;
}

interface Point {
  x: number;
  y: number;
}

type Gesture = {
  pointerId: number;
  capture: SVGElement;
  clientStart: Point;
  start: Point;
  viewport: Viewport;
  moved: boolean;
} & (
  | { kind: "pan" }
  | { kind: "box" }
  | { kind: "trash"; paths: string[] }
  | { kind: "node"; node: SimNode; origin: Point; toggle: boolean }
);

interface SelectionDrag {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

export interface StarGraphProps {
  graph: NoteGraph;
  onDelete?(path: string): void;
  onDeleteMany?(paths: string[]): void;
  onSelect(path: string): void;
  onSelectionChange?(paths: string[]): void;
  selectedPaths?: string[];
  onViewportChange?(viewport: Viewport): void;
  filterText?: string;
  radiusScale?: number;
  showLabels?: boolean;
  showSecondHop?: boolean;
  viewport?: Viewport;
}

const VIEWBOX = { width: 760, height: 520 };
const DEFAULT_VIEWPORT = { x: 0, y: 0, scale: 1 };
const EMPTY_SELECTION: string[] = [];
const DRAG_THRESHOLD_PX = 3;
const MIN_ZOOM = 0.08;
const MAX_ZOOM = 3.5;
const ZOOM_WHEEL_SENSITIVITY = 0.00058;
const ZOOM_SMOOTHING = 0.18;
const VIEWPORT_POSITION_EPSILON = 0.08;
const VIEWPORT_SCALE_EPSILON = 0.0008;
const BASE_LABEL_FONT_SIZE = 12;
const LABEL_FULL_READABLE_PX = 10.5;
const LABEL_HIDE_BELOW_PX = 7.8;
const LABEL_MIN_SIZE_COMPENSATION = 0.62;
const LABEL_MAX_SIZE_COMPENSATION = 1.15;

export function StarGraph({
  graph,
  onDelete,
  onDeleteMany,
  onSelect,
  onSelectionChange,
  selectedPaths: requestedPaths = EMPTY_SELECTION,
  onViewportChange,
  filterText = "",
  radiusScale = 1,
  showLabels = true,
  showSecondHop = true,
  viewport: controlledViewport
}: StarGraphProps) {
  const { t } = useLocalization();
  const initialViewport = controlledViewport ?? DEFAULT_VIEWPORT;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const trashRef = useRef<HTMLButtonElement | null>(null);
  const nodesRef = useRef(new Map<string, SimNode>());
  const gestureRef = useRef<Gesture | null>(null);
  const ctrlPressedRef = useRef(false);
  const smoothViewportFrameRef = useRef<number | null>(null);
  const targetViewportRef = useRef<Viewport>(initialViewport);
  const viewportRef = useRef<Viewport>(initialViewport);
  const viewportChangeRef = useRef(onViewportChange);
  const userViewportRef = useRef(false);
  const [tick, setTick] = useState(0);
  const [hoveredId, setHoveredId] = useState<string | undefined>();
  const [viewport, setViewport] = useState<Viewport>(initialViewport);
  const [svgUnitScale, setSvgUnitScale] = useState(1);
  const [trashArmed, setTrashArmed] = useState(false);
  const [gestureKind, setGestureKind] = useState<Gesture["kind"]>();
  const [selectionBox, setSelectionBox] = useState<SelectionDrag | null>(null);
  const [showMinimap, setShowMinimap] = useState(true);
  const [clusterByFolder, setClusterByFolder] = useState(true);
  const visibleGraph = useMemo(() => filterGraph(graph, filterText, showSecondHop), [graph, filterText, showSecondHop]);
  const adjacency = useMemo(() => buildAdjacency(visibleGraph.edges), [visibleGraph.edges]);
  const selectableIds = useMemo(
    () => new Set(visibleGraph.nodes.filter((node) => node.resolved).map((node) => node.id)),
    [visibleGraph.nodes]
  );
  const selectedPathSet = useMemo(
    () => new Set(requestedPaths.filter((path) => selectableIds.has(path))),
    [requestedPaths, selectableIds]
  );
  const selectedPaths = useMemo(() => [...selectedPathSet], [selectedPathSet]);
  const clusterCenters = useMemo(() => buildClusterCenters(visibleGraph.nodes), [visibleGraph.nodes]);
  const canDelete = Boolean(onDelete);
  const canDeleteMany = Boolean(onDeleteMany);

  function updateViewport(next: Viewport) {
    cancelSmoothViewport();
    targetViewportRef.current = next;
    commitViewport(next);
  }

  function commitViewport(value: Viewport, notify = true) {
    viewportRef.current = value;
    setViewport(value);
    if (notify) {
      viewportChangeRef.current?.(value);
    }
  }

  function cancelSmoothViewport() {
    if (smoothViewportFrameRef.current !== null) {
      cancelAnimationFrame(smoothViewportFrameRef.current);
      smoothViewportFrameRef.current = null;
    }
    targetViewportRef.current = viewportRef.current;
  }

  function smoothViewportTo(target: Viewport) {
    targetViewportRef.current = target;
    if (smoothViewportFrameRef.current !== null) return;

    function step() {
      const current = viewportRef.current;
      const nextTarget = targetViewportRef.current;
      const next = lerpViewport(current, nextTarget, ZOOM_SMOOTHING);
      if (isViewportClose(next, nextTarget)) {
        smoothViewportFrameRef.current = null;
        commitViewport(nextTarget);
        return;
      }
      commitViewport(next);
      smoothViewportFrameRef.current = requestAnimationFrame(step);
    }

    smoothViewportFrameRef.current = requestAnimationFrame(step);
  }

  function fitGraphToViewport() {
    updateViewport(fitGraphViewport([...nodesRef.current.values()]));
  }

  useLayoutEffect(() => {
    viewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);

  useEffect(() => {
    if (controlledViewport) {
      if (isViewportClose(controlledViewport, viewportRef.current)) return;
      cancelGesture();
      cancelSmoothViewport();
      targetViewportRef.current = controlledViewport;
      commitViewport(controlledViewport, false);
    }
  }, [controlledViewport]);

  useEffect(() => {
    return () => {
      cancelSmoothViewport();
    };
  }, []);

  useEffect(() => {
    function updateModifier(event: KeyboardEvent) {
      ctrlPressedRef.current = event.type === "keyup" && event.key === "Control" ? false : event.ctrlKey || event.key === "Control";
    }
    function clearModifier() {
      ctrlPressedRef.current = false;
      cancelGesture();
    }
    window.addEventListener("keydown", updateModifier);
    window.addEventListener("keyup", updateModifier);
    window.addEventListener("blur", clearModifier);
    return () => {
      window.removeEventListener("keydown", updateModifier);
      window.removeEventListener("keyup", updateModifier);
      window.removeEventListener("blur", clearModifier);
    };
  }, []);

  useLayoutEffect(() => {
    cancelGesture();
  }, [visibleGraph.nodes, canDelete, canDeleteMany]);

  useLayoutEffect(() => {
    seedNodes(nodesRef.current, visibleGraph.nodes);
    setTick((value) => value + 1);
  }, [visibleGraph.nodes]);

  useEffect(() => {
    if (selectedPaths.length !== requestedPaths.length) onSelectionChange?.(selectedPaths);
  }, [selectedPaths, requestedPaths, onSelectionChange]);

  useEffect(() => {
    if (controlledViewport) return;
    userViewportRef.current = false;
    const timers = [0, 420, 1200].map((delay) =>
      window.setTimeout(() => {
        if (!userViewportRef.current) {
          fitGraphToViewport();
        }
      }, delay)
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [controlledViewport, radiusScale, visibleGraph.edges, visibleGraph.nodes]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const measuredSvg = svg;

    function updateSvgUnitScale() {
      const rect = measuredSvg.getBoundingClientRect();
      const next = Math.max(Math.min(rect.width / VIEWBOX.width, rect.height / VIEWBOX.height), 0.01);
      setSvgUnitScale((current) => (Math.abs(current - next) > 0.01 ? next : current));
    }

    updateSvgUnitScale();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateSvgUnitScale);
      return () => window.removeEventListener("resize", updateSvgUnitScale);
    }

    const observer = new ResizeObserver(updateSvgUnitScale);
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (controlledViewport) return;
    const svg = svgRef.current;
    if (!svg || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (!userViewportRef.current) {
        fitGraphToViewport();
      }
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, [controlledViewport, visibleGraph.nodes]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    function handleWheel(event: WheelEvent) {
      event.preventDefault();
      if (gestureRef.current) return;
      const position = viewPositionFromClient(event.clientX, event.clientY);
      // Compose each cursor anchor; smoothViewportTo already coalesces paints per frame.
      if (position) zoomAt(position, event.deltaY);
    }

    svg.addEventListener("wheel", handleWheel, { passive: false });
    return () => svg.removeEventListener("wheel", handleWheel);
  }, []);

  useEffect(() => {
    if (gestureKind || !nodesRef.current.size) return;
    const nodeById = nodesRef.current;
    const nodes = [...nodeById.values()];
    let quietFrames = 0;

    function animate() {
      if (gestureRef.current) return;
      const moving = stepSimulation(nodes, nodeById, visibleGraph.edges, radiusScale, clusterByFolder ? clusterCenters : undefined);
      setTick((value) => value + 1);
      quietFrames = moving ? 0 : quietFrames + 1;
      if (quietFrames < 12) frame = requestAnimationFrame(animate);
    }

    let frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [clusterByFolder, clusterCenters, gestureKind, radiusScale, visibleGraph.edges]);

  const positioned = useMemo(() => [...nodesRef.current.values()], [tick]);
  const visibleLabelIds = useMemo(
    () => showLabels
      ? chooseNonOverlappingLabels(positioned, adjacency, viewport.scale, svgUnitScale, hoveredId, selectedPathSet)
      : new Set<string>(),
    [showLabels, positioned, adjacency, viewport.scale, svgUnitScale, hoveredId, selectedPathSet]
  );

  function viewPositionFromClient(clientX: number, clientY: number): Point | null {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const { x, y } = point.matrixTransform(matrix.inverse());
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  function startGesture(event: ReactPointerEvent<SVGElement>, node?: SimNode) {
    if (node) event.stopPropagation();
    if (event.button !== 0 || event.isPrimary === false || gestureRef.current) return;
    const start = viewPositionFromClient(event.clientX, event.clientY);
    if (!start) return;

    userViewportRef.current = true;
    cancelSmoothViewport();
    const base = {
      pointerId: event.pointerId,
      capture: event.currentTarget,
      clientStart: { x: event.clientX, y: event.clientY },
      start,
      viewport: viewportRef.current,
      moved: false
    };
    if (event.ctrlKey || ctrlPressedRef.current) {
      gestureRef.current = { ...base, kind: "box" };
      setSelectionBox(selectionBetween(start, start, base.viewport));
    } else if (isOverGraphTrash(event.clientX, event.clientY)) {
      // The trash overlay lets pointer events through to the SVG (including nodes beneath it).
      if (!onDeleteMany || !selectedPaths.length || event.shiftKey || event.altKey || event.metaKey) return;
      gestureRef.current = { ...base, kind: "trash", paths: selectedPaths };
    } else if (node) {
      gestureRef.current = { ...base, kind: "node", node, origin: { x: node.x, y: node.y }, toggle: event.shiftKey };
    } else {
      gestureRef.current = { ...base, kind: "pan" };
    }
    setGestureKind(gestureRef.current.kind);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function releaseGesture(gesture: Gesture) {
    gestureRef.current = null;
    setGestureKind(undefined);
    if (gesture.kind === "box") setSelectionBox(null);
    if (gesture.kind === "node") {
      gesture.node.fixed = false;
      setTrashArmed(false);
    }
    if (gesture.capture.hasPointerCapture?.(gesture.pointerId)) {
      gesture.capture.releasePointerCapture(gesture.pointerId);
    }
  }

  function cancelGesture(pointerId?: number) {
    const gesture = gestureRef.current;
    if (!gesture || (pointerId !== undefined && gesture.pointerId !== pointerId)) return;
    if (gesture.kind === "node" && gesture.moved) {
      Object.assign(gesture.node, gesture.origin);
      setTick((value) => value + 1);
    }
    releaseGesture(gesture);
  }

  function handleGesture(event: ReactPointerEvent<SVGSVGElement>) {
    const gesture = gestureRef.current;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const finished = event.type === "pointerup";
    const position = viewPositionFromClient(event.clientX, event.clientY);
    if (!position || (finished && event.button !== 0)) {
      cancelGesture(event.pointerId);
      return;
    }

    const { start, viewport: camera, clientStart } = gesture;
    gesture.moved ||= Math.hypot(event.clientX - clientStart.x, event.clientY - clientStart.y) > DRAG_THRESHOLD_PX;
    if (finished) releaseGesture(gesture);

    if (gesture.kind === "trash") {
      if (!finished || gesture.moved || !isOverGraphTrash(event.clientX, event.clientY)) return;
      if (gesture.paths.length === selectedPaths.length && gesture.paths.every((path) => selectedPathSet.has(path))) {
        onDeleteMany?.(selectedPaths);
      }
      return;
    }

    if (gesture.kind === "box") {
      const box = selectionBetween(start, position, camera);
      if (!finished) {
        setSelectionBox(box);
        return;
      }
      const paths = selectNodesInBounds(positioned, {
        left: Math.min(box.startX, box.currentX),
        right: Math.max(box.startX, box.currentX),
        top: Math.min(box.startY, box.currentY),
        bottom: Math.max(box.startY, box.currentY)
      });
      onSelectionChange?.(paths.filter((path) => selectableIds.has(path)));
      return;
    }

    if (!gesture.moved) {
      if (!finished) return;
      if (gesture.kind === "node" && gesture.toggle) {
        const { id } = gesture.node;
        if (selectableIds.has(id)) {
          onSelectionChange?.(selectedPathSet.has(id) ? selectedPaths.filter((path) => path !== id) : [...selectedPaths, id]);
        }
        return;
      }
      const id = gesture.kind === "node" ? gesture.node.id : undefined;
      if (shouldClearSelectionOnGraphClick(selectedPaths, id)) onSelectionChange?.([]);
      if (id !== undefined) onSelect(id);
      return;
    }

    const dx = position.x - start.x;
    const dy = position.y - start.y;
    if (gesture.kind === "pan") {
      const x = camera.x + dx;
      const y = camera.y + dy;
      if (x !== viewportRef.current.x || y !== viewportRef.current.y) {
        updateViewport({ ...camera, x, y });
      }
      return;
    }

    const { node, origin } = gesture;
    node.fixed = !finished;
    node.x = origin.x + dx / camera.scale;
    node.y = origin.y + dy / camera.scale;
    node.vx = 0;
    node.vy = 0;
    setTick((value) => value + 1);
    const overTrash = selectableIds.has(node.id) && isOverGraphTrash(event.clientX, event.clientY);
    if (!finished) setTrashArmed(overTrash);
    else if (overTrash) onDelete?.(node.id);
  }

  function isOverGraphTrash(clientX: number, clientY: number) {
    const trash = trashRef.current;
    if (!trash || trash.disabled) return false;
    const rect = trash.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
  }

  function zoomAt(position: Point, deltaY: number) {
    userViewportRef.current = true;
    const current = targetViewportRef.current;
    const nextScale = clamp(current.scale * Math.exp(-deltaY * ZOOM_WHEEL_SENSITIVITY), MIN_ZOOM, MAX_ZOOM);
    if (nextScale === current.scale) return;
    const graphX = (position.x - current.x) / current.scale;
    const graphY = (position.y - current.y) / current.scale;
    smoothViewportTo({
      scale: nextScale,
      x: position.x - graphX * nextScale,
      y: position.y - graphY * nextScale
    });
  }

  return (
    <section className="graph-panel" aria-label="Vault overview graph" data-tick={tick}>
      <svg
        ref={svgRef}
        className={gestureKind === "pan" ? "panning" : undefined}
        viewBox={`0 0 ${VIEWBOX.width} ${VIEWBOX.height}`}
        role="img"
        onPointerDown={startGesture}
        onPointerMove={handleGesture}
        onPointerUp={handleGesture}
        onPointerCancel={(event) => cancelGesture(event.pointerId)}
        onLostPointerCapture={(event) => cancelGesture(event.pointerId)}
      >
        <g className="graph-viewport" transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.scale})`}>
          {visibleGraph.edges.map((edge, index) => {
            const source = nodesRef.current.get(edge.source);
            const target = nodesRef.current.get(edge.target);
            if (!source || !target) return null;
            const active = isEdgeActive(edge, hoveredId);
            return (
              <line
                className={edgeClass(edge, hoveredId, active)}
                key={`${edge.source}-${edge.target}-${index}`}
                x1={source.x}
                x2={target.x}
                y1={source.y}
                y2={target.y}
              />
            );
          })}
          {selectionBox ? (
            <rect
              className="graph-selection-box"
              height={Math.abs(selectionBox.currentY - selectionBox.startY)}
              width={Math.abs(selectionBox.currentX - selectionBox.startX)}
              x={Math.min(selectionBox.startX, selectionBox.currentX)}
              y={Math.min(selectionBox.startY, selectionBox.currentY)}
            />
          ) : null}
          {positioned.map((node) => {
            const active = isNodeActive(node.id, hoveredId, adjacency);
            const selected = selectedPathSet.has(node.id);
            const radius = node.depth === 0 ? 8 : node.depth === 1 ? 6 : 5;
            const labelMetrics = graphLabelMetrics(
              showLabels && (visibleLabelIds.has(node.id) || hoveredId === node.id || selected),
              viewport.scale,
              svgUnitScale,
              node.id,
              hoveredId,
              active
            );
            return (
              <g
                className={nodeClass(node, hoveredId, active, selected)}
                key={node.id}
                onPointerDown={(event) => startGesture(event, node)}
                onPointerEnter={() => setHoveredId(node.id)}
                onPointerLeave={() => setHoveredId(undefined)}
                style={{ "--node-radius": `${radius}px` } as CSSProperties}
                tabIndex={0}
              >
                <circle className="graph-node-hitbox" cx={node.x} cy={node.y} r={Math.max(radius + 12, 18)} />
                <circle className="graph-node-dot" cx={node.x} cy={node.y} r={radius} />
                {labelMetrics.opacity > 0.02 ? (
                  <text style={{ fontSize: labelMetrics.fontSize, opacity: labelMetrics.opacity }} x={node.x} y={node.y + labelMetrics.offsetY}>
                    {node.label}
                  </text>
                ) : null}
              </g>
            );
          })}
        </g>
      </svg>
      <div className="graph-camera-tools" aria-label={t("图谱镜头工具")}>
        <button aria-label={t("适配全部节点")} onClick={() => {
          userViewportRef.current = true;
          smoothViewportTo(fitGraphViewport(positioned));
        }} title={t("适配全部节点")} type="button">
          <Focus size={15} />
        </button>
        <button aria-label={t("重置镜头")} onClick={() => {
          userViewportRef.current = false;
          smoothViewportTo(DEFAULT_VIEWPORT);
        }} title={t("重置镜头")} type="button">
          <RotateCcw size={14} />
        </button>
        <button
          className={clusterByFolder ? "active" : ""}
          aria-label={t("按顶层文件夹聚类")}
          onClick={() => setClusterByFolder((value) => !value)}
          title={t("按顶层文件夹聚类")}
          type="button"
        >
          <FolderTree size={14} />
        </button>
        <button aria-label={t("显示小地图")} className={showMinimap ? "active" : ""} onClick={() => setShowMinimap((value) => !value)} title={t("显示小地图")} type="button">
          <MapIcon size={14} />
        </button>
      </div>
      {showMinimap ? <GraphMinimap label={t("图谱小地图")} nodes={positioned} viewport={viewport} /> : null}
      {onDelete ? (
        <button
          aria-label={t("拖拽图谱节点到这里删除")}
          className={trashArmed || selectedPaths.length > 0 ? "graph-trash active" : "graph-trash"}
          disabled={selectedPaths.length > 0 && !onDeleteMany}
          onClick={() => {
            if (!gestureRef.current && selectedPaths.length > 0) onDeleteMany?.(selectedPaths);
          }}
          ref={trashRef}
          title={selectedPaths.length > 0 ? `${t("删除")} ${selectedPaths.length} ${t("文档")}` : t("将单个图谱节点拖到这里删除")}
          type="button"
        >
          <svg aria-hidden="true" className="graph-trash-icon" fill="none" height="14" viewBox="0 0 24 24" width="14">
            <path d="M3 6h18" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" />
            <path d="M8 6V4.8C8 3.8 8.8 3 9.8 3h4.4c1 0 1.8.8 1.8 1.8V6" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" />
            <path d="M6.5 6.5 7.4 20c.1.8.8 1.5 1.7 1.5h5.8c.9 0 1.6-.7 1.7-1.5l.9-13.5" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.7" />
            <path d="M10 11v6M14 11v6" stroke="currentColor" strokeLinecap="round" strokeWidth="1.7" />
          </svg>
        </button>
      ) : null}
    </section>
  );
}

function selectionBetween(start: Point, end: Point, viewport: Viewport): SelectionDrag {
  return {
    startX: (start.x - viewport.x) / viewport.scale,
    startY: (start.y - viewport.y) / viewport.scale,
    currentX: (end.x - viewport.x) / viewport.scale,
    currentY: (end.y - viewport.y) / viewport.scale
  };
}

function filterGraph(graph: NoteGraph, filterText: string, showSecondHop: boolean): NoteGraph {
  const query = filterText.trim().toLowerCase();
  if (!query && showSecondHop) return graph;
  const adjacency = buildAdjacency(graph.edges);
  const nodes = graph.nodes.filter((node) => {
    if (!showSecondHop && node.depth === 2) return false;
    if (!showSecondHop && !(adjacency.get(node.id)?.size ?? 0)) return false;
    if (query === "") return true;
    if (node.label.toLowerCase().includes(query) || node.id.toLowerCase().includes(query)) return true;
    return [...(adjacency.get(node.id) ?? [])].some((id) => id.toLowerCase().includes(query));
  });
  const visibleIds = new Set(nodes.map((node) => node.id));
  const edges = graph.edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target));
  return { ...graph, nodes, edges };
}

function seedNodes(current: Map<string, SimNode>, nodes: GraphNode[]) {
  const centerX = VIEWBOX.width / 2;
  const centerY = VIEWBOX.height / 2;
  const count = Math.max(nodes.length, 1);
  const visible = new Set(nodes.map((node) => node.id));
  for (const id of current.keys()) {
    if (!visible.has(id)) current.delete(id);
  }

  nodes.forEach((node, index) => {
    const previous = current.get(node.id);
    if (previous) {
      Object.assign(previous, node);
      return;
    }
    const angle = (Math.PI * 2 * index) / count - Math.PI / 2;
    const radius = 90 + 150 * ((index % 5) / 5);
    current.set(node.id, {
      ...node,
      x: centerX + Math.cos(angle) * radius,
      y: centerY + Math.sin(angle) * radius,
      vx: 0,
      vy: 0
    });
  });
}

function graphBounds(nodes: Point[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { x, y } of nodes) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

export function fitGraphViewport(
  nodes: Array<{ x: number; y: number }>,
  viewbox = VIEWBOX,
  padding = 54
): Viewport {
  if (nodes.length === 0) {
    return { x: 0, y: 0, scale: 1 };
  }

  const { minX, minY, maxX, maxY } = graphBounds(nodes);
  const graphWidth = Math.max(maxX - minX, 1);
  const graphHeight = Math.max(maxY - minY, 1);
  const usableWidth = Math.max(viewbox.width - padding * 2, 1);
  const usableHeight = Math.max(viewbox.height - padding * 2, 1);
  const scale = clamp(Math.min(usableWidth / graphWidth, usableHeight / graphHeight, 1.25), MIN_ZOOM, 1.25);
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  return {
    scale,
    x: viewbox.width / 2 - centerX * scale,
    y: viewbox.height / 2 - centerY * scale
  };
}

export function selectNodesInBounds(
  nodes: Array<{ id: string; x: number; y: number }>,
  bounds: { left: number; right: number; top: number; bottom: number }
): string[] {
  return nodes
    .filter((node) => node.x >= bounds.left && node.x <= bounds.right && node.y >= bounds.top && node.y <= bounds.bottom)
    .map((node) => node.id);
}

export function shouldClearSelectionOnGraphClick(selectedPaths: string[], targetPath?: string): boolean {
  return selectedPaths.length > 0 && (targetPath === undefined || !selectedPaths.includes(targetPath));
}

function graphLabelMetrics(
  showLabels: boolean,
  scale: number,
  svgUnitScale: number,
  nodeId: string,
  hoveredId: string | undefined,
  active: boolean
) {
  const compensation = clamp(svgUnitScale, LABEL_MIN_SIZE_COMPENSATION, LABEL_MAX_SIZE_COMPENSATION);
  const fontSize = BASE_LABEL_FONT_SIZE / compensation;
  const screenPx = fontSize * scale * svgUnitScale;
  const readableOpacity = labelReadabilityOpacity(screenPx);
  const opacity = graphLabelOpacity(showLabels, readableOpacity, nodeId, hoveredId, active);
  return {
    fontSize,
    offsetY: 8 + fontSize,
    opacity
  };
}

function graphLabelOpacity(showLabels: boolean, readableOpacity: number, nodeId: string, hoveredId: string | undefined, active: boolean) {
  if (!showLabels) return 0;
  if (hoveredId === nodeId) return Math.max(readableOpacity, 0.9);
  if (hoveredId && active) return readableOpacity > 0 ? Math.max(readableOpacity, 0.78) : 0;
  return readableOpacity;
}

function labelReadabilityOpacity(screenPx: number) {
  if (screenPx >= LABEL_FULL_READABLE_PX) return 1;
  if (screenPx <= LABEL_HIDE_BELOW_PX) return 0;
  return (screenPx - LABEL_HIDE_BELOW_PX) / (LABEL_FULL_READABLE_PX - LABEL_HIDE_BELOW_PX);
}

function stepSimulation(
  nodes: SimNode[],
  nodeById: Map<string, SimNode>,
  edges: GraphEdge[],
  radiusScale: number,
  clusterCenters?: Map<string, { x: number; y: number }>
) {
  const centerX = VIEWBOX.width / 2;
  const centerY = VIEWBOX.height / 2;
  const desiredLink = 145 * Math.min(Math.max(radiusScale, 0.7), 1.35);

  for (const node of nodes) {
    if (node.fixed) continue;
    node.vx += (centerX - node.x) * 0.00055;
    node.vy += (centerY - node.y) * 0.00055;
    const cluster = clusterCenters?.get(topLevelFolder(node.id));
    if (cluster) {
      node.vx += (cluster.x - node.x) * 0.0014;
      node.vy += (cluster.y - node.y) * 0.0014;
    }
  }

  for (let leftIndex = 0; leftIndex < nodes.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < nodes.length; rightIndex += 1) {
      const left = nodes[leftIndex];
      const right = nodes[rightIndex];
      const dx = right.x - left.x || 0.01;
      const dy = right.y - left.y || 0.01;
      const distanceSq = Math.max(dx * dx + dy * dy, 36);
      const force = Math.min(1850 / distanceSq, 2.1);
      const distance = Math.sqrt(distanceSq);
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      if (!left.fixed) {
        left.vx -= fx;
        left.vy -= fy;
      }
      if (!right.fixed) {
        right.vx += fx;
        right.vy += fy;
      }
    }
  }

  for (const edge of edges) {
    const source = nodeById.get(edge.source);
    const target = nodeById.get(edge.target);
    if (!source || !target) continue;
    const dx = target.x - source.x || 0.01;
    const dy = target.y - source.y || 0.01;
    const distance = Math.max(Math.hypot(dx, dy), 1);
    const force = (distance - desiredLink) * 0.0052;
    const fx = (dx / distance) * force;
    const fy = (dy / distance) * force;
    if (!source.fixed) {
      source.vx += fx;
      source.vy += fy;
    }
    if (!target.fixed) {
      target.vx -= fx;
      target.vy -= fy;
    }
  }

  let moving = false;
  for (const node of nodes) {
    if (node.fixed) continue;
    node.vx *= 0.86;
    node.vy *= 0.86;
    node.x += node.vx;
    node.y += node.vy;
    moving ||= node.vx * node.vx + node.vy * node.vy > 0.002 ** 2;
  }
  return moving;
}

function buildClusterCenters(nodes: GraphNode[]) {
  const groups = [...new Set(nodes.map((node) => topLevelFolder(node.id)))].sort();
  const centers = new Map<string, { x: number; y: number }>();
  const radius = Math.min(185, 78 + groups.length * 10);
  groups.forEach((group, index) => {
    const angle = (Math.PI * 2 * index) / Math.max(groups.length, 1) - Math.PI / 2;
    centers.set(group, {
      x: VIEWBOX.width / 2 + Math.cos(angle) * radius,
      y: VIEWBOX.height / 2 + Math.sin(angle) * radius * 0.72
    });
  });
  return centers;
}

function topLevelFolder(path: string) {
  const normalized = path.replaceAll("\\", "/");
  const slash = normalized.indexOf("/");
  return slash >= 0 ? normalized.slice(0, slash) : "根目录";
}

function chooseNonOverlappingLabels(
  nodes: SimNode[],
  adjacency: Map<string, Set<string>>,
  scale: number,
  svgUnitScale: number,
  hoveredId: string | undefined,
  selectedPaths: Set<string>
) {
  const accepted = new Set<string>();
  const boxes: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  const fontSize = BASE_LABEL_FONT_SIZE / clamp(svgUnitScale, LABEL_MIN_SIZE_COMPENSATION, LABEL_MAX_SIZE_COMPENSATION);
  const screenPx = fontSize * scale * svgUnitScale;
  if (screenPx <= LABEL_HIDE_BELOW_PX) {
    if (hoveredId) accepted.add(hoveredId);
    selectedPaths.forEach((path) => accepted.add(path));
    return accepted;
  }
  const sorted = [...nodes].sort((left, right) => {
    const leftPriority = (left.id === hoveredId ? 10_000 : 0) + (selectedPaths.has(left.id) ? 5_000 : 0) + (adjacency.get(left.id)?.size ?? 0) * 10 - left.depth;
    const rightPriority = (right.id === hoveredId ? 10_000 : 0) + (selectedPaths.has(right.id) ? 5_000 : 0) + (adjacency.get(right.id)?.size ?? 0) * 10 - right.depth;
    return rightPriority - leftPriority;
  });
  for (const node of sorted) {
    // All labels share the same translation, so panning cannot change collisions.
    const x = node.x * scale * svgUnitScale;
    const y = node.y * scale * svgUnitScale;
    const width = Math.max(24, node.label.length * screenPx * 0.62);
    const box = {
      left: x - width / 2 - 3,
      right: x + width / 2 + 3,
      top: y + screenPx * 0.6,
      bottom: y + screenPx * 2.05
    };
    const required = node.id === hoveredId || selectedPaths.has(node.id);
    if (!required && boxes.some((existing) => boxesOverlap(existing, box))) continue;
    accepted.add(node.id);
    boxes.push(box);
  }
  return accepted;
}

function boxesOverlap(
  left: { left: number; right: number; top: number; bottom: number },
  right: { left: number; right: number; top: number; bottom: number }
) {
  return left.left < right.right && left.right > right.left && left.top < right.bottom && left.bottom > right.top;
}

function GraphMinimap({ label, nodes, viewport }: { label: string; nodes: SimNode[]; viewport: Viewport }) {
  const { minX, minY, maxX, maxY } = useMemo(() => graphBounds(nodes), [nodes]);
  if (nodes.length === 0) return null;
  const width = 132;
  const height = 88;
  const padding = 8;
  const worldWidth = Math.max(maxX - minX, 1);
  const worldHeight = Math.max(maxY - minY, 1);
  const scale = Math.min((width - padding * 2) / worldWidth, (height - padding * 2) / worldHeight);
  const mapX = (value: number) => padding + (value - minX) * scale;
  const mapY = (value: number) => padding + (value - minY) * scale;
  const viewLeft = -viewport.x / viewport.scale;
  const viewTop = -viewport.y / viewport.scale;
  const viewWidth = VIEWBOX.width / viewport.scale;
  const viewHeight = VIEWBOX.height / viewport.scale;
  return (
    <svg aria-label={label} className="graph-minimap" viewBox={`0 0 ${width} ${height}`}>
      {nodes.map((node) => <circle cx={mapX(node.x)} cy={mapY(node.y)} key={node.id} r={1.7} />)}
      <rect
        height={Math.min(height - padding * 2, viewHeight * scale)}
        width={Math.min(width - padding * 2, viewWidth * scale)}
        x={Math.max(padding, mapX(viewLeft))}
        y={Math.max(padding, mapY(viewTop))}
      />
    </svg>
  );
}

function buildAdjacency(edges: GraphEdge[]): Map<string, Set<string>> {
  const adjacency = new Map<string, Set<string>>();
  function link(from: string, to: string) {
    const neighbors = adjacency.get(from);
    if (neighbors) neighbors.add(to);
    else adjacency.set(from, new Set([to]));
  }
  for (const edge of edges) {
    link(edge.source, edge.target);
    link(edge.target, edge.source);
  }
  return adjacency;
}

function isEdgeActive(edge: GraphEdge, hoveredId?: string) {
  return hoveredId === undefined || edge.source === hoveredId || edge.target === hoveredId;
}

function isNodeActive(id: string, hoveredId: string | undefined, adjacency: Map<string, Set<string>>) {
  return hoveredId === undefined || id === hoveredId || Boolean(adjacency.get(hoveredId)?.has(id));
}

function edgeClass(edge: GraphEdge, hoveredId: string | undefined, active: boolean) {
  const classes = ["graph-edge"];
  if (!edge.resolved) classes.push("unresolved");
  if (hoveredId) classes.push(active ? "active" : "dimmed");
  return classes.join(" ");
}

function nodeClass(node: SimNode, hoveredId: string | undefined, active: boolean, selected: boolean) {
  const classes = ["graph-node", `depth-${node.depth}`];
  if (node.fixed) classes.push("dragging");
  if (selected) classes.push("selected");
  if (hoveredId) classes.push(active ? "active" : "dimmed");
  return classes.join(" ");
}

function lerpViewport(current: Viewport, target: Viewport, amount: number): Viewport {
  return {
    x: current.x + (target.x - current.x) * amount,
    y: current.y + (target.y - current.y) * amount,
    scale: current.scale + (target.scale - current.scale) * amount
  };
}

function isViewportClose(current: Viewport, target: Viewport) {
  return (
    Math.abs(current.x - target.x) < VIEWPORT_POSITION_EPSILON &&
    Math.abs(current.y - target.y) < VIEWPORT_POSITION_EPSILON &&
    Math.abs(current.scale - target.scale) < VIEWPORT_SCALE_EPSILON
  );
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}
