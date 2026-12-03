import { describe, expect, test } from "vitest";
import {
  SHORTCUTS,
  claimsSpace,
  describeKey,
  formatKeys,
  groupedShortcuts,
  isTypingTarget,
  matchShortcut,
  resolveShortcut,
  type ShortcutEvent,
} from "./shortcuts";
import { fakeApi, fixtureDocument } from "./timeline/test-support";

const body = null;
const input = { tag: "input", editable: false, role: null, id: null };
const area = { tag: "textarea", editable: false, role: null, id: null };
const editable = { tag: "div", editable: true, role: null, id: null };
const button = { tag: "button", editable: false, role: null, id: null };
const roleButton = { tag: "div", editable: false, role: "button", id: "something-else" };
const clip = { tag: "div", editable: false, role: "button", id: "ve-tl-clip-c1" };
const canvasHandle = { tag: "div", editable: false, role: null, id: "ve-canvas-move" };

function key(partial: Partial<ShortcutEvent> & { key: string }): ShortcutEvent {
  return { target: body, ...partial };
}

function resolve(
  event: ShortcutEvent,
  options: { active?: boolean; busy?: boolean; selected?: string | null } = {},
) {
  const { api } = fakeApi(fixtureDocument(), {
    selected: options.selected === undefined ? "c1" : options.selected,
    playhead: 4,
  });
  return (
    resolveShortcut(SHORTCUTS, event, {
      active: options.active ?? true,
      api,
      busy: options.busy ?? false,
    })?.id ?? null
  );
}

describe("describeKey", () => {
  test("normalises modifiers in a fixed order", () => {
    expect(describeKey({ key: "z", ctrlKey: true })).toBe("mod+z");
    expect(describeKey({ key: "z", metaKey: true, shiftKey: true })).toBe("mod+shift+z");
    expect(describeKey({ key: "Z", metaKey: true, shiftKey: true })).toBe("mod+shift+z");
    expect(describeKey({ key: "ArrowLeft", altKey: true, shiftKey: true })).toBe(
      "alt+shift+arrowleft",
    );
    expect(describeKey({ key: " " })).toBe("space");
    expect(describeKey({ key: "S", shiftKey: true })).toBe("shift+s");
  });

  test("printable symbols do not repeat shift, so ? and + match as typed", () => {
    expect(describeKey({ key: "?", shiftKey: true })).toBe("?");
    expect(describeKey({ key: "+", shiftKey: true })).toBe("+");
    expect(describeKey({ key: "=" })).toBe("=");
    expect(describeKey({ key: "_", shiftKey: true })).toBe("_");
  });
});

describe("registry", () => {
  test("ids are unique and no key combination is claimed twice", () => {
    expect(new Set(SHORTCUTS.map((shortcut) => shortcut.id)).size).toBe(SHORTCUTS.length);
    const keys = SHORTCUTS.flatMap((shortcut) => shortcut.keys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("covers every key the editor promises", () => {
    const keys = new Set(SHORTCUTS.flatMap((shortcut) => shortcut.keys));
    for (const expected of [
      "space",
      "j",
      "k",
      "l",
      "arrowleft",
      "arrowright",
      "shift+arrowleft",
      "shift+arrowright",
      "home",
      "end",
      "s",
      "q",
      "w",
      "delete",
      "backspace",
      "mod+z",
      "mod+shift+z",
      "mod+y",
      "n",
      "m",
      "i",
      "o",
      "+",
      "-",
      "?",
    ]) {
      expect(keys.has(expected), expected).toBe(true);
    }
  });

  test("matchShortcut finds a registered combination", () => {
    expect(matchShortcut(SHORTCUTS, "mod+y")?.id).toBe("redo");
    expect(matchShortcut(SHORTCUTS, "mod+shift+z")?.id).toBe("redo");
    expect(matchShortcut(SHORTCUTS, "mod+q")).toBeUndefined();
  });

  test("the help list is built from the registry and shows aliases together", () => {
    const groups = groupedShortcuts();
    expect(groups.map((entry) => entry.group)).toEqual([
      "Playback",
      "Editing",
      "Markers and range",
      "Timeline view",
      "General",
    ]);
    const all = groups.flatMap((entry) => entry.items);
    expect(all).toHaveLength(SHORTCUTS.length);
    expect(all.find((item) => item.id === "redo")!.keys).toBe(
      "Ctrl/Cmd + Shift + Z / Ctrl/Cmd + Y",
    );
    expect(all.find((item) => item.id === "frame-back")!.keys).toBe("←");
    expect(all.find((item) => item.id === "zoom-in")!.keys).toBe("+ / =");
    expect(formatKeys("alt+shift+arrowright")).toBe("Alt + Shift + →");
  });
});

describe("input guard", () => {
  test("text fields, selects, editable content and sliders keep their keys", () => {
    for (const target of [
      input,
      area,
      editable,
      { tag: "select", editable: false, role: null, id: null },
    ]) {
      expect(isTypingTarget(target)).toBe(true);
      expect(resolve(key({ key: "s", target }))).toBeNull();
      expect(resolve(key({ key: " ", target }))).toBeNull();
      expect(resolve(key({ key: "Backspace", target }))).toBeNull();
      expect(resolve(key({ key: "z", ctrlKey: true, target }))).toBeNull();
    }
    expect(isTypingTarget({ tag: "div", editable: false, role: "slider", id: null })).toBe(true);
    expect(isTypingTarget({ tag: "div", editable: false, role: "textbox", id: null })).toBe(true);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget(button)).toBe(false);
  });

  test("the focused on-canvas box keeps the arrows for nudging", () => {
    for (const arrow of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]) {
      expect(resolve(key({ key: arrow, target: canvasHandle }))).toBeNull();
    }
    // The other shortcuts still work from the canvas box.
    expect(resolve(key({ key: "s", target: canvasHandle }))).toBe("split");
    expect(resolve(key({ key: " ", target: canvasHandle }))).toBe("play-pause");
  });

  test("a keystroke is ignored while an IME is composing or when another handler already took it", () => {
    expect(resolve(key({ key: "s", isComposing: true }))).toBeNull();
    expect(resolve(key({ key: "s", defaultPrevented: true }))).toBeNull();
  });

  test("Space stays with a focused button, but the timeline's own items hand it back", () => {
    expect(claimsSpace(button)).toBe(true);
    expect(claimsSpace(roleButton)).toBe(true);
    expect(claimsSpace(clip)).toBe(false);
    expect(resolve(key({ key: " ", target: button }))).toBeNull();
    expect(resolve(key({ key: " ", target: roleButton }))).toBeNull();
    expect(resolve(key({ key: " ", target: clip }))).toBe("play-pause");
    expect(resolve(key({ key: " " }))).toBe("play-pause");
    // Other keys are not Space: a focused button does not keep the letter shortcuts.
    expect(resolve(key({ key: "s", target: button }))).toBe("split");
  });
});

describe("scope and unknown keys", () => {
  test("nothing fires when the panel is not the active surface", () => {
    for (const k of [" ", "s", "m", "Delete", "?", "ArrowLeft"]) {
      expect(resolve(key({ key: k }), { active: false })).toBeNull();
    }
    expect(resolve(key({ key: "z", ctrlKey: true }), { active: false })).toBeNull();
  });

  test("keys the editor does not own are not swallowed, including host shortcuts", () => {
    expect(resolve(key({ key: "r", ctrlKey: true }))).toBeNull();
    expect(resolve(key({ key: "w", ctrlKey: true }))).toBeNull();
    expect(resolve(key({ key: "k", metaKey: true }))).toBeNull();
    expect(resolve(key({ key: "Tab" }))).toBeNull();
    expect(resolve(key({ key: "F5" }))).toBeNull();
    expect(resolve(key({ key: "Escape" }))).toBeNull();
    expect(resolve(key({ key: "s", altKey: true }))).toBeNull();
    expect(resolve(key({ key: "s", metaKey: true }))).toBeNull();
  });
});

describe("dispatch", () => {
  const cases: Array<[string, Partial<ShortcutEvent>, string]> = [
    [" ", {}, "play-pause"],
    ["k", {}, "pause"],
    ["l", {}, "play"],
    ["j", {}, "back-second"],
    ["ArrowLeft", {}, "frame-back"],
    ["ArrowRight", {}, "frame-forward"],
    ["ArrowLeft", { shiftKey: true }, "second-back"],
    ["ArrowRight", { shiftKey: true }, "second-forward"],
    ["ArrowUp", {}, "previous-edit"],
    ["ArrowDown", {}, "next-edit"],
    ["Home", {}, "start"],
    ["End", {}, "end"],
    ["s", {}, "split"],
    ["q", {}, "trim-start"],
    ["w", {}, "trim-end"],
    ["Delete", {}, "delete"],
    ["Backspace", {}, "delete"],
    ["z", { ctrlKey: true }, "undo"],
    ["z", { metaKey: true }, "undo"],
    ["z", { ctrlKey: true, shiftKey: true }, "redo"],
    ["y", { ctrlKey: true }, "redo"],
    ["n", {}, "snap"],
    ["m", {}, "marker"],
    ["i", {}, "range-in"],
    ["o", {}, "range-out"],
    ["+", { shiftKey: true }, "zoom-in"],
    ["=", {}, "zoom-in"],
    ["-", {}, "zoom-out"],
    ["?", { shiftKey: true }, "help"],
    ["ArrowLeft", { altKey: true }, "nudge-left"],
  ];
  test.each(cases)("%s %j runs %s", (k, modifiers, id) => {
    expect(resolve(key({ key: k, ...modifiers }))).toBe(id);
  });

  test("held keys repeat only for steps, zoom and nudges, never for toggles or edits", () => {
    expect(resolve(key({ key: "ArrowRight", repeat: true }))).toBe("frame-forward");
    expect(resolve(key({ key: "+", repeat: true }))).toBe("zoom-in");
    expect(resolve(key({ key: " ", repeat: true }))).toBeNull();
    expect(resolve(key({ key: "s", repeat: true }))).toBeNull();
    expect(resolve(key({ key: "m", repeat: true }))).toBeNull();
  });

  test("edits wait while another edit is being applied, navigation does not", () => {
    expect(resolve(key({ key: "s" }), { busy: true })).toBeNull();
    expect(resolve(key({ key: "z", ctrlKey: true }), { busy: true })).toBeNull();
    expect(resolve(key({ key: " " }), { busy: true })).toBe("play-pause");
    expect(resolve(key({ key: "ArrowRight" }), { busy: true })).toBe("frame-forward");
  });

  test("Delete and nudges leave the key alone when no clip is selected; Esc only closes the open list", () => {
    expect(resolve(key({ key: "Delete" }), { selected: null })).toBeNull();
    expect(resolve(key({ key: "ArrowLeft", altKey: true }), { selected: null })).toBeNull();
    const closed = fakeApi(fixtureDocument());
    expect(
      resolveShortcut(SHORTCUTS, key({ key: "Escape" }), {
        active: true,
        api: closed.api,
        busy: false,
      }),
    ).toBeNull();
    closed.api.store.set({ shortcutsOpen: true });
    expect(
      resolveShortcut(SHORTCUTS, key({ key: "Escape" }), {
        active: true,
        api: closed.api,
        busy: false,
      })?.id,
    ).toBe("help-close");
  });
});

describe("running shortcuts", () => {
  function run(id: string, options: Parameters<typeof fakeApi>[1] = {}) {
    const fake = fakeApi(fixtureDocument(), { selected: "c1", playhead: 4, ...options });
    SHORTCUTS.find((shortcut) => shortcut.id === id)!.run(fake.api);
    return fake;
  }

  test("playback keys", () => {
    expect(run("play-pause").calls).toEqual(["togglePlay"]);
    expect(run("play").calls).toEqual(["togglePlay"]);
    expect(run("pause").calls).toEqual([]);
    expect(run("frame-forward").api.store.get().playhead).toBeCloseTo(4 + 1 / 30);
    expect(run("frame-back").api.store.get().playhead).toBeCloseTo(4 - 1 / 30);
    expect(run("second-forward").api.store.get().playhead).toBe(5);
    expect(run("second-back").api.store.get().playhead).toBe(3);
    expect(run("back-second").api.store.get().playhead).toBe(3);
    expect(run("start").api.store.get().playhead).toBe(0);
    expect(run("end").api.store.get().playhead).toBe(18);
  });

  test("edit keys apply one operation each", () => {
    expect(run("split").applied).toEqual([{ type: "split_clip", clipId: "c1", at: 4 }]);
    expect(run("delete").applied).toEqual([{ type: "remove_clip", clipId: "c1" }]);
    expect(run("undo").calls).toEqual(["undo"]);
    expect(run("redo").calls).toEqual(["redo"]);
    expect(run("marker").applied).toEqual([{ type: "add_marker", time: 4 }]);
    expect(run("range-in").applied).toEqual([{ type: "set_range", in: 4, out: 18 }]);
    expect(run("range-out").applied).toEqual([{ type: "set_range", in: 0, out: 4 }]);
  });

  test("view keys change timeline state only", () => {
    const snap = run("snap");
    expect(snap.api.store.get().timelineSnap).toBe(false);
    expect(snap.applied).toEqual([]);
    expect(run("help").api.store.get().shortcutsOpen).toBe(true);
    expect(run("zoom-in", { duration: 18 }).api.store.get().timelineZoom).not.toBeNull();
    expect(run("zoom-fit").api.store.get().timelineZoom).toBeNull();
  });
});
