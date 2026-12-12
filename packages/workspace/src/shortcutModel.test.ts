import { describe, expect, it } from "vitest";
import {
  isAssignableShortcut,
  normalizeShortcut,
  normalizeShortcutOverrides,
  resolveShortcutMap,
  shortcutCommandFor,
  shortcutConflict,
  shortcutFromKeyboardEvent,
  SHORTCUT_COMMANDS
} from "./shortcutModel";

describe("shortcut model", () => {
  it("creates a stable modifier order from keyboard events", () => {
    expect(shortcutFromKeyboardEvent({
      key: "f",
      ctrlKey: true,
      altKey: false,
      shiftKey: true,
      metaKey: false
    })).toBe("Ctrl+Shift+F");
    expect(shortcutFromKeyboardEvent({
      key: "ArrowLeft",
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
      metaKey: false
    })).toBe("Alt+ArrowLeft");
  });

  it("normalizes persisted shortcuts and rejects typing-only bindings", () => {
    expect(normalizeShortcut("shift+ctrl+f")).toBe("Ctrl+Shift+F");
    expect(isAssignableShortcut("Ctrl+K")).toBe(true);
    expect(isAssignableShortcut("F6")).toBe(true);
    expect(isAssignableShortcut("K")).toBe(false);
  });

  it("round-trips punctuation and space through recording, persistence and conflict checks", () => {
    for (const key of ["+", " ", ",", "=", "/", "?"]) {
      const recorded = shortcutFromKeyboardEvent({ key, ctrlKey: true, shiftKey: true, altKey: false, metaKey: false });
      expect(recorded).toBeTruthy();
      expect(normalizeShortcut(recorded), key).toBe(recorded);
      expect(isAssignableShortcut(recorded!), key).toBe(true);
      const map = resolveShortcutMap(normalizeShortcutOverrides({ graph: [recorded] }));
      expect(shortcutCommandFor(recorded!, map)).toBe("graph");
      expect(shortcutConflict(recorded!, "canvas", map)).toBe("graph");
      expect(shortcutConflict(recorded!, "graph", map)).toBeNull();
    }
    expect(normalizeShortcut("Ctrl++")).toBe(normalizeShortcut("control+Plus"));
    expect(normalizeShortcut("Ctrl++")).not.toBe(normalizeShortcut("Ctrl+="));
  });

  it("detects named key and modifier aliases when resolving conflicts", () => {
    const map = resolveShortcutMap({ graph: ["cmd+option+pageup", "Alt+Meta+PageUp"] });
    expect(map.graph).toEqual(["Alt+Meta+PageUp"]);
    expect(shortcutConflict("Meta+Alt+PageUp", "canvas", map)).toBe("graph");
    expect(shortcutConflict("option+arrowleft", "graph", map)).toBe("navigate-back");
    expect(shortcutCommandFor("control+pagedown", map)).toBe("next-tab");
  });

  it("does not let a restored default silently take back a reassigned shortcut", () => {
    const reassigned = resolveShortcutMap({ "command-palette": [], graph: ["Ctrl+P"] });
    expect(shortcutCommandFor("Ctrl+P", reassigned)).toBe("graph");
    const restored = resolveShortcutMap({ graph: ["Ctrl+P"] });
    expect(shortcutCommandFor("Ctrl+P", restored)).toBe("graph");
    expect(restored["command-palette"]).toEqual([]);
    expect(shortcutConflict("Ctrl+P", "command-palette", restored)).toBe("graph");
    expect(resolveShortcutMap()["command-palette"]).toEqual(["Ctrl+P"]);
  });

  it("never dispatches typing-only bindings or malformed modifier sequences", () => {
    for (const key of ["Shift+A", "Shift+?", "Shift+Space", "Ctrl+Ctrl", "Alt+cmd", "Ctrl+", "bad+Ctrl+P", "Alt++G"]) {
      expect(isAssignableShortcut(key), key).toBe(false);
    }
    expect(isAssignableShortcut("Shift+F12")).toBe(true);
    const map = resolveShortcutMap(normalizeShortcutOverrides({ graph: ["A", "Shift+A", "Ctrl+K"] }));
    expect(map.graph).toEqual(["Ctrl+K"]);
    expect(shortcutCommandFor("Shift+A", map)).toBeNull();
    expect(shortcutCommandFor("bad+Ctrl+P", map)).toBeNull();
  });

  it("ignores modifier and input-method events during recording", () => {
    const event = { key: "k", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
    for (const key of ["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "Dead", "Process", "Unidentified"]) {
      expect(shortcutFromKeyboardEvent({ ...event, key }), key).toBeNull();
    }
    expect(shortcutFromKeyboardEvent({ ...event, isComposing: true })).toBeNull();
    expect(shortcutFromKeyboardEvent({ ...event, nativeEvent: { isComposing: true } })).toBeNull();
    expect(shortcutFromKeyboardEvent({ ...event, getModifierState: (key) => key === "AltGraph" })).toBeNull();
  });

  it("keeps defaults, honors disabled overrides, and finds conflicts", () => {
    const shortcuts = resolveShortcutMap(normalizeShortcutOverrides({
      "new-note": [],
      graph: ["Ctrl+Alt+G"]
    }));

    expect(shortcuts["new-note"]).toEqual([]);
    expect(shortcuts.graph).toEqual(["Ctrl+Alt+G"]);
    expect(shortcuts.settings).toEqual(["Ctrl+,"]);
    expect(shortcutCommandFor("Ctrl+Alt+G", shortcuts)).toBe("graph");
    expect(shortcutConflict("Ctrl+Alt+G", "canvas", shortcuts)).toBe("graph");
  });

  it("ships a conflict-free keyboard-first default set", () => {
    const defaults = SHORTCUT_COMMANDS.flatMap((command) => command.defaults);

    expect(new Set(defaults).size).toBe(defaults.length);
    expect(resolveShortcutMap()["command-palette"]).toEqual(["Ctrl+P"]);
    expect(resolveShortcutMap()["quick-switcher"]).toEqual(["Ctrl+O"]);
    expect(resolveShortcutMap()["settings"]).toEqual(["Ctrl+,"]);
    expect(resolveShortcutMap()["next-tab"]).toEqual(["Ctrl+PageDown"]);
  });
});
