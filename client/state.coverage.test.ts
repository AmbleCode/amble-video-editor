import { describe, expect, test } from "vitest";
import { INITIAL_UI_STATE, createEditorStore } from "./state";

describe("editor UI store", () => {
  test("starts from the initial state plus overrides, without sharing it", () => {
    const store = createEditorStore({ playhead: 3 });
    expect(store.get()).toEqual({ ...INITIAL_UI_STATE, playhead: 3 });
    store.set({ playhead: 9 });
    expect(INITIAL_UI_STATE.playhead).not.toBe(9);
  });

  test("set accepts a patch or an updater and notifies subscribers", () => {
    const store = createEditorStore();
    let calls = 0;
    store.subscribe(() => (calls += 1));
    store.set({ playhead: 1 });
    store.set((state) => ({ playhead: state.playhead + 1 }));
    expect(store.get().playhead).toBe(2);
    expect(calls).toBe(2);
  });

  test("a patch that changes nothing does not notify, and each field is compared by identity", () => {
    const store = createEditorStore({ playhead: 1 });
    let calls = 0;
    store.subscribe(() => (calls += 1));
    store.set({ playhead: 1 });
    store.set({});
    expect(calls).toBe(0);
    const before = store.get();
    store.set({ clipboard: [] });
    store.set({ clipboard: [] }); // a new empty array is a new value
    expect(calls).toBe(2);
    expect(store.get()).not.toBe(before);
  });

  test("unsubscribe stops notifications", () => {
    const store = createEditorStore();
    let calls = 0;
    const off = store.subscribe(() => (calls += 1));
    off();
    store.set({ playhead: 5 });
    expect(calls).toBe(0);
  });
});
