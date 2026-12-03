import { describe, expect, test, vi } from "vitest";
import type { EditorDocument, VideoClip } from "../shared/editor";
import { defaultEditorDocument } from "../shared/editor";
import { fitBox, friendlyError, timecode } from "./format";
import { buildClipOperation, draftFromClip, draftValidity } from "./inspector/clip-draft";
import { createEditorStore } from "./state";
import { describeKey, matchShortcut } from "./shortcuts";
import { buildTimelineModel } from "./timeline/use-timeline-model";

// Components import react-native, which does not load under node. The pure logic
// under test never renders them.
vi.mock("react-native", () => ({}));

const NOW = "2026-11-02T00:00:00.000Z";

function documentWithClips(): EditorDocument {
  const base = defaultEditorDocument(NOW);
  const clips: VideoClip[] = [
    {
      id: "m",
      kind: "media",
      trackId: "V1",
      assetId: "a",
      start: 0,
      duration: 10,
      inPoint: 2,
      opacity: 1,
      volume: 1,
      muted: false,
    },
    {
      id: "au",
      kind: "media",
      trackId: "A1",
      assetId: "s",
      start: 5,
      duration: 5,
      inPoint: 0,
      opacity: 1,
      volume: 0.5,
      muted: false,
    },
    {
      id: "t",
      kind: "title",
      trackId: "T1",
      title: {
        text: "Hello",
        fontSize: 64,
        color: "#ffffff",
        background: "#000000",
        position: "bottom",
      },
      start: 1,
      duration: 3,
      inPoint: 0,
      opacity: 1,
      volume: 0,
      muted: true,
    },
  ];
  return {
    ...base,
    assets: [
      {
        id: "a",
        kind: "video",
        name: "a.mp4",
        mime: "video/mp4",
        bytes: 1,
        duration: 20,
        width: 1,
        height: 1,
        missing: false,
        source: { kind: "store", key: "k" },
      },
      {
        id: "s",
        kind: "audio",
        name: "s.mp3",
        mime: "audio/mpeg",
        bytes: 1,
        duration: 20,
        width: null,
        height: null,
        missing: false,
        source: { kind: "store", key: "k2" },
      },
    ],
    clips,
  };
}

describe("editor store", () => {
  test("notifies on change, skips identical patches and supports functional updates", () => {
    const store = createEditorStore({ playhead: 1 });
    let calls = 0;
    const off = store.subscribe(() => (calls += 1));
    store.set({ playhead: 1 });
    expect(calls).toBe(0);
    store.set({ playhead: 2 });
    store.set((state) => ({ playhead: state.playhead + 1 }));
    expect(store.get().playhead).toBe(3);
    expect(calls).toBe(2);
    off();
    store.set({ playhead: 9 });
    expect(calls).toBe(2);
  });
});

describe("timeline model", () => {
  test("positions clips as percentages of the span and colours them by kind", () => {
    const document = documentWithClips();
    const model = buildTimelineModel({ document, duration: 10, playhead: 6, selectedClipId: "t" });
    expect(model.span).toBe(12);
    expect(model.rows.map((row) => row.track.id)).toEqual(["V1", "A1", "T1"]);
    const video = model.rows[0]!.clips[0]!;
    expect(video.leftPct).toBe(0);
    expect(video.widthPct).toBeCloseTo((10 / 12) * 100);
    expect(video.color).toBe("#6a9bd8");
    expect(model.rows[1]!.clips[0]!.color).toBe("#8cc79a");
    const title = model.rows[2]!.clips[0]!;
    expect(title.color).toBe("#e8a44a");
    expect(title.selected).toBe(true);
    expect(model.playheadPct).toBeCloseTo(50);
    expect(model.ticks[0]).toMatchObject({ time: 0, label: "00:00" });
  });

  test("keeps a minimum span for empty projects", () => {
    const model = buildTimelineModel({
      document: defaultEditorDocument(NOW),
      duration: 0,
      playhead: 0,
      selectedClipId: null,
    });
    expect(model.span).toBe(10);
    expect(model.rows.every((row) => row.clips.length === 0)).toBe(true);
  });
});

describe("clip draft", () => {
  const document = documentWithClips();
  const media = document.clips[0]!;
  const title = document.clips[2]!;

  test("an untouched media clip produces no operation", () => {
    expect(buildClipOperation(media, draftFromClip(media))).toBeNull();
  });

  test("changes combine into one batch in the original order", () => {
    const draft = {
      ...draftFromClip(media),
      start: "1",
      length: "8",
      opacity: "0.5",
      volume: "1.5",
    };
    const operation = buildClipOperation(media, draft);
    expect(operation).toEqual({
      type: "batch",
      operations: [
        { type: "move_clip", clipId: "m", start: 1 },
        { type: "trim_clip", clipId: "m", inPoint: 2, duration: 8 },
        { type: "set_clip", clipId: "m", opacity: 0.5, volume: 1.5 },
      ],
    });
  });

  test("a single change stays a single operation", () => {
    const operation = buildClipOperation(media, { ...draftFromClip(media), opacity: "0.25" });
    expect(operation).toEqual({ type: "set_clip", clipId: "m", opacity: 0.25, volume: 1 });
  });

  test("title clips always send set_title and never a volume", () => {
    const operation = buildClipOperation(title, {
      ...draftFromClip(title),
      title: " Hi ",
      titlePosition: "top",
    });
    expect(operation).toEqual({
      type: "set_title",
      clipId: "t",
      text: "Hi",
      fontSize: 64,
      color: "#ffffff",
      position: "top",
    });
  });

  test("validity flags bad numbers and bad title colours", () => {
    expect(draftValidity(media, { ...draftFromClip(media), start: "x" }).numbersValid).toBe(false);
    expect(draftValidity(title, { ...draftFromClip(title), titleColor: "white" }).titleValid).toBe(
      false,
    );
    expect(draftValidity(title, draftFromClip(title))).toEqual({
      numbersValid: true,
      titleValid: true,
    });
  });
});

describe("format helpers", () => {
  test("timecode counts frames at the project rate", () => {
    expect(timecode(0, 30)).toBe("00:00:00:00");
    expect(timecode(61.5, 30)).toBe("00:01:01:15");
    expect(timecode(3600, 24)).toBe("01:00:00:00");
  });

  test("fitBox letterboxes to the aspect ratio", () => {
    expect(fitBox(800, 300, 16 / 9)).toEqual({ width: 533, height: 300 });
    expect(fitBox(400, 600, 16 / 9)).toEqual({ width: 400, height: 225 });
    expect(fitBox(0, 100, 1.5)).toEqual({ width: 0, height: 0 });
  });

  test("friendlyError keeps known messages and falls back to the code", () => {
    expect(friendlyError("VIDEO_EDITOR_OVERLAP")).toContain("overlap");
    expect(friendlyError("VIDEO_EDITOR_SOMETHING")).toContain("VIDEO_EDITOR_SOMETHING");
  });
});

describe("shortcuts registry", () => {
  test("describes key events and matches registered combinations", () => {
    expect(describeKey({ key: "z", ctrlKey: true })).toBe("mod+z");
    expect(describeKey({ key: " " })).toBe("space");
    expect(describeKey({ key: "S", shiftKey: true })).toBe("shift+s");
    const shortcut = { id: "undo", keys: ["mod+z"], description: "Undo", run: () => undefined };
    expect(matchShortcut([shortcut], "mod+z")).toBe(shortcut);
    expect(matchShortcut([shortcut], "mod+y")).toBeUndefined();
  });
});

describe("registries", () => {
  test("inspector tabs apply by selection and tools list the five panels", async () => {
    const { INSPECTOR_TABS, activeInspectorTab } = await import("./inspector");
    const { TOOLS } = await import("./layout/tools");
    expect(TOOLS.map((tool) => tool.id)).toEqual([
      "media",
      "text",
      "graphics",
      "effects",
      "transitions",
      "captions",
    ]);
    expect(INSPECTOR_TABS.map((tab) => tab.id)).toEqual([
      "transform",
      "color",
      "effects",
      "audio",
      "speed",
      "animate",
      "text",
      "project",
      "shape",
    ]);
    const document = documentWithClips();
    const media = document.clips[0]!;
    const title = document.clips[2]!;
    expect(INSPECTOR_TABS.filter((tab) => tab.appliesTo(null)).map((tab) => tab.id)).toEqual([
      "text",
      "project",
    ]);
    expect(INSPECTOR_TABS.filter((tab) => tab.appliesTo(title)).map((tab) => tab.id)).not.toContain(
      "audio",
    );
    expect(INSPECTOR_TABS.filter((tab) => tab.appliesTo(media)).map((tab) => tab.id)).toContain(
      "speed",
    );
    expect(activeInspectorTab("transform", null).id).toBe("project");
    expect(activeInspectorTab("audio", title).id).toBe("transform");
    expect(activeInspectorTab("audio", media).id).toBe("audio");
  });
});
