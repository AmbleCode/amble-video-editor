import {
  applyEditorOperation,
  defaultEditorDocument,
  type EditorDocument,
  type EditorOperation,
} from "../../shared/editor";
import { createEditorStore, type EditorApi } from "../state";

// Shared fixtures for the timeline node tests. Not a test file itself.

export const NOW = "2026-11-02T00:00:00.000Z";

export function context(ids: string[] = []) {
  let index = 0;
  return { now: NOW, actor: "manual" as const, id: () => ids[index++] ?? `gen${index}` };
}

export function edit(document: EditorDocument, operation: EditorOperation, ids: string[] = []) {
  return applyEditorOperation(document, operation, context(ids)).document;
}

/**
 * V1: c1 [0,10) (source 0..10 of a 20 s video) and c2 [12,18) (source 4..10);
 * A1: a1 [0,8) of a 30 s audio; T1: t1 [2,5) title.
 */
export function fixtureDocument(): EditorDocument {
  let document = defaultEditorDocument(NOW);
  document = {
    ...document,
    assets: [
      {
        id: "v",
        kind: "video",
        name: "clip.mp4",
        mime: "video/mp4",
        bytes: 1,
        duration: 20,
        width: 1920,
        height: 1080,
        missing: false,
        source: { kind: "store", key: "k1" },
      },
      {
        id: "a",
        kind: "audio",
        name: "song.mp3",
        mime: "audio/mpeg",
        bytes: 1,
        duration: 30,
        width: null,
        height: null,
        missing: false,
        source: { kind: "store", key: "k2" },
      },
    ],
  };
  document = edit(
    document,
    { type: "add_clip", trackId: "V1", assetId: "v", start: 0, duration: 10 },
    ["c1"],
  );
  document = edit(
    document,
    { type: "add_clip", trackId: "V1", assetId: "v", start: 12, inPoint: 4, duration: 6 },
    ["c2"],
  );
  document = edit(
    document,
    { type: "add_clip", trackId: "A1", assetId: "a", start: 0, duration: 8 },
    ["a1"],
  );
  document = edit(document, { type: "add_title", text: "Hello", start: 2, duration: 3 }, ["t1"]);
  return document;
}

export interface FakeApi {
  api: EditorApi;
  applied: EditorOperation[];
  calls: string[];
}

/** An `EditorApi` that records what the commands ask for. */
export function fakeApi(
  document: EditorDocument,
  options: {
    selected?: string | null;
    duration?: number;
    busy?: string | null;
    playhead?: number;
  } = {},
): FakeApi {
  const store = createEditorStore({
    selectedClipId: options.selected ?? null,
    busy: options.busy ?? null,
    playhead: options.playhead ?? 0,
  });
  const applied: EditorOperation[] = [];
  const calls: string[] = [];
  const duration = options.duration ?? 18;
  const api = {
    store,
    document,
    duration,
    clip: document.clips.find((clip) => clip.id === options.selected) ?? null,
    compact: false,
    apply: (operation: EditorOperation) => {
      applied.push(operation);
    },
    undo: () => calls.push("undo"),
    redo: () => calls.push("redo"),
    select: (clipId: string | null) => store.set({ selectedClipId: clipId }),
    seek: (time: number) =>
      store.set({ playing: false, playhead: Math.max(0, Math.min(duration, time)) }),
    togglePlay: () => {
      calls.push("togglePlay");
      store.set({ playing: !store.get().playing });
    },
  } as unknown as EditorApi;
  return { api, applied, calls };
}
