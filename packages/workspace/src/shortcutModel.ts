export type ShortcutCategory =
  | "navigation"
  | "notes"
  | "views"
  | "workspace"
  | "agent"
  | "settings";

export const SHORTCUT_STORAGE_KEY = "knowledge-agent.shortcuts.v1";

export const SHORTCUT_COMMANDS = [
  { id: "command-palette", category: "navigation", defaults: ["Ctrl+P"], allowInInput: true },
  { id: "quick-switcher", category: "navigation", defaults: ["Ctrl+O"], allowInInput: true },
  { id: "search", category: "navigation", defaults: ["Ctrl+Shift+F"], allowInInput: true },
  { id: "navigate-back", category: "navigation", defaults: ["Alt+ArrowLeft"], allowInInput: true },
  { id: "navigate-forward", category: "navigation", defaults: ["Alt+ArrowRight"], allowInInput: true },
  { id: "previous-tab", category: "navigation", defaults: ["Ctrl+PageUp"], allowInInput: true },
  { id: "next-tab", category: "navigation", defaults: ["Ctrl+PageDown"], allowInInput: true },
  { id: "close-tab", category: "navigation", defaults: ["Ctrl+W"], allowInInput: true },
  { id: "focus-editor", category: "navigation", defaults: ["Ctrl+Alt+E"], allowInInput: true },
  { id: "focus-agent", category: "navigation", defaults: ["Ctrl+Alt+A"], allowInInput: true },
  { id: "new-note", category: "notes", defaults: ["Ctrl+N"], allowInInput: true },
  { id: "save", category: "notes", defaults: ["Ctrl+S"], allowInInput: true },
  { id: "unique-note", category: "notes", defaults: ["Ctrl+Shift+N"], allowInInput: true },
  { id: "daily-note", category: "notes", defaults: ["Ctrl+Shift+D"], allowInInput: true },
  { id: "insert-template", category: "notes", defaults: ["Ctrl+Shift+T"], allowInInput: true },
  { id: "random-note", category: "notes", defaults: ["Ctrl+Shift+R"], allowInInput: true },
  { id: "split-note", category: "notes", defaults: [], allowInInput: true },
  { id: "merge-note", category: "notes", defaults: [], allowInInput: true },
  { id: "toggle-editor", category: "notes", defaults: ["Ctrl+E"], allowInInput: true },
  { id: "graph", category: "views", defaults: ["Ctrl+G"], allowInInput: true },
  { id: "canvas", category: "views", defaults: ["Ctrl+Shift+C"], allowInInput: true },
  { id: "bases", category: "views", defaults: ["Ctrl+Shift+B"], allowInInput: true },
  { id: "inbox", category: "views", defaults: ["Ctrl+Alt+I"], allowInInput: true },
  { id: "agenda", category: "views", defaults: ["Ctrl+Alt+D"], allowInInput: true },
  { id: "slides", category: "views", defaults: [], allowInInput: true },
  { id: "explorer", category: "views", defaults: ["Ctrl+Shift+E"], allowInInput: true },
  { id: "trash", category: "views", defaults: ["Ctrl+Shift+Backspace"], allowInInput: true },
  { id: "storage", category: "workspace", defaults: ["Ctrl+Alt+O"], allowInInput: true },
  { id: "toggle-left", category: "workspace", defaults: ["Ctrl+Shift+L"], allowInInput: true },
  { id: "toggle-agent", category: "workspace", defaults: ["Ctrl+Shift+A"], allowInInput: true },
  { id: "workspaces", category: "workspace", defaults: [], allowInInput: true },
  { id: "workflow-settings", category: "workspace", defaults: [], allowInInput: true },
  { id: "format-converter", category: "workspace", defaults: [], allowInInput: true },
  { id: "new-agent-session", category: "agent", defaults: ["Ctrl+Alt+N"], allowInInput: true },
  { id: "reset-agent-session", category: "agent", defaults: ["Ctrl+Alt+R"], allowInInput: true },
  { id: "upload-agent-context", category: "agent", defaults: ["Ctrl+Alt+U"], allowInInput: true },
  { id: "toggle-theme", category: "settings", defaults: ["Ctrl+Alt+T"], allowInInput: true },
  { id: "toggle-language", category: "settings", defaults: [], allowInInput: true },
  { id: "shortcut-settings", category: "settings", defaults: ["Ctrl+Alt+K"], allowInInput: true },
  { id: "settings", category: "settings", defaults: ["Ctrl+,"], allowInInput: true }
] as const satisfies readonly ShortcutCommandDefinition[];

export type ShortcutCommandId = (typeof SHORTCUT_COMMANDS)[number]["id"];
export type ShortcutOverrides = Partial<Record<ShortcutCommandId, string[]>>;
export type ResolvedShortcutMap = Record<ShortcutCommandId, string[]>;

export interface ShortcutCommandDefinition {
  id: string;
  category: ShortcutCategory;
  defaults: readonly string[];
  allowInInput?: boolean;
}

export interface ShortcutKeyboardEvent {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  nativeEvent?: { isComposing: boolean };
  getModifierState?(key: "AltGraph"): boolean;
}

type ShortcutModifier = "Ctrl" | "Alt" | "Shift" | "Meta";

const MODIFIER_ORDER: ShortcutModifier[] = ["Ctrl", "Alt", "Shift", "Meta"];
const IGNORED_KEYS = new Set([
  "altgraph", "capslock", "fn", "fnlock", "numlock", "scrolllock", "os", "super",
  "dead", "process", "unidentified"
]);
const NAMED_KEYS = new Map([
  "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowUp", "Backspace", "Delete", "End", "Enter",
  "Escape", "Home", "Insert", "PageDown", "PageUp", "Plus", "Space", "Tab"
].map((name) => [name.toLowerCase(), name]));

export function shortcutFromKeyboardEvent(event: ShortcutKeyboardEvent): string | null {
  if (!event.key || event.isComposing || event.nativeEvent?.isComposing || event.getModifierState?.("AltGraph")) return null;
  const key = canonicalKey(event.key);
  if (!key) return null;
  const modifiers = [
    event.ctrlKey ? "Ctrl" : "",
    event.altKey ? "Alt" : "",
    event.shiftKey ? "Shift" : "",
    event.metaKey ? "Meta" : ""
  ].filter(Boolean);
  return [...modifiers, key].join("+");
}

export function normalizeShortcut(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // A trailing literal plus (Ctrl++) is the key, not another separator.
  const parts = value.trim().replace(/(^|\+\s*)\+$/, "$1Plus").split("+");
  const key = canonicalKey(parts.pop()!);
  const modifiers = parts.map(canonicalModifier);
  if (!key || modifiers.includes(null)) return null;
  const prefix = MODIFIER_ORDER.filter((modifier) => modifiers.includes(modifier));
  return [...prefix, key].join("+");
}

export function isAssignableShortcut(shortcut: string): boolean {
  return isAssignableBinding(normalizeShortcut(shortcut));
}

function isAssignableBinding(normalized: string | null): normalized is string {
  if (!normalized) return false;
  const parts = normalized.split("+");
  return parts.some((part) => part === "Ctrl" || part === "Alt" || part === "Meta")
    || /^F(?:[1-9]|1[0-2])$/.test(parts[parts.length - 1]);
}

export function normalizeShortcutOverrides(value: unknown): ShortcutOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const validIds = new Set<string>(SHORTCUT_COMMANDS.map((command) => command.id));
  const overrides: ShortcutOverrides = {};
  for (const [id, rawShortcuts] of Object.entries(source)) {
    if (!validIds.has(id) || !Array.isArray(rawShortcuts)) continue;
    const shortcuts = [...new Set(rawShortcuts.map(normalizeShortcut).filter(isAssignableBinding))];
    overrides[id as ShortcutCommandId] = shortcuts;
  }
  return overrides;
}

export function resolveShortcutMap(overrides: ShortcutOverrides = {}): ResolvedShortcutMap {
  const normalized = normalizeShortcutOverrides(overrides);
  // Reserve explicit bindings before restoring defaults. Break stale duplicate overrides in dispatch order.
  const owners = new Map<string, ShortcutCommandId>();
  for (const { id } of SHORTCUT_COMMANDS) {
    for (const key of normalized[id] ?? []) {
      if (!owners.has(key)) owners.set(key, id);
    }
  }
  return Object.fromEntries(
    SHORTCUT_COMMANDS.map(({ id, defaults }) => [
      id,
      (normalized[id] ?? defaults).filter((key) => !owners.has(key) || owners.get(key) === id)
    ])
  ) as ResolvedShortcutMap;
}

export function shortcutCommandFor(
  shortcut: string,
  shortcuts: ResolvedShortcutMap
): ShortcutCommandId | null {
  const normalized = normalizeShortcut(shortcut);
  if (!normalized) return null;
  return SHORTCUT_COMMANDS.find((command) => shortcuts[command.id].includes(normalized))?.id ?? null;
}

export function shortcutConflict(
  shortcut: string,
  commandId: ShortcutCommandId,
  shortcuts: ResolvedShortcutMap
): ShortcutCommandId | null {
  const normalized = normalizeShortcut(shortcut);
  if (!normalized) return null;
  return SHORTCUT_COMMANDS.find(
    (command) => command.id !== commandId && shortcuts[command.id].includes(normalized)
  )?.id ?? null;
}

export function shortcutDefinition(commandId: ShortcutCommandId) {
  return SHORTCUT_COMMANDS.find((command) => command.id === commandId)!;
}

function canonicalModifier(value: string): ShortcutModifier | null {
  const normalized = value.trim().toLowerCase();
  if (normalized === "ctrl" || normalized === "control") return "Ctrl";
  if (normalized === "alt" || normalized === "option") return "Alt";
  if (normalized === "shift") return "Shift";
  if (normalized === "meta" || normalized === "cmd" || normalized === "command") return "Meta";
  return null;
}

function canonicalKey(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return value === " " ? "Space" : "";
  if (trimmed === "+") return "Plus";
  if (trimmed.length === 1) return /[a-z]/i.test(trimmed) ? trimmed.toUpperCase() : trimmed;
  const key = trimmed.toLowerCase();
  if (canonicalModifier(key) || IGNORED_KEYS.has(key)) return "";
  if (/^f(?:[1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase();
  return NAMED_KEYS.get(key) ?? trimmed[0].toUpperCase() + trimmed.slice(1);
}
