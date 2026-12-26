import { normalizeTagKey, type KnowledgeTagKind, type VaultIndex } from "@knowledge-agent/core";
import { ArrowLeft, ArrowUpRight, Box, CalendarPlus, FileText, LayoutGrid, List, Map as MapIcon, Maximize2, RefreshCw, RotateCcw, Search, Sparkles, TextSearch } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { useLocalization } from "@knowledge-agent/ui";
import {
  buildTagKnowledgeModel,
  buildTagRootDomain,
  domainNodeWeight,
  globalNodeScale,
  placeTagLabels,
  relationLineOpacity,
  tagConnections,
  tagRelationshipRows,
  tagEvidence,
  type KnowledgeViewDomain,
  type TagLabelRect,
  type TagKnowledgeModel,
  type TagKnowledgeNode
} from "./tagKnowledgeModel";
import { buildKnowledgeRoleModel, type KnowledgeContribution, type KnowledgeRoleModel } from "./knowledgeRoleModel";
import { DomainRootMap } from "./KnowledgeRoleMap";
import type { AppTheme } from "./themeModel";
import { loadTagProgress, saveTagProgress, type TagProgress, type TagStatus } from "./tagLearning";
import "./tagKnowledgeMap.css";

// Session-only state owned by one loaded vault; never retain a scene or renderer.
export interface TagMapMemory {
  learning?: { scope?: string; progress: TagProgress; unsaved: boolean };
  trail?: string[];
  domain?: KnowledgeViewDomain;
  view?: "list" | "scene";
  query?: string;
  selectedId?: string | null;
  showMinimap?: boolean;
  cameras?: Map<KnowledgeViewDomain, CameraPose>;
}

interface TagKnowledgeMapProps {
  learningScope?: string;
  onPlanTag?(label: string): void;
  memory?: TagMapMemory;
  index: VaultIndex;
  onSelectNote(path: string): void;
  onCitation?(path: string, heading?: string, line?: number): void;
  theme: AppTheme;
}

interface VisualNode {
  tint: number;
  root: THREE.Group;
  wash: THREE.Sprite;
  rim: THREE.Sprite;
  core: THREE.Sprite;
  target: THREE.Vector3;
  targetScale: number;
  emphasis: number;
  targetEmphasis: number;
  label: HTMLDivElement;
  labelWidth: number;
}

interface VisualRelation {
  source: string;
  target: string;
  line: THREE.Line<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  baseColor: number;
  baseOpacity: number;
}

interface SceneState {
  applyDomain(domain: KnowledgeViewDomain): void;
  measureLabels(): void;
  fitCamera(): void;
  resetCamera(): void;
}

type MapView = "scene" | "list" | "unavailable";

interface CameraPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
}

const DOMAIN_OPTIONS: Array<{ value: KnowledgeViewDomain; label: string }> = [
  { value: "classification", label: "分类域" },
  { value: "context", label: "脉络域" },
  { value: "application", label: "应用域" },
  { value: "source", label: "来源域" }
];

const TAG_COLORS: Record<KnowledgeTagKind, number> = {
  concept: 0x9074d2,
  method: 0x65a899,
  entity: 0xc47e60,
  evidence: 0x777a83
};

const statuses = ["unlearned", "studying", "mastered"] as const;
const marks = { unlearned: "○", studying: "◐", mastered: "✓" };
const statusNames = {
  en: { unlearned: "Not started", studying: "Studying", mastered: "Mastered" },
  zh: { unlearned: "未学习", studying: "研究中", mastered: "已掌握" }
};

function StatusLabel({ status = "unlearned" }: { status?: TagStatus }) {
  const { locale } = useLocalization();
  const names = locale === "en" ? statusNames.en : statusNames.zh;
  return <span data-learning={status}>{marks[status]} {names[status]}</span>;
}

export function TagKnowledgeMap(props: TagKnowledgeMapProps) {
  return <ScopedTagMap key={JSON.stringify([props.learningScope])} {...props} />;
}

function ScopedTagMap({ index, onSelectNote, onCitation, theme, memory, learningScope, onPlanTag }: TagKnowledgeMapProps) {
  const { locale, t } = useLocalization();
  const en = locale === "en";
  const names = en ? statusNames.en : statusNames.zh;
  const [learning, setLearning] = useState(() =>
    memory?.learning && memory.learning.scope === learningScope ? memory.learning :
      { scope: learningScope, progress: loadTagProgress(learningScope), unsaved: false });
  const { progress } = learning;
  const [trail, setTrail] = useState<string[]>(memory?.learning?.scope === learningScope ? memory?.trail ?? [] : []);
  useEffect(() => {
    if (!memory) return;
    memory.learning = learning;
    memory.trail = trail;
  }, [memory, learning, trail]);

  function mark(id: string, status: TagStatus) {
    const next = new Map(progress);
    if (status === "unlearned") next.delete(id);
    else next.set(id, status);
    const unsaved = learningScope !== undefined && !saveTagProgress(learningScope, next);
    setLearning({ scope: learningScope, progress: next, unsaved });
  }
  const [view, setView] = useState<MapView>(memory?.view ?? "scene");
  const [query, setQuery] = useState(memory?.query ?? "");
  const inList = view !== "scene";
  const model = useMemo(() => buildTagKnowledgeModel(index, inList ? "list" : "scene"), [index, inList]);
  const [domain, setDomain] = useState<KnowledgeViewDomain>(memory?.domain ?? "classification");
  const [selectedId, setSelectedId] = useState<string | null>(memory?.selectedId ?? null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [showMinimap, setShowMinimap] = useState(memory?.showMinimap ?? false);
  const sceneHostRef = useRef<HTMLDivElement>(null);
  const labelLayerRef = useRef<HTMLDivElement>(null);
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const sceneStateRef = useRef<SceneState | null>(null);
  const cameras = useRef(memory?.cameras ?? new Map<KnowledgeViewDomain, CameraPose>());
  useEffect(() => {
    if (!memory) return;
    memory.cameras = cameras.current;
    memory.domain = domain;
    memory.view = view === "list" ? "list" : "scene";
    memory.query = query;
    memory.selectedId = selectedId;
    memory.showMinimap = showMinimap;
  }, [memory, domain, view, query, selectedId, showMinimap]);
  const domainRef = useRef(domain);
  const showMinimapRef = useRef(showMinimap);
  domainRef.current = domain;
  showMinimapRef.current = showMinimap;
  const selected = model.nodes.find((node) => node.id === selectedId) ?? null;
  const links = useMemo(() => selected ? tagConnections(model, selected.id).get(selected.id) ?? [] : [], [model, selected]);
  const needsRoles = (inList && model.nodes.length > 0) || Boolean(selected);
  const roleModel = useMemo(() => needsRoles ? buildKnowledgeRoleModel(index) : null, [index, needsRoles]);
  const selectedDomain = useMemo(() => selected && roleModel ? buildTagRootDomain(selected, roleModel) : null, [roleModel, selected]);
  const hovered = model.nodes.find((node) => node.id === hoveredId) ?? null;

  useEffect(() => {
    if (!selected && selectedId) {
      setSelectedId(null);
      setTrail([]);
    }
    if (!model.nodes.length) cameras.current.clear();
  }, [model, selected, selectedId]);

  useEffect(() => {
    sceneStateRef.current?.applyDomain(domain);
  }, [domain]);

  useEffect(() => {
    sceneStateRef.current?.measureLabels();
  }, [domain, hovered, locale, showMinimap]);

  useEffect(() => {
    if (inList || selected || !sceneHostRef.current || !labelLayerRef.current || !model.nodes.length) return;
    setHoveredId(null);
    const dispose: Array<() => void> = [];
    let stopped = false;
    function unavailable() {
      if (stopped) return;
      stopped = true;
      setHoveredId(null);
      setView("unavailable");
    }
    try {
      mountScene(sceneHostRef.current, labelLayerRef.current, (release) => dispose.push(release), unavailable);
    } catch {
      unavailable();
    }
    return () => {
      stopped = true;
      sceneStateRef.current = null;
      for (const release of dispose.reverse()) {
        try {
          release();
        } catch {
          // A lost context can also throw during disposal. Still release the remaining resources.
        }
      }
    };
  }, [inList, model, selected, theme, progress]);

  function mountScene(
    host: HTMLDivElement,
    labelLayer: HTMLDivElement,
    onDispose: (release: () => void) => void,
    unavailable: () => void
  ) {
    labelLayer.replaceChildren();
    onDispose(() => labelLayer.replaceChildren());
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(44, 1, 0.1, 180);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    onDispose(() => renderer.dispose());
    renderer.domElement.addEventListener("webglcontextlost", unavailable);
    onDispose(() => {
      renderer.domElement.removeEventListener("webglcontextlost", unavailable);
      renderer.domElement.remove();
    });
    const lightTheme = theme === "light";
    renderer.setClearColor(lightTheme ? 0xfafafd : 0x1e1e1e, 1);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.7));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const radius = mapRadius(model.nodes.length);
    camera.position.set(radius * 0.62, radius * 0.32, radius * 3.15);
    const controls = new OrbitControls(camera, renderer.domElement);
    onDispose(() => controls.dispose());
    controls.enableDamping = true;
    controls.dampingFactor = 0.075;
    controls.rotateSpeed = 0.46;
    controls.zoomSpeed = 0.64;
    controls.minDistance = Math.max(3.5, radius * 0.66);
    controls.maxDistance = radius * 5.6;
    controls.target.set(0, 0, 0);

    scene.add(new THREE.HemisphereLight(lightTheme ? 0xffffff : 0xd8d3ff, lightTheme ? 0xc8c5cf : 0x171719, lightTheme ? 1.05 : 1.35));
    const keyLight = new THREE.PointLight(0xffdac8, 17, 28);
    keyLight.position.set(6, 7, 8);
    scene.add(keyLight);
    const fillLight = new THREE.PointLight(0xa68cff, 11, 24);
    fillLight.position.set(-7, -3, 4);
    scene.add(fillLight);

    const group = new THREE.Group();
    scene.add(group);
    const washTexture = createWashTexture();
    onDispose(() => washTexture.dispose());
    const rimTexture = createRimTexture();
    onDispose(() => rimTexture.dispose());
    const coreTexture = createCoreTexture();
    onDispose(() => coreTexture.dispose());
    onDispose(() => {
      group.traverse((object) => {
        if (object instanceof THREE.Line) {
          object.geometry.dispose();
          object.material.dispose();
        } else if (object instanceof THREE.Sprite) {
          object.material.dispose();
        }
      });
    });
    const visualNodes = new Map<string, VisualNode>();
    const modelNodesById = new Map(model.nodes.map((node) => [node.id, node]));
    let activeDomain = domainRef.current;
    const initialPositions = domainPositions(model, activeDomain);
    let overlays: TagLabelRect[] = [];

    for (const node of model.nodes) {
      const status = progress.get(node.id) ?? "unlearned";
      const tint = status === "mastered" ? 0x19bb61 : status === "studying" ? 0xf4ac19 : TAG_COLORS[node.kind];
      const color = new THREE.Color(tint).multiplyScalar(lightTheme ? 0.72 : 0.6);
      const wash = new THREE.Sprite(new THREE.SpriteMaterial({ map: washTexture, color, transparent: true, opacity: lightTheme ? 0.72 : 0.88, depthWrite: false }));
      const rim = new THREE.Sprite(new THREE.SpriteMaterial({
        map: rimTexture,
        color: new THREE.Color(tint).lerp(new THREE.Color(lightTheme ? 0x51495d : 0xe5e1ea), lightTheme ? 0.16 : 0.32),
        transparent: true,
        opacity: lightTheme ? 0.34 : 0.43,
        depthWrite: false
      }));
      const core = new THREE.Sprite(new THREE.SpriteMaterial({
        map: coreTexture,
        color: status === "unlearned" ? (lightTheme ? 0x4e4658 : 0xebe8f0) : tint,
        transparent: true,
        opacity: lightTheme ? 0.58 : 0.8,
        depthWrite: false
      }));
      const root = new THREE.Group();
      root.position.copy(initialPositions.get(node.id) ?? new THREE.Vector3());
      root.userData = { id: node.id };
      wash.userData = { id: node.id };
      rim.userData = { id: node.id };
      core.userData = { id: node.id };
      rim.position.z = 0.004;
      core.position.z = 0.008;
      root.add(wash, rim, core);
      group.add(root);

      const label = document.createElement("div");
      label.className = `tag-knowledge-label kind-${node.kind}`;
      label.dataset.learning = status;
      label.textContent = marks[status] + " " + node.label;
      labelLayer.appendChild(label);
      const targetScale = globalNodeScale(node);
      const emphasis = domainNodeWeight(node, activeDomain);
      const visual = { root, wash, rim, core, tint, target: root.position.clone(), targetScale, emphasis, targetEmphasis: emphasis, label, labelWidth: 0 };
      setVisualNodeScale(visual, targetScale);
      visualNodes.set(node.id, visual);
    }

    const visualRelations: VisualRelation[] = [];
    for (const relation of model.relations) {
      const source = visualNodes.get(relation.source)?.root.position;
      const target = visualNodes.get(relation.target)?.root.position;
      if (!source || !target) continue;
      const geometry = new THREE.BufferGeometry().setFromPoints([source, target]);
      const baseColor = lightTheme
        ? relation.basis === "explicit-link" ? 0x93899f : 0xb9b6be
        : relation.basis === "explicit-link" ? 0x615a72 : 0x454449;
      const baseOpacity = relationLineOpacity(relation.strength);
      const material = new THREE.LineBasicMaterial({
        color: baseColor,
        transparent: true,
        opacity: baseOpacity
      });
      const line = new THREE.Line(geometry, material);
      line.userData = { source: relation.source, target: relation.target };
      group.add(line);
      visualRelations.push({ source: relation.source, target: relation.target, line, baseColor, baseOpacity });
    }

    const related = new Map<string, Set<string>>();
    for (const node of model.nodes) related.set(node.id, new Set([node.id]));
    for (const relation of model.relations) {
      related.get(relation.source)?.add(relation.target);
      related.get(relation.target)?.add(relation.source);
    }

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const targets = [...visualNodes.values()].flatMap((node) => [node.wash, node.rim, node.core]);
    let focusedId: string | null = null;
    let pointerStart: { x: number; y: number; id: number } | null = null;
    let cameraWasAdjusted = false;

    function nodeAt(clientX: number, clientY: number): string | null {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      pointer.y = -((clientY - rect.top) / Math.max(rect.height, 1)) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObjects(targets, false)[0];
      return (hit?.object.userData.id as string | undefined) ?? null;
    }

    function focus(nextId: string | null) {
      if (focusedId === nextId) return;
      focusedId = nextId;
      requestRender();
      setHoveredId(nextId);
      renderer.domElement.style.cursor = nextId ? "pointer" : "grab";
      const connected = nextId ? related.get(nextId) ?? new Set([nextId]) : null;
      for (const [id, visual] of visualNodes) {
        const visible = !connected || connected.has(id);
        visual.label.classList.toggle("dimmed", !visible);
      }
      for (const relation of visualRelations) {
        const active = nextId && (relation.source === nextId || relation.target === nextId);
        relation.line.material.color.setHex(active ? 0x9873ef : relation.baseColor);
        relation.line.material.opacity = nextId ? (active ? 0.72 : 0.018) : relation.baseOpacity;
      }
    }

    function onPointerMove(event: PointerEvent) {
      focus(nodeAt(event.clientX, event.clientY));
    }

    function onPointerDown(event: PointerEvent) {
      pointerStart = event.isPrimary === false || event.button !== 0 ? null : { x: event.clientX, y: event.clientY, id: event.pointerId };
    }

    function onPointerUp(event: PointerEvent) {
      if (!pointerStart || pointerStart.id !== event.pointerId) return;
      const moved = Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 5;
      pointerStart = null;
      if (!moved) {
        const nextId = nodeAt(event.clientX, event.clientY);
        if (nextId) {
          setHoveredId(null);
          setSelectedId(nextId);
        }
      }
    }

    const events = new AbortController();
    const { signal } = events;
    let frame: number | null = null;
    function requestRender() {
      if (signal.aborted || frame !== null) return;
      frame = requestAnimationFrame(animate);
    }
    onDispose(() => {
      events.abort();
      if (frame !== null) cancelAnimationFrame(frame);
    });
    renderer.domElement.addEventListener("webglcontextrestored", requestRender, { signal });
    renderer.domElement.addEventListener("pointermove", onPointerMove, { signal });
    renderer.domElement.addEventListener("pointerdown", onPointerDown, { signal });
    renderer.domElement.addEventListener("pointerup", onPointerUp, { signal });
    renderer.domElement.addEventListener("pointerleave", () => focus(null), { signal });
    renderer.domElement.addEventListener("pointercancel", () => { pointerStart = null; }, { signal });
    function markAdjusted() {
      cameraWasAdjusted = true;
    }
    controls.addEventListener("start", markAdjusted);
    controls.addEventListener("change", requestRender);
    onDispose(() => {
      controls.removeEventListener("start", markAdjusted);
      controls.removeEventListener("change", requestRender);
    });

    function rememberCamera() {
      if (cameraWasAdjusted) {
        cameras.current.set(activeDomain, { position: camera.position.clone(), target: controls.target.clone() });
      }
    }
    onDispose(rememberCamera);

    function restoreCamera() {
      // Flush any remaining orbit inertia before applying a different domain's pose.
      controls.enableDamping = false;
      controls.update();
      const saved = cameras.current.get(activeDomain);
      cameraWasAdjusted = Boolean(saved);
      if (saved) {
        controls.target.copy(saved.target);
        camera.position.copy(saved.position);
      } else {
        const halfFov = THREE.MathUtils.degToRad(camera.fov * 0.5);
        const aspect = Math.max(camera.aspect, 0.1);
        const verticalFit = radius / Math.sin(halfFov);
        controls.target.set(0, 0, 0);
        camera.position.set(radius * 0.62, radius * 0.32, verticalFit * 0.94 / Math.min(1, aspect));
        camera.lookAt(controls.target);
        // The application layout can extend beyond the nominal map radius on one side.
        const inverse = camera.quaternion.clone().invert();
        const point = new THREE.Vector3();
        const slope = Math.tan(halfFov) * 0.92;
        let distance = camera.position.length();
        for (const { target } of visualNodes.values()) {
          point.copy(target).applyQuaternion(inverse);
          const extent = Math.max(Math.abs(point.x) / aspect, Math.abs(point.y));
          distance = Math.max(distance, point.z + extent / slope);
        }
        camera.position.setLength(distance);
      }
      controls.update();
      controls.enableDamping = true;
    }

    function applyDomain(nextDomain: KnowledgeViewDomain) {
      if (activeDomain === nextDomain) return;
      rememberCamera();
      activeDomain = nextDomain;
      focus(null);
      const positions = domainPositions(model, nextDomain);
      for (const node of model.nodes) {
        const visual = visualNodes.get(node.id);
        if (!visual) continue;
        visual.target.copy(positions.get(node.id) ?? new THREE.Vector3());
        visual.targetScale = globalNodeScale(node);
        visual.targetEmphasis = domainNodeWeight(node, nextDomain);
      }
      restoreCamera();
    }

    function fitCamera() {
      const points = [...visualNodes.values()].map((visual) => visual.target);
      if (points.length === 0) return;
      const sphere = new THREE.Box3().setFromPoints(points).getBoundingSphere(new THREE.Sphere());
      const verticalDistance = sphere.radius / Math.max(Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)), 0.1);
      const horizontalDistance = verticalDistance / Math.max(camera.aspect, 0.1);
      const distance = Math.max(controls.minDistance, Math.max(verticalDistance, horizontalDistance) * 1.22);
      const direction = camera.position.clone().sub(controls.target);
      if (direction.lengthSq() < 0.001) direction.set(0.35, 0.2, 1);
      direction.normalize();
      controls.target.copy(sphere.center);
      camera.position.copy(sphere.center).add(direction.multiplyScalar(distance));
      cameraWasAdjusted = true;
      controls.update();
    }

    function resetCamera() {
      cameras.current.delete(activeDomain);
      restoreCamera();
    }

    function measureLabels() {
      requestRender();
      const rect = host.getBoundingClientRect();
      for (const visual of visualNodes.values()) visual.labelWidth = visual.label.offsetWidth;
      const panel = host.parentElement;
      if (!panel) return;
      const elements = [...panel.querySelectorAll<HTMLElement>("[data-tag-overlay]")];
      const perspective = panel.parentElement?.querySelector<HTMLElement>(":scope > .graph-perspective-switch");
      if (perspective) elements.push(perspective);
      overlays = elements.map((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left - rect.left - 4, right: bounds.right - rect.left + 4,
          top: bounds.top - rect.top - 4, bottom: bounds.bottom - rect.top + 4
        };
      });
    }

    sceneStateRef.current = { applyDomain, fitCamera, resetCamera, measureLabels };

    function resize() {
      const rect = host.getBoundingClientRect();
      renderer.setSize(Math.max(1, rect.width), Math.max(1, rect.height), false);
      camera.aspect = Math.max(1, rect.width) / Math.max(1, rect.height);
      controls.maxDistance = radius * 5.6 / Math.min(1, Math.max(camera.aspect, 0.1));
      camera.far = Math.max(180, controls.maxDistance + radius * 2);
      if (!cameraWasAdjusted) restoreCamera();
      measureLabels();
      camera.updateProjectionMatrix();
    }

    const observer = new ResizeObserver(() => {
      if (signal.aborted) return;
      try {
        resize();
      } catch {
        unavailable();
      }
    });
    onDispose(() => observer.disconnect());
    observer.observe(host);
    resize();
    const projected = new THREE.Vector3();
    const cameraSpacePosition = new THREE.Vector3();
    const cameraSpaceTarget = new THREE.Vector3();
    let ticks = 0;
    function renderFrame() {
      // OrbitControls emits change while damping is still moving the camera.
      controls.update();
      let transitioning = false;
      function ease(value: number, target: number, amount: number) {
        if (Math.abs(value - target) <= 0.001) return target;
        transitioning = true;
        return THREE.MathUtils.lerp(value, target, amount);
      }

      camera.updateMatrixWorld();
      cameraSpaceTarget.copy(controls.target).applyMatrix4(camera.matrixWorldInverse);
      const referenceDepth = Math.max(0.1, Math.abs(cameraSpaceTarget.z));
      const connected = focusedId ? related.get(focusedId) ?? new Set([focusedId]) : null;
      for (const [id, visual] of visualNodes) {
        const position = visual.root.position;
        if (position.distanceToSquared(visual.target) <= 0.000001) {
          position.copy(visual.target);
        } else {
          position.lerp(visual.target, 0.075);
          transitioning = true;
        }
        cameraSpacePosition.copy(visual.root.position).applyMatrix4(camera.matrixWorldInverse);
        const depthCompensation = THREE.MathUtils.clamp(Math.abs(cameraSpacePosition.z) / referenceDepth, 0.68, 1.46);
        const screenStableScale = visual.targetScale * depthCompensation;
        const nextScale = ease(visual.root.scale.x, screenStableScale, 0.08);
        visual.root.scale.setScalar(nextScale);
        visual.emphasis = ease(visual.emphasis, visual.targetEmphasis, 0.085);
        const active = id === focusedId;
        const visible = !connected || connected.has(id);
        const washOpacity = 0.42 + visual.emphasis * 0.42;
        const rimOpacity = 0.18 + visual.emphasis * 0.38;
        const coreOpacity = 0.62 + modelNodesById.get(id)!.weight * 0.22;
        visual.wash.material.opacity = ease(visual.wash.material.opacity, visible ? (active ? 1 : washOpacity) : 0.05, 0.16);
        visual.rim.material.opacity = ease(visual.rim.material.opacity, visible ? (active ? 0.8 : rimOpacity) : 0.04, 0.16);
        visual.core.material.opacity = ease(visual.core.material.opacity, visible ? (active ? 0.94 : coreOpacity) : 0.06, 0.16);
      }
      for (const relation of visualRelations) {
        const source = visualNodes.get(relation.source)?.root.position;
        const target = visualNodes.get(relation.target)?.root.position;
        if (!source || !target) continue;
        const positions = relation.line.geometry.attributes.position as THREE.BufferAttribute;
        positions.setXYZ(0, source.x, source.y, source.z);
        positions.setXYZ(1, target.x, target.y, target.z);
        positions.needsUpdate = true;
      }
      renderer.render(scene, camera);
      const rect = renderer.domElement.getBoundingClientRect();
      const labelCandidates: Array<{
        id: string;
        width: number;
        x: number;
        y: number;
        priority: number;
      }> = [];
      for (const [id, visual] of visualNodes) {
        projected.copy(visual.root.position).project(camera);
        if (projected.z < -1 || projected.z > 1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) continue;
        const x = (projected.x * 0.5 + 0.5) * rect.width;
        const y = (-projected.y * 0.5 + 0.5) * rect.height;
        labelCandidates.push({
          id, x, y, width: visual.labelWidth,
          priority: focusedId === id ? Infinity : visual.targetEmphasis + (connected?.has(id) ? 2 : 0)
        });
      }
      const placed = placeTagLabels(labelCandidates, rect.width, rect.height, overlays);
      for (const [id, { label }] of visualNodes) {
        const point = placed.get(id);
        label.style.visibility = point ? "visible" : "hidden";
        if (point) label.style.transform = `translate(-50%, -50%) translate(${point.x}px, ${point.y}px)`;
      }
      if (transitioning) requestRender();
      if (showMinimapRef.current && (ticks++ % 3 === 0 || frame === null) && minimapRef.current) {
        drawTagMinimap(minimapRef.current, visualNodes, visualRelations, controls.target, theme);
      }
    }

    function animate() {
      frame = null;
      if (signal.aborted) return;
      try {
        renderFrame();
      } catch {
        unavailable();
      }
    }
    renderFrame();
  }

  if (model.nodes.length === 0) {
    return (
      <section className="tag-knowledge-map empty" aria-label={t("标签知识图谱")}>
        <Sparkles size={18} />
        <strong>{t("标签知识图谱尚未形成")}</strong>
        {index.notes.length ? (
          <>
            <span>{t("先为资料添加标签，或在笔记中使用 Agent 拆解。")}</span>
            <UntaggedNotes index={index} onSelectNote={onSelectNote} />
          </>
        ) : <span>{t("当前知识库没有可分析的 Markdown 文档。")}</span>}
      </section>
    );
  }

  if (selected && selectedDomain && roleModel) {
    const current = progress.get(selected.id) ?? "unlearned";
    const previous = model.nodes.find(node => node.id === trail.at(-1));
    const unseen = links.filter(link => !progress.has(normalizeTagKey(link.label)));
    const suggestion = unseen.find(link => !trail.includes(normalizeTagKey(link.label))) ?? unseen[0];
    const ordered = suggestion ? [suggestion, ...links.filter(link => link !== suggestion)] : links;
    return (
      <div key={selected.id} className="tag-knowledge-map tag-root-view">
        <DomainRootMap
          domain={selectedDomain}
          model={roleModel}
          onBack={() => { setTrail([]); setSelectedId(null); }}
          onSelectNote={onSelectNote}
        />
        <div className="tag-explore tag-list-results">
          <div className="tag-learning-tools">
            {previous && (
              <button type="button" onClick={() => {
                setSelectedId(previous.id);
                setTrail(trail.slice(0, -1));
              }}>
                <ArrowLeft size={14} />{en ? "Back to" : "返回"} #{previous.label}
              </button>
            )}
            <div role="group" aria-label={en ? "Learning status" : "学习状态"} className="tag-status-options">
              {statuses.map(status => (
                <button key={status} type="button" aria-pressed={current === status}
                  data-learning={status} onClick={() => mark(selected.id, status)}>
                  <span aria-hidden="true">{marks[status]}</span>{names[status]}
                </button>
              ))}
            </div>
            {onPlanTag && <button type="button" onClick={() => onPlanTag(selected.label)}>
              <CalendarPlus size={14} />{en ? "Plan review" : "安排复习"}
            </button>}
            {learning.unsaved && <span role="status">{en ? "Storage unavailable. Session only." : "本地存储不可用，仅本次会话有效。"}</span>}
          </div>
          <TagConnections {...{ index, node: selected, model, links: ordered, onSelectNote, onCitation }}
            explore={{ progress, suggestion: suggestion?.label, follow(id) {
              setTrail([...trail, selected.id]);
              setSelectedId(id);
            } }} />
        </div>
        <div className="tag-root-sources tag-list-results">
          <ArticleButtons articles={selectedDomain.contributions} onSelectNote={onSelectNote} />
        </div>
      </div>
    );
  }

  const toggleTitle = t(view === "unavailable" ? "重试三维图谱" : inList ? "三维图谱" : "关系列表");
  return (
    <section className={`tag-knowledge-map ${inList ? "tag-list-mode" : "tag-scene-mode"}`} aria-label={t("标签知识图谱")}>
      {!inList && (
        <>
          <div className="tag-knowledge-scene" ref={sceneHostRef} />
          <div className="tag-knowledge-label-layer" ref={labelLayerRef} aria-hidden="true" />
        </>
      )}
      <header className="tag-knowledge-heading" data-tag-overlay>
        <span><Sparkles size={13} /> {t("标签知识图谱")}</span>
        <strong>{t(domainHeading(domain))}</strong>
        <small>{locale === "en"
          ? `${t("标签")}: ${model.nodes.length} · ${t("关系")}: ${model.relations.length} · ${t("来源")}: ${model.sourceCount}`
          : `${model.nodes.length} 个标签 · ${model.relations.length} 条本地关系 · ${model.sourceCount} 个来源`}</small>
      </header>
      <div className="knowledge-domain-switch" aria-label={t("知识观察域")} role="tablist" data-tag-overlay>
        {DOMAIN_OPTIONS.map((option) => (
          <button
            aria-selected={domain === option.value}
            className={domain === option.value ? "active" : ""}
            key={option.value}
            onClick={() => setDomain(option.value)}
            role="tab"
            type="button"
          >
            {t(option.label)}
          </button>
        ))}
      </div>
      <div className="tag-knowledge-camera-tools" aria-label={t("图谱镜头工具")} data-tag-overlay>
        <button aria-label={toggleTitle} title={toggleTitle} type="button" onClick={() => {
          setHoveredId(null);
          setView(inList ? "scene" : "list");
        }}>
          {view === "unavailable" ? <RefreshCw size={14} /> : inList ? <Box size={14} /> : <List size={14} />}
        </button>
        {!inList && (
          <>
            <button aria-label={t("适配全部节点")} onClick={() => sceneStateRef.current?.fitCamera()} title={t("适配全部节点")} type="button">
              <Maximize2 size={14} />
            </button>
            <button aria-label={t("重置镜头")} onClick={() => sceneStateRef.current?.resetCamera()} title={t("重置镜头")} type="button">
              <RotateCcw size={14} />
            </button>
            <button
              aria-label={t("按知识类型聚类")}
              className={domain === "classification" ? "active" : ""}
              onClick={() => {
                setDomain("classification");
                sceneStateRef.current?.applyDomain("classification");
                sceneStateRef.current?.fitCamera();
              }}
              title={t("按知识类型聚类")}
              type="button"
            >
              <LayoutGrid size={14} />
            </button>
            <button
              aria-label={t(showMinimap ? "隐藏小地图" : "显示小地图")}
              aria-pressed={showMinimap}
              className={showMinimap ? "active" : ""}
              onClick={() => setShowMinimap((value) => !value)}
              title={t(showMinimap ? "隐藏小地图" : "显示小地图")}
              type="button"
            >
              <MapIcon size={14} />
            </button>
          </>
        )}
      </div>
      {inList && roleModel ? (
        <TagRelationshipList
          progress={progress}
          index={index}
          model={model}
          roles={roleModel}
          domain={domain}
          unavailable={view === "unavailable"}
          query={query}
          onQuery={setQuery}
          onSelectTag={setSelectedId}
          onCitation={onCitation}
          onSelectNote={onSelectNote}
        />
      ) : (
        <>
          {showMinimap ? <canvas aria-label={t("图谱小地图")} className="tag-knowledge-minimap" ref={minimapRef} data-tag-overlay /> : null}
          <div className="tag-knowledge-legend" data-tag-overlay>
            <span><i className="concept" />{t("概念")}</span>
            <span><i className="method" />{t("方法")}</span>
            <span><i className="entity" />{t("对象")}</span>
            <span><i className="evidence" />{t("证据")}</span>
            {statuses.map(status => <StatusLabel key={status} status={status} />)}
          </div>
          {hovered ? <TagHoverInsight node={hovered} status={progress.get(hovered.id) ?? "unlearned"} /> : null}
        </>
      )}
    </section>
  );
}

type SourceArticle = Pick<KnowledgeContribution, "path" | "title"> & Partial<Pick<KnowledgeContribution, "score">>;

function matchesArticle(article: SourceArticle, needle: string) {
  return article.title.toLowerCase().includes(needle) || article.path.toLowerCase().includes(needle);
}

function ArticleButtons({ articles, onSelectNote, pageSize = 3 }: {
  articles: SourceArticle[];
  pageSize?: number;
  onSelectNote(path: string): void;
}) {
  const { t } = useLocalization();
  const [limit, setLimit] = useState(pageSize);
  return (
    <div>
      {articles.slice(0, limit).map(({ path, title, score }) => (
        <button className="tag-source" key={path} title={path} onClick={() => onSelectNote(path)} type="button">
          <FileText size={14} />
          <span className="tag-source-name">{title}<small>{path}</small></span>
          {score !== undefined && <span className="tag-source-score">{t("相对贡献")} <b>{Math.round(score * 100)}</b></span>}
        </button>
      ))}
      {limit < articles.length && (
        <button className="tag-list-more" type="button" onClick={() => setLimit(limit + 20)}>
          {t("显示更多")} ({articles.length - limit})
        </button>
      )}
    </div>
  );
}

function TagSearch({ label, value, onQuery }: { label: string; value: string; onQuery(value: string): void }) {
  return (
    <label className="tag-list-search">
      <Search size={14} />
      <input aria-label={label} placeholder={label} type="search" value={value} onChange={(event) => onQuery(event.target.value)} />
    </label>
  );
}

function UntaggedNotes({ index, onSelectNote }: Pick<TagKnowledgeMapProps, "index" | "onSelectNote">) {
  const { t } = useLocalization();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const notes = index.notes.filter((note) => matchesArticle(note, needle));
  return (
    <div className="tag-untagged-notes">
      <TagSearch label={t("搜索笔记")} value={query} onQuery={setQuery} />
      <div className="tag-list-results" key={needle}>
        {notes.length ? <ArticleButtons articles={notes} pageSize={20} onSelectNote={onSelectNote} /> : <p role="status">{t("没有匹配结果")}</p>}
      </div>
    </div>
  );
}

function TagRelationshipList({ index, model, roles, domain, query, unavailable, onQuery, onSelectTag, onSelectNote, onCitation, progress }: {
  progress: TagProgress;
  onCitation?: TagKnowledgeMapProps["onCitation"];
  index: VaultIndex;
  model: TagKnowledgeModel;
  roles: KnowledgeRoleModel;
  domain: KnowledgeViewDomain;
  query: string;
  unavailable: boolean;
  onQuery(value: string): void;
  onSelectTag(id: string): void;
  onSelectNote(path: string): void;
}) {
  const { t, runtime } = useLocalization();
  const [limit, setLimit] = useState(20);
  const rows = useMemo(() => tagRelationshipRows(model, roles, domain), [model, roles, domain]);
  const tagsOnly = query.trim().startsWith("#");
  const needle = query.trim().replace(/^#/, "").toLowerCase();
  const untagged = tagsOnly ? [] : model.untaggedPaths.flatMap((path) => {
    const note = index.noteByPath.get(path.toLowerCase());
    return note && matchesArticle(note, needle) ? [note] : [];
  });
  const matches = rows.flatMap((row) => {
    if (row.node.id.includes(needle)) return [row];
    if (tagsOnly) return [];
    if (row.node.dominantSource.toLowerCase().includes(needle)) return [row];
    const articles = row.articles.filter((article) => matchesArticle(article, needle));
    return articles.length ? [{ ...row, articles }] : [];
  });

  return (
    <div className="tag-list-body">
      <div className="tag-list-filter">
        <TagSearch label={t("搜索标签或来源文章")} value={query} onQuery={onQuery} />
        <span>{t("关系列表")} · {matches.length} / {rows.length}</span>
        {unavailable && <span role="status">{t("三维图谱不可用")}</span>}
      </div>
      <div className="tag-list-results" key={`${domain}:${needle}`}>
        {matches.length === 0 && !untagged.length && <p role="status">{t("没有匹配结果")}</p>}
        {untagged.length > 0 && (
          <details className="tag-unclassified" open={Boolean(needle)}>
            <summary>{t("待分类")} · {t("未加标签的文章")} ({untagged.length})</summary>
            <ArticleButtons articles={untagged} onSelectNote={onSelectNote} />
          </details>
        )}
        {matches.slice(0, limit).map(({ node, articles, links }) => (
          <article className="tag-list-row" key={node.id}>
            <div>
              <button className="tag-list-tag" title={t("知识根系")} onClick={() => onSelectTag(node.id)} type="button">
                <i style={{ backgroundColor: `#${TAG_COLORS[node.kind].toString(16)}` }} />
                {node.label}
              </button>
              <div className="tag-list-meta">
                <StatusLabel status={progress.get(node.id)} />{" · "}
                {t(tagKindLabel(node.kind))} · {node.dominantSource === "根目录" ? t("根目录") : node.dominantSource} · {runtime(`${node.documentPaths.length} 篇`)}
                {" · "}{domain === "application" ? t("应用") : t("领域影响")} {Math.round((domain === "application" ? node.application : node.weight) * 100)}
              </div>
              <TagConnections {...{ index, node, links, model, onQuery, onSelectNote, onCitation }} />
            </div>
            <ArticleButtons articles={articles} onSelectNote={onSelectNote} />
          </article>
        ))}
        {matches.length > limit && (
          <button className="tag-list-more" type="button" onClick={() => setLimit(limit + 20)}>
            {t("显示更多")} ({matches.length - limit})
          </button>
        )}
      </div>
    </div>
  );
}

function TagConnections({ index, node, links, model, onQuery, onSelectNote, onCitation, explore }: {
  index: VaultIndex;
  model: TagKnowledgeModel;
  node: TagKnowledgeNode;
  links: ReturnType<typeof tagRelationshipRows>[number]["links"];
  onQuery?(value: string): void;
  explore?: { progress: TagProgress; suggestion?: string; follow(id: string): void };
  onSelectNote(path: string): void;
  onCitation?: TagKnowledgeMapProps["onCitation"];
}) {
  const { t, locale } = useLocalization();
  const en = locale === "en";
  const [limit, setLimit] = useState(3);
  const [active, setActive] = useState("");
  const [count, setCount] = useState(5);
  const evidence = useMemo(() => {
    if (!active) return [];
    const other = model.nodes.find((item) => item.id === normalizeTagKey(active));
    return other ? tagEvidence(index, node, other) : [];
  }, [active, index, node, model]);
  return (
    <div className="tag-list-links">
      {links.slice(0, limit).map(({ label, explicitCount, evidenceCount }) => {
        const title = t("查看关系依据：{pair}", { pair: node.label + " · " + label });
        const id = normalizeTagKey(label);
        const suggested = explore?.suggestion === label;
        return (
          <div className="tag-link-pair" key={label}>
            <button title={explore ? t("知识根系") : t("筛选此标签")} type="button"
              onClick={() => explore ? explore.follow(id) : onQuery?.(`#${label}`)}>
              {explore && (suggested ? <><Sparkles size={14} />{en ? "Explore next" : "下一站"}</> : <ArrowUpRight size={14} />)}
              #{label} <span>{[
                explicitCount && t("原文双链") + " " + explicitCount,
                evidenceCount > explicitCount && t("同篇共现") + " " + (evidenceCount - explicitCount)
              ].filter(Boolean).join(" · ")}</span>
              {explore && <StatusLabel status={explore.progress.get(id)} />}
            </button>
            <button aria-label={title} title={title} aria-expanded={active === label} type="button"
              onClick={() => { setActive(active === label ? "" : label); setCount(5); }}>
              <TextSearch size={14} />
            </button>
          </div>
        );
      })}
      {links.length > limit && <button type="button" onClick={() => setLimit(limit + 12)}>{t("更多关系")} ({links.length - limit})</button>}
      {evidence.length > 0 && (
        <section className="tag-evidence" aria-label={t("关系依据")}>
          <strong>{node.label} · {active}</strong>
          {evidence.slice(0, count).map(({ path, target, line, excerpt }) => (
            <button type="button" key={JSON.stringify([path, target])} onClick={() =>
              line && onCitation ? onCitation(path, undefined, line) : onSelectNote(path)}>
              <span>{target ? path + ":" + line + " → " + target : t("同篇共现")}</span>
              <b>{excerpt ?? path}</b>
            </button>
          ))}
          {evidence.length > count && <button type="button" onClick={() => setCount(count + 12)}>{t("显示更多")} ({evidence.length - count})</button>}
        </section>
      )}
    </div>
  );
}

function TagHoverInsight({ node, status }: { node: TagKnowledgeNode; status: TagStatus }) {
  const { runtime, t } = useLocalization();
  return (
    <aside className="tag-knowledge-insight hover" data-tag-overlay>
      <span>{t(tagKindLabel(node.kind))} · <StatusLabel status={status} /></span>
      <strong>{node.label}</strong>
      <small>{runtime(`${node.documentPaths.length} 篇`)} · {node.dominantSource === "根目录" ? t("根目录") : node.dominantSource}</small>
    </aside>
  );
}

function domainHeading(domain: KnowledgeViewDomain): string {
  return ({
    classification: "知识分类",
    context: "知识脉络",
    application: "应用视角",
    source: "来源分布"
  } as Record<KnowledgeViewDomain, string>)[domain];
}

function tagKindLabel(kind: KnowledgeTagKind): string {
  return ({ concept: "概念", method: "方法", entity: "对象", evidence: "证据" } as Record<KnowledgeTagKind, string>)[kind];
}

function drawTagMinimap(
  canvas: HTMLCanvasElement,
  nodes: Map<string, VisualNode>,
  relations: VisualRelation[],
  target: THREE.Vector3,
  theme: AppTheme
) {
  const width = Math.max(1, Math.round(canvas.clientWidth));
  const height = Math.max(1, Math.round(canvas.clientHeight));
  const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.fillStyle = theme === "light" ? "rgba(248, 248, 251, 0.96)" : "rgba(25, 25, 28, 0.92)";
  context.fillRect(0, 0, width, height);

  const positions = [...nodes.values()].map((node) => node.root.position);
  if (positions.length === 0) return;
  const minX = Math.min(...positions.map((position) => position.x));
  const maxX = Math.max(...positions.map((position) => position.x));
  const minY = Math.min(...positions.map((position) => position.y));
  const maxY = Math.max(...positions.map((position) => position.y));
  const padding = 8;
  const scaleX = (width - padding * 2) / Math.max(maxX - minX, 1);
  const scaleY = (height - padding * 2) / Math.max(maxY - minY, 1);
  const scale = Math.min(scaleX, scaleY);
  const offsetX = (width - (maxX - minX) * scale) / 2;
  const offsetY = (height - (maxY - minY) * scale) / 2;
  const point = (position: THREE.Vector3) => ({
    x: offsetX + (position.x - minX) * scale,
    y: height - (offsetY + (position.y - minY) * scale)
  });

  context.strokeStyle = theme === "light" ? "rgba(92, 86, 104, 0.2)" : "rgba(122, 117, 132, 0.22)";
  context.lineWidth = 0.7;
  for (const relation of relations) {
    const source = nodes.get(relation.source)?.root.position;
    const destination = nodes.get(relation.target)?.root.position;
    if (!source || !destination) continue;
    const from = point(source);
    const to = point(destination);
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  }

  for (const node of nodes.values()) {
    const location = point(node.root.position);
    context.fillStyle = `#${node.tint.toString(16).padStart(6, "0")}`;
    context.beginPath();
    context.arc(location.x, location.y, 2, 0, Math.PI * 2);
    context.fill();
  }

  const center = point(target);
  context.strokeStyle = "rgba(202, 179, 255, 0.9)";
  context.lineWidth = 1;
  context.strokeRect(center.x - 4, center.y - 3, 8, 6);
}

function setVisualNodeScale(node: VisualNode, scale: number) {
  node.root.scale.setScalar(scale);
  node.wash.scale.setScalar(0.78);
  node.rim.scale.setScalar(0.72);
  node.core.scale.setScalar(0.065);
}

function domainPositions(model: TagKnowledgeModel, domain: KnowledgeViewDomain): Map<string, THREE.Vector3> {
  if (domain === "context") return forcePositions(model);
  if (domain === "application") return applicationPositions(model);
  const groupFor = domain === "source" ? (node: TagKnowledgeNode) => node.dominantSource : (node: TagKnowledgeNode) => node.kind;
  return groupedPositions(model.nodes, groupFor);
}

function groupedPositions(nodes: TagKnowledgeNode[], groupFor: (node: TagKnowledgeNode) => string): Map<string, THREE.Vector3> {
  const groups = new Map<string, TagKnowledgeNode[]>();
  for (const node of nodes) groups.set(groupFor(node), [...(groups.get(groupFor(node)) ?? []), node]);
  const centers = sphereDirections(groups.size);
  const radius = mapRadius(nodes.length);
  const result = new Map<string, THREE.Vector3>();
  [...groups.entries()].forEach(([key, group], groupIndex) => {
    const center = centers[groupIndex].clone().multiplyScalar(groups.size === 1 ? 0 : radius * 0.72);
    const local = sphereDirections(group.length, hashString(key));
    const localRadius = Math.max(1.05, Math.sqrt(group.length) * 0.5);
    group.forEach((node, index) => result.set(node.id, center.clone().add(local[index].clone().multiplyScalar(localRadius))));
  });
  return normalizePositions(result, radius * 1.08);
}

function applicationPositions(model: TagKnowledgeModel): Map<string, THREE.Vector3> {
  const radius = mapRadius(model.nodes.length);
  const directions = sphereDirections(model.nodes.length, 23);
  const result = new Map<string, THREE.Vector3>();
  model.nodes.forEach((node, index) => {
    const distance = radius * (0.38 + (1 - node.application) * 0.72);
    const position = directions[index].clone().multiplyScalar(distance);
    position.x += (node.application - 0.5) * radius * 0.62;
    result.set(node.id, position);
  });
  return result;
}

function forcePositions(model: TagKnowledgeModel): Map<string, THREE.Vector3> {
  const radius = mapRadius(model.nodes.length);
  const directions = sphereDirections(model.nodes.length, 41);
  const positions = new Map(model.nodes.map((node, index) => [node.id, directions[index].clone().multiplyScalar(radius * 0.78)]));
  const velocity = new Map(model.nodes.map((node) => [node.id, new THREE.Vector3()]));
  for (let iteration = 0; iteration < 96; iteration += 1) {
    for (let index = 0; index < model.nodes.length; index += 1) {
      const source = model.nodes[index];
      const sourcePosition = positions.get(source.id)!;
      const sourceVelocity = velocity.get(source.id)!;
      for (let targetIndex = index + 1; targetIndex < model.nodes.length; targetIndex += 1) {
        const target = model.nodes[targetIndex];
        const targetPosition = positions.get(target.id)!;
        const delta = sourcePosition.clone().sub(targetPosition);
        const distanceSq = Math.max(0.2, delta.lengthSq());
        const force = delta.normalize().multiplyScalar(0.13 / distanceSq);
        sourceVelocity.add(force);
        velocity.get(target.id)!.sub(force);
      }
    }
    for (const relation of model.relations) {
      const source = positions.get(relation.source);
      const target = positions.get(relation.target);
      if (!source || !target) continue;
      const delta = target.clone().sub(source);
      const force = delta.multiplyScalar((0.00055 + relation.strength * 0.00135) * Math.max(0.18, delta.length() - 2.2));
      velocity.get(relation.source)!.add(force);
      velocity.get(relation.target)!.sub(force);
    }
    for (const node of model.nodes) {
      const current = positions.get(node.id)!;
      const nextVelocity = velocity.get(node.id)!.multiplyScalar(0.79);
      current.add(nextVelocity).multiplyScalar(0.999);
    }
  }
  return normalizePositionsByAxis(positions, radius * 0.82);
}

function normalizePositions(positions: Map<string, THREE.Vector3>, radius: number): Map<string, THREE.Vector3> {
  const center = new THREE.Vector3();
  for (const position of positions.values()) center.add(position);
  center.multiplyScalar(1 / Math.max(1, positions.size));
  let maxDistance = 1;
  for (const position of positions.values()) {
    position.sub(center);
    maxDistance = Math.max(maxDistance, position.length());
  }
  for (const position of positions.values()) position.multiplyScalar(radius / maxDistance);
  return positions;
}

function normalizePositionsByAxis(positions: Map<string, THREE.Vector3>, axisRadius: number): Map<string, THREE.Vector3> {
  const center = new THREE.Vector3();
  for (const position of positions.values()) center.add(position);
  center.multiplyScalar(1 / Math.max(1, positions.size));
  const extent = new THREE.Vector3(0.001, 0.001, 0.001);
  for (const position of positions.values()) {
    position.sub(center);
    extent.x = Math.max(extent.x, Math.abs(position.x));
    extent.y = Math.max(extent.y, Math.abs(position.y));
    extent.z = Math.max(extent.z, Math.abs(position.z));
  }
  for (const position of positions.values()) {
    position.set(
      (position.x / extent.x) * axisRadius,
      (position.y / extent.y) * axisRadius,
      (position.z / extent.z) * axisRadius
    );
  }
  return positions;
}

function sphereDirections(count: number, seed = 0): THREE.Vector3[] {
  if (count <= 0) return [];
  const points: THREE.Vector3[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let index = 0; index < count; index += 1) {
    const y = count === 1 ? 0 : 1 - ((index + 0.5) / count) * 2;
    const radial = Math.sqrt(Math.max(0, 1 - y * y));
    const angle = (index + seed * 0.017) * goldenAngle + 0.47;
    points.push(new THREE.Vector3(Math.cos(angle) * radial, y, Math.sin(angle) * radial));
  }
  return points;
}

function mapRadius(count: number): number {
  return Math.max(2.8, Math.min(7.8, 2.2 + Math.cbrt(Math.max(1, count)) * 1.15));
}

function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  return hash % 997;
}

function createWashTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 160;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(76, 72, 4, 80, 80, 72);
    gradient.addColorStop(0, "rgba(255,255,255,0.78)");
    gradient.addColorStop(0.38, "rgba(255,255,255,0.47)");
    gradient.addColorStop(0.76, "rgba(255,255,255,0.13)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 160, 160);
  }
  return canvasTexture(canvas);
}

function createRimTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 160;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(80, 80, 48, 80, 80, 72);
    gradient.addColorStop(0, "rgba(255,255,255,0)");
    gradient.addColorStop(0.72, "rgba(255,255,255,0.18)");
    gradient.addColorStop(0.88, "rgba(255,255,255,0.72)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 160, 160);
  }
  return canvasTexture(canvas);
}

function createCoreTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 48;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(22, 19, 1, 24, 24, 20);
    gradient.addColorStop(0, "rgba(255,255,255,0.94)");
    gradient.addColorStop(0.45, "rgba(255,255,255,0.7)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 48, 48);
  }
  return canvasTexture(canvas);
}

function canvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
