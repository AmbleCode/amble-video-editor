import { useCallback, useEffect, useRef } from "react";
import {
  activeElement,
  browserWindow,
  containsNode,
  listenWindow,
  readTarget,
  type DomKeyEvent,
  type DomTargetInfo,
} from "./dom";
import type { EditorApi } from "./state";
import {
  clearRange,
  deleteSelected,
  jumpToEdit,
  nudgeSelected,
  setRangeIn,
  setRangeOut,
  splitAtPlayhead,
  stepFrames,
  stepSeconds,
  toggleLoop,
  toggleMarker,
  toggleShortcuts,
  toggleSnap,
  trimToPlayhead,
  zoomBy,
  zoomToFit,
} from "./timeline/commands";

/**
 * Keyboard shortcut registry and the listener that runs it.
 *
 * A shortcut is a key combination in the form "mod+z" ("mod" is Ctrl or Cmd), "space",
 * "delete", "shift+arrowleft", "alt+x". Letters are lower case; for printable symbols the
 * shift modifier is implied by the character ("?" not "shift+?"). The listener only acts
 * when the editor panel is the active surface (it holds focus or the pointer is over it),
 * never while a text field, select, or slider has focus, and it only swallows the keys it
 * handles, so every other host shortcut keeps working.
 */
export interface ShortcutDefinition {
  id: string;
  keys: readonly string[];
  description: string;
  /** Heading in the help overlay. */
  group?: ShortcutGroup;
  /** Changes the project; ignored while another edit is still being applied. */
  edit?: boolean;
  /** Fires again while the key is held (steps and zoom). */
  repeat?: boolean;
  /** Extra condition; a shortcut that is not applicable is not swallowed. */
  when?(api: EditorApi): boolean;
  run(api: EditorApi): void;
}

export type ShortcutGroup =
  | "Playback"
  | "Editing"
  | "Markers and range"
  | "Timeline view"
  | "General";

const toggle = (api: EditorApi) => api.togglePlay();

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  {
    id: "play-pause",
    keys: ["space"],
    description: "Play or pause",
    group: "Playback",
    run: toggle,
  },
  {
    id: "pause",
    keys: ["k"],
    description: "Pause",
    group: "Playback",
    run: (api) => {
      if (api.store.get().playing) api.togglePlay();
    },
  },
  {
    id: "play",
    keys: ["l"],
    description: "Play",
    group: "Playback",
    run: (api) => {
      if (!api.store.get().playing) api.togglePlay();
    },
  },
  {
    id: "back-second",
    keys: ["j"],
    description: "Pause and go back 1 second (reverse playback is not supported)",
    group: "Playback",
    repeat: true,
    run: (api) => stepSeconds(api, -1),
  },
  {
    id: "frame-back",
    keys: ["arrowleft"],
    description: "Back one frame",
    group: "Playback",
    repeat: true,
    run: (api) => stepFrames(api, -1),
  },
  {
    id: "frame-forward",
    keys: ["arrowright"],
    description: "Forward one frame",
    group: "Playback",
    repeat: true,
    run: (api) => stepFrames(api, 1),
  },
  {
    id: "second-back",
    keys: ["shift+arrowleft"],
    description: "Back one second",
    group: "Playback",
    repeat: true,
    run: (api) => stepSeconds(api, -1),
  },
  {
    id: "second-forward",
    keys: ["shift+arrowright"],
    description: "Forward one second",
    group: "Playback",
    repeat: true,
    run: (api) => stepSeconds(api, 1),
  },
  {
    id: "previous-edit",
    keys: ["arrowup"],
    description: "Previous clip edge or marker",
    group: "Playback",
    run: (api) => jumpToEdit(api, -1),
  },
  {
    id: "next-edit",
    keys: ["arrowdown"],
    description: "Next clip edge or marker",
    group: "Playback",
    run: (api) => jumpToEdit(api, 1),
  },
  {
    id: "start",
    keys: ["home"],
    description: "Go to the start",
    group: "Playback",
    run: (api) => api.seek(0),
  },
  {
    id: "end",
    keys: ["end"],
    description: "Go to the end",
    group: "Playback",
    run: (api) => api.seek(api.duration),
  },
  {
    id: "split",
    keys: ["s"],
    description: "Split at the playhead",
    group: "Editing",
    edit: true,
    run: splitAtPlayhead,
  },
  {
    id: "trim-start",
    keys: ["q"],
    description: "Trim the start of the selected clip to the playhead",
    group: "Editing",
    edit: true,
    run: (api) => trimToPlayhead(api, "start"),
  },
  {
    id: "trim-end",
    keys: ["w"],
    description: "Trim the end of the selected clip to the playhead",
    group: "Editing",
    edit: true,
    run: (api) => trimToPlayhead(api, "end"),
  },
  {
    id: "delete",
    keys: ["delete", "backspace"],
    description: "Delete the selected clip",
    group: "Editing",
    edit: true,
    when: (api) => api.clip !== null,
    run: deleteSelected,
  },
  {
    id: "nudge-left",
    keys: ["alt+arrowleft"],
    description: "Move the selected clip one frame earlier",
    group: "Editing",
    edit: true,
    repeat: true,
    when: (api) => api.clip !== null,
    run: (api) => nudgeSelected(api, -1 / Math.max(1, api.document.fps)),
  },
  {
    id: "nudge-right",
    keys: ["alt+arrowright"],
    description: "Move the selected clip one frame later",
    group: "Editing",
    edit: true,
    repeat: true,
    when: (api) => api.clip !== null,
    run: (api) => nudgeSelected(api, 1 / Math.max(1, api.document.fps)),
  },
  {
    id: "nudge-left-second",
    keys: ["alt+shift+arrowleft"],
    description: "Move the selected clip one second earlier",
    group: "Editing",
    edit: true,
    repeat: true,
    when: (api) => api.clip !== null,
    run: (api) => nudgeSelected(api, -1),
  },
  {
    id: "nudge-right-second",
    keys: ["alt+shift+arrowright"],
    description: "Move the selected clip one second later",
    group: "Editing",
    edit: true,
    repeat: true,
    when: (api) => api.clip !== null,
    run: (api) => nudgeSelected(api, 1),
  },
  {
    id: "undo",
    keys: ["mod+z"],
    description: "Undo",
    group: "Editing",
    edit: true,
    run: (api) => api.undo(),
  },
  {
    id: "redo",
    keys: ["mod+shift+z", "mod+y"],
    description: "Redo",
    group: "Editing",
    edit: true,
    run: (api) => api.redo(),
  },
  {
    id: "marker",
    keys: ["m"],
    description: "Add a marker at the playhead (or remove the one there)",
    group: "Markers and range",
    edit: true,
    run: toggleMarker,
  },
  {
    id: "range-in",
    keys: ["i"],
    description: "Set the in point",
    group: "Markers and range",
    edit: true,
    run: setRangeIn,
  },
  {
    id: "range-out",
    keys: ["o"],
    description: "Set the out point",
    group: "Markers and range",
    edit: true,
    run: setRangeOut,
  },
  {
    id: "range-clear",
    keys: ["alt+x"],
    description: "Clear the in/out range",
    group: "Markers and range",
    edit: true,
    when: (api) => !!api.document.range,
    run: clearRange,
  },
  {
    id: "loop",
    keys: ["shift+l"],
    description: "Loop the in/out range while playing",
    group: "Markers and range",
    run: toggleLoop,
  },
  {
    id: "snap",
    keys: ["n"],
    description: "Turn snapping on or off",
    group: "Timeline view",
    run: toggleSnap,
  },
  {
    id: "zoom-in",
    keys: ["+", "="],
    description: "Zoom in",
    group: "Timeline view",
    repeat: true,
    run: (api) => zoomBy(api, 1),
  },
  {
    id: "zoom-out",
    keys: ["-", "_"],
    description: "Zoom out",
    group: "Timeline view",
    repeat: true,
    run: (api) => zoomBy(api, -1),
  },
  {
    id: "zoom-fit",
    keys: ["\\"],
    description: "Fit the project in the timeline",
    group: "Timeline view",
    run: zoomToFit,
  },
  {
    id: "help",
    keys: ["?"],
    description: "Show or hide this list",
    group: "General",
    run: (api) => toggleShortcuts(api),
  },
  {
    id: "help-close",
    keys: ["escape"],
    description: "Close this list",
    group: "General",
    when: (api) => api.store.get().shortcutsOpen,
    run: (api) => toggleShortcuts(api, false),
  },
];

/** Normalises a keyboard event to the "mod+alt+shift+key" form used by `keys`. */
export function describeKey(event: {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): string {
  const parts: string[] = [];
  if (event.ctrlKey || event.metaKey) parts.push("mod");
  if (event.altKey) parts.push("alt");
  const key = event.key === " " ? "space" : event.key.toLowerCase();
  // For a printable symbol the character already reflects shift ("?", "+"), so shift is
  // not repeated. Letters, named keys and space keep it ("shift+s", "shift+arrowleft").
  const symbol = event.key.length === 1 && !/[a-z0-9 ]/i.test(event.key);
  if (event.shiftKey && !symbol) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

export function matchShortcut(
  shortcuts: readonly ShortcutDefinition[],
  combination: string,
): ShortcutDefinition | undefined {
  return shortcuts.find((shortcut) => shortcut.keys.includes(combination));
}

/** Roles whose own keyboard handling (typing, arrows) must never be hijacked. */
const OWN_KEYS_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);
/** Controls that act on Space and Enter. Timeline items (`ve-tl-` ids) opt out of this. */
const ACTIVATABLE_TAGS = new Set(["button", "a", "summary"]);
const ACTIVATABLE_ROLES = new Set([
  "button",
  "tab",
  "switch",
  "checkbox",
  "menuitem",
  "link",
  "radio",
]);
export const TIMELINE_ID_PREFIX = "ve-tl-";
/**
 * The on-canvas clip box handles arrow keys itself (nudge). Its id starts with this prefix so
 * the global playback shortcuts leave the arrows to it.
 */
export const CANVAS_HANDLE_ID_PREFIX = "ve-canvas-";
const ARROW_KEYS = new Set(["arrowleft", "arrowright", "arrowup", "arrowdown"]);

/** True when the focused element handles its own typing, so no shortcut may fire. */
export function isTypingTarget(target: DomTargetInfo | null): boolean {
  if (!target) return false;
  if (target.editable) return true;
  if (target.tag === "input" || target.tag === "textarea" || target.tag === "select") return true;
  return !!target.role && OWN_KEYS_ROLES.has(target.role);
}

/** True when the focused element would itself react to Space, so Space is left to it. */
export function claimsSpace(target: DomTargetInfo | null): boolean {
  if (!target) return false;
  if (target.id?.startsWith(TIMELINE_ID_PREFIX)) return false;
  return ACTIVATABLE_TAGS.has(target.tag) || (!!target.role && ACTIVATABLE_ROLES.has(target.role));
}

export interface ShortcutEvent {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  defaultPrevented?: boolean;
  target: DomTargetInfo | null;
}

/**
 * Decides what a key press does. Returns the shortcut to run, or `null` when the key must be
 * left alone: the panel is not the active surface, a text field has focus, an IME is
 * composing, a focused button owns Space, or the key is not registered / not applicable.
 */
export function resolveShortcut(
  shortcuts: readonly ShortcutDefinition[],
  event: ShortcutEvent,
  context: { active: boolean; api: EditorApi; busy: boolean },
): ShortcutDefinition | null {
  if (!context.active || event.defaultPrevented || event.isComposing) return null;
  if (isTypingTarget(event.target)) return null;
  // The focused on-canvas box nudges with the arrows; do not turn them into timeline steps.
  if (
    event.target?.id?.startsWith(CANVAS_HANDLE_ID_PREFIX) &&
    ARROW_KEYS.has(event.key.toLowerCase())
  )
    return null;
  const combination = describeKey(event);
  if (combination === "space" && claimsSpace(event.target)) return null;
  const shortcut = matchShortcut(shortcuts, combination);
  if (!shortcut) return null;
  if (event.repeat && !shortcut.repeat) return null;
  if (shortcut.edit && context.busy) return null;
  if (shortcut.when && !shortcut.when(context.api)) return null;
  return shortcut;
}

/** Shortcuts grouped for the help overlay, in registry order. Aliases are listed together. */
export function groupedShortcuts(
  shortcuts: readonly ShortcutDefinition[] = SHORTCUTS,
): Array<{
  group: ShortcutGroup;
  items: Array<{ id: string; keys: string; description: string }>;
}> {
  const order: ShortcutGroup[] = [
    "Playback",
    "Editing",
    "Markers and range",
    "Timeline view",
    "General",
  ];
  return order
    .map((group) => ({
      group,
      items: shortcuts
        .filter((shortcut) => (shortcut.group ?? "General") === group)
        .map((shortcut) => ({
          id: shortcut.id,
          keys: shortcut.keys.map(formatKeys).join(" / "),
          description: shortcut.description,
        })),
    }))
    .filter((entry) => entry.items.length > 0);
}

const KEY_NAMES: Record<string, string> = {
  space: "Space",
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
  delete: "Delete",
  backspace: "Backspace",
  home: "Home",
  end: "End",
  escape: "Esc",
  mod: "Ctrl/Cmd",
  alt: "Alt",
  shift: "Shift",
};

export function formatKeys(keys: string): string {
  if (keys === "+") return "+";
  return keys
    .split("+")
    .map((part) => KEY_NAMES[part] ?? part.toUpperCase())
    .join(" + ");
}

/**
 * Installs the keyboard listener for the editor. Call it once in the shell and attach the
 * returned callback as the ref of the shell's root view: the root decides whether the panel
 * is the active surface (focus inside it, or the pointer over it).
 */
export function useEditorShortcuts(api: EditorApi): (node: unknown) => void {
  const rootRef = useRef<unknown>(null);
  const apiRef = useRef(api);
  apiRef.current = api;
  const scope = useRef({ active: false, hovered: false });
  const attachRoot = useCallback((node: unknown) => {
    rootRef.current = node;
  }, []);

  useEffect(() => {
    const browser = browserWindow();
    if (!browser) return;
    const inside = (node: unknown) => containsNode(rootRef.current, node);
    const offs = [
      listenWindow(
        browser,
        "pointerdown",
        (event: never) => {
          scope.current.active = inside((event as { target?: unknown }).target);
        },
        { capture: true },
      ),
      listenWindow(
        browser,
        "focusin",
        (event: never) => {
          const target = (event as { target?: unknown }).target;
          if (target && target !== (browser as unknown as { document?: unknown }).document) {
            scope.current.active = inside(target);
          }
        },
        { capture: true },
      ),
      listenWindow(
        browser,
        "pointerover",
        (event: never) => {
          scope.current.hovered = inside((event as { target?: unknown }).target);
        },
        { capture: true },
      ),
      listenWindow(browser, "blur", () => {
        scope.current.hovered = false;
      }),
      listenWindow(
        browser,
        "keydown",
        (raw: never) => {
          const event = raw as unknown as DomKeyEvent;
          const focused = activeElement(browser);
          const focusedInside = inside(focused) || inside(event.target);
          const current = apiRef.current;
          const shortcut = resolveShortcut(
            SHORTCUTS,
            {
              key: event.key,
              ctrlKey: event.ctrlKey,
              metaKey: event.metaKey,
              shiftKey: event.shiftKey,
              altKey: event.altKey,
              repeat: event.repeat,
              isComposing: event.isComposing,
              defaultPrevented: event.defaultPrevented,
              target: readTarget(event.target),
            },
            {
              active: scope.current.active || scope.current.hovered || focusedInside,
              api: current,
              busy: !!current.store.get().busy,
            },
          );
          if (!shortcut) return;
          event.preventDefault();
          event.stopPropagation();
          shortcut.run(current);
        },
        { capture: true },
      ),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, []);

  return attachRoot;
}
