import {
  memo, useId, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type RefObject
} from "react";
import { articleProfileFromNote, type ParsedNote } from "@knowledge-agent/core";
import { useLocalization } from "./localization";
import "./fileTree.css";

export interface FileTreeProps {
  notes: ParsedNote[];
  currentPath: string;
  onSelect(path: string): void;
  onFolderContextMenu?(folder: FileTreeFolder, event: ReactMouseEvent<HTMLElement>): void;
  onNoteContextMenu?(note: ParsedNote, event: ReactMouseEvent<HTMLElement>): void;
}

export interface FileTreeFolder {
  name: string;
  path: string;
  folders: FileTreeFolder[];
  notes: ParsedNote[];
  noteCount: number;
}

export interface FileTreeRoot {
  folders: FileTreeFolder[];
  notes: ParsedNote[];
  noteCount: number;
}

interface MutableFolder {
  name: string;
  path: string;
  folders: Map<string, MutableFolder>;
  notes: ParsedNote[];
}

export function FileTree(props: FileTreeProps) {
  const tree = useMemo(() => buildFileTree(props.notes), [props.notes]);
  // Workspace callbacks change on each keystroke. Keep events current without invalidating the rows.
  const callbacks = useRef(props);
  useLayoutEffect(() => { callbacks.current = props; });
  return <TreeView tree={tree} currentPath={props.currentPath} callbacks={callbacks} />;
}

interface TreeViewProps {
  tree: FileTreeRoot;
  currentPath: string;
  callbacks: RefObject<FileTreeProps>;
}

const TreeView = memo(function TreeView({ tree, currentPath, callbacks }: TreeViewProps) {
  const { t } = useLocalization();
  const [collapsedFolders, setCollapsedFolders] = useState(() => new Set<string>());
  const container = useRef<HTMLDivElement>(null);
  const tabStop = useRef<HTMLButtonElement | null>(null);
  const revealed = useRef<HTMLButtonElement | null>(null);
  const prefix = useId();

  function setTabStop(row: HTMLButtonElement | null) {
    if (tabStop.current === row) return;
    if (tabStop.current) tabStop.current.tabIndex = -1;
    if (row) row.tabIndex = 0;
    tabStop.current = row;
  }

  useLayoutEffect(() => {
    const root = container.current!;
    const selected = root.querySelector<HTMLButtonElement>(".tree-note.active");
    // Only reveal a new selection (including a filtered-out note returning), not a manual fold.
    if (selected && selected !== revealed.current) {
      const ancestors = ancestorFolderPaths(currentPath);
      if (ancestors.some((path) => collapsedFolders.has(path))) {
        const next = new Set(collapsedFolders);
        for (const ancestor of ancestors) next.delete(ancestor);
        setCollapsedFolders(next);
        return;
      }
      setTabStop(selected);
      // A collapsed sidebar has no layout yet. Observe only until it can reveal this selection.
      if (!revealRow(root, selected) && typeof ResizeObserver !== "undefined") {
        revealed.current = null;
        const observer = new ResizeObserver(() => {
          if (!revealRow(root, selected)) return;
          revealed.current = selected;
          observer.disconnect();
        });
        observer.observe(root);
        return () => observer.disconnect();
      }
    } else if (!root.contains(tabStop.current)) {
      setTabStop(root.querySelector("button"));
    }
    revealed.current = selected;
  }, [tree, currentPath, collapsedFolders]);

  function toggleFolder(path: string) {
    setCollapsedFolders((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }

  function renderFolder(folder: FileTreeFolder, depth: number) {
    const collapsed = collapsedFolders.has(folder.path);
    const groupId = `${prefix}-${encodeURIComponent(folder.path)}`;
    return (
      <section className="tree-folder" key={folder.path} role="none">
        <button
          aria-expanded={!collapsed}
          aria-level={depth + 1}
          aria-label={t("{folder}，{count} 篇笔记", { folder: folder.name, count: folder.noteCount })}
          aria-owns={groupId}
          className={`tree-folder-row ${folderWeightClass(folder, depth)}`}
          onContextMenu={(event) => callbacks.current.onFolderContextMenu?.(folder, event)}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            toggleFolder(folder.path);
          }}
          role="treeitem"
          style={treeDepthStyle(depth)}
          tabIndex={-1}
          title={folder.path}
          type="button"
        >
          <span className="tree-folder-caret" aria-hidden="true" />
          <span className="tree-folder-name">{folder.name}</span>
          <small>{folder.noteCount}</small>
        </button>
        <div
          aria-hidden={collapsed}
          className={collapsed ? "tree-folder-children-wrap collapsed" : "tree-folder-children-wrap expanded"}
          id={groupId}
          inert={collapsed}
          role="group"
          style={treeDepthStyle(depth)}
        >
          <div className="tree-folder-children">
            {folder.folders.map((child) => renderFolder(child, depth + 1))}
            {renderNotes(folder.notes, depth + 1)}
          </div>
        </div>
      </section>
    );
  }

  function renderNotes(notes: ParsedNote[], depth: number) {
    // Siblings are already sorted by title. No separate full-tree lookup is needed.
    return notes.map((note, i) => {
      const duplicate = notes[i - 1]?.title === note.title || notes[i + 1]?.title === note.title;
      return <NoteRow key={note.path} note={note} depth={depth} active={note.path === currentPath}
        duplicate={duplicate} callbacks={callbacks} />;
    });
  }

  return (
    <div
      aria-label={t("知识库文件")}
      className="file-tree"
      onFocus={(event) => {
        if (event.target instanceof HTMLButtonElement) setTabStop(event.target);
      }}
      onKeyDown={handleTreeKey}
      onTransitionEnd={(event) => {
        const row = tabStop.current;
        if (row && event.target instanceof HTMLElement && event.target.matches(".tree-folder-children-wrap.expanded")
          && event.target.contains(row)) {
          revealRow(event.currentTarget, row);
        }
      }}
      ref={container}
      role="tree"
    >
      {tree.folders.map((folder) => renderFolder(folder, 0))}
      {renderNotes(tree.notes, 0)}
    </div>
  );
});

interface NoteRowProps {
  note: ParsedNote;
  depth: number;
  active: boolean;
  duplicate: boolean;
  callbacks: RefObject<FileTreeProps>;
}

const NoteRow = memo(function NoteRow({ note, depth, active, duplicate, callbacks }: NoteRowProps) {
  const profile = articleProfileFromNote(note);
  const classification = [profile.documentType, profile.category].filter(Boolean).join(" · ");
  const secondary = [duplicate ? note.path.split("/").at(-1) : "",
    classification || (note.tags.length ? "#" + note.tags[0] : "")].filter(Boolean).join(" · ");
  const title = note.path.includes(note.title) ? "" : note.title;
  return (
    <button
      aria-current={active ? "page" : undefined}
      aria-level={depth + 1}
      aria-selected={active}
      className={`${active ? "tree-note active" : "tree-note"} ${noteWeightClass(depth)}`}
      onContextMenu={(event) => callbacks.current.onNoteContextMenu?.(note, event)}
      onClick={() => callbacks.current.onSelect(note.path)}
      role="treeitem"
      style={treeDepthStyle(depth)}
      tabIndex={-1}
      title={[title, note.path, profile.summary].filter(Boolean).join("\n")}
      type="button"
    >
      <span>{note.title}</span>
      {secondary ? <small>{secondary}</small> : null}
    </button>
  );
});

function revealRow(root: HTMLElement, row: HTMLElement) {
  const bounds = root.getBoundingClientRect();
  if (!bounds.height) return false;
  const item = row.getBoundingClientRect();
  if (item.top < bounds.top) root.scrollTop += item.top - bounds.top;
  else if (item.bottom > bounds.bottom) root.scrollTop += item.bottom - bounds.bottom;
  return true;
}

function handleTreeKey(event: KeyboardEvent<HTMLDivElement>) {
  const row = event.target;
  if (!(row instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
  const root = event.currentTarget;
  // Walk only the requested neighbors, pruning whole collapsed branches.
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, (node) => {
    if (node instanceof HTMLButtonElement) return NodeFilter.FILTER_ACCEPT;
    return (node as Element).hasAttribute("inert") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  });
  const expanded = row.getAttribute("aria-expanded");
  let next: Node | null = null;
  switch (event.key) {
    case "Home": next = walker.firstChild(); break;
    case "End": next = walker.lastChild(); break;
    case "ArrowDown":
    case "ArrowUp":
      walker.currentNode = row;
      next = event.key === "ArrowDown" ? walker.nextNode() : walker.previousNode();
      break;
    case "ArrowLeft":
      if (expanded === "true") row.click();
      else next = row.closest(".tree-folder-children-wrap")?.previousElementSibling ?? null;
      break;
    case "ArrowRight":
      if (expanded === "false") row.click();
      else if (expanded === "true") {
        walker.currentNode = row;
        next = walker.nextNode();
      }
      break;
    case "Enter":
    case " ":
      if (!event.repeat) row.click();
      break;
    default: return;
  }
  event.preventDefault();
  if (next instanceof HTMLButtonElement) {
    next.focus({ preventScroll: true });
    revealRow(root, next);
  }
}

const nameCollator = new Intl.Collator("zh-Hans-CN", { numeric: true });

export function buildFileTree(notes: ParsedNote[]): FileTreeRoot {
  const root: MutableFolder = {
    name: "",
    path: "",
    folders: new Map(),
    notes: []
  };

  for (const note of notes) {
    const parts = note.path.split("/").filter(Boolean);
    const fileName = parts.at(-1);
    if (!fileName) continue;
    const folderParts = parts.slice(0, -1);
    let current = root;

    for (const folderName of folderParts) {
      let folder = current.folders.get(folderName);
      if (!folder) {
        const folderPath = current.path ? `${current.path}/${folderName}` : folderName;
        folder = { name: folderName, path: folderPath, folders: new Map(), notes: [] };
        current.folders.set(folderName, folder);
      }
      current = folder;
    }

    current.notes.push(note);
  }

  return freezeFolder(root);
}

export function ancestorFolderPaths(path: string): string[] {
  const parts = path.split("/").filter(Boolean).slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

function freezeFolder(folder: MutableFolder): FileTreeRoot {
  const folders = [...folder.folders.values()]
    .map((child) => ({ name: child.name, path: child.path, ...freezeFolder(child) }))
    .sort((left, right) => nameCollator.compare(left.name, right.name));
  const notes = folder.notes.sort(compareNotes);
  return {
    folders,
    notes,
    noteCount: notes.length + folders.reduce((sum, child) => sum + child.noteCount, 0)
  };
}

function treeDepthStyle(depth: number): CSSProperties {
  return { "--tree-depth": depth } as CSSProperties;
}

function folderWeightClass(folder: FileTreeFolder, depth: number): string {
  if (depth === 0 || folder.noteCount >= 8) return "tree-node-weight-large";
  if (folder.noteCount >= 3) return "tree-node-weight-medium";
  return "tree-node-weight-small";
}

function noteWeightClass(depth: number): string {
  if (depth === 0) return "tree-note-weight-root";
  if (depth >= 3) return "tree-note-weight-small";
  return "tree-note-weight-regular";
}

function compareNotes(left: ParsedNote, right: ParsedNote) {
  return nameCollator.compare(left.title, right.title) || left.path.localeCompare(right.path);
}
