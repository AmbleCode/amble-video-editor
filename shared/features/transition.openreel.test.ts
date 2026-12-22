// Ported from Augani/openreel-video packages/core/src/video/transition-engine.test.ts
// (validateTransition, isTimeInTransition, calculateTransitionProgress, areClipsAdjacent)
// @367d7e90 (MIT, Copyright (c) 2024-2026 Augustus Otu and Contributors; see LICENSE-openreel),
// adapted to shared/features/transition.ts. Deliberate design difference: upstream centres a
// cross transition on the cut (window = cut +/- duration/2); Amble keeps a transition on one
// clip edge (`in` runs from the clip start, `out` ends at the clip end) and draws the outgoing
// clip past its end, so the window tests use Amble's edge semantics. Renderer tests
// (renderTransitionToCanvas) are listed as skipped in docs/test-inheritance.md.
import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  type EditorDocument,
  type EditorOperation,
  type VideoAsset,
  type VideoClip,
} from "../editor";
import {
  activeTransition,
  cutPredecessor,
  cutSuccessor,
  maxTransitionDuration,
  transitionProblem,
} from "./transition";

const NOW = "2026-11-02T00:00:00.000Z";

function asset(id: string, kind: VideoAsset["kind"] = "video", duration = 20): VideoAsset {
  return {
    id,
    kind,
    name: `${id}.mp4`,
    mime: "video/mp4",
    bytes: 10,
    duration,
    width: 1920,
    height: 1080,
    missing: false,
    source: { kind: "store", key: `assets/${id}` },
  };
}

function media(id: string, trackId: string, start: number, duration: number, inPoint = 0) {
  return {
    id,
    kind: "media",
    trackId,
    assetId: trackId === "A1" ? "snd" : "vid",
    start,
    duration,
    inPoint,
    opacity: 1,
    volume: 1,
    muted: false,
  } as VideoClip;
}

function document(clips: VideoClip[]): EditorDocument {
  return {
    ...defaultEditorDocument(NOW),
    assets: [asset("vid"), asset("snd", "audio", 30)],
    tracks: [
      ...defaultEditorDocument(NOW).tracks,
      { id: "V2", kind: "video", name: "Video 2", muted: false, hidden: false },
    ],
    clips,
  };
}

const ids = () => {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => `n${++index}` };
};
const add = (doc: EditorDocument, clipId: string, edge: "in" | "out", duration: number) =>
  applyEditorOperation(
    doc,
    { type: "add_transition", clipId, edge, transitionType: "fade", duration } as EditorOperation,
    ids(),
  ).document;

describe("adjacency (OpenReel areClipsAdjacent)", () => {
  const a = media("a", "V1", 0, 5);
  test("a clip ending where the next starts is its cut predecessor", () => {
    const b = media("b", "V1", 5, 5, 5);
    const doc = document([a, b]);
    expect(cutPredecessor(doc, b)?.id).toBe("a");
    expect(cutSuccessor(doc, a)?.id).toBe("b");
  });

  test("a negligible gap still counts as a cut", () => {
    const b = media("b", "V1", 5.005, 5, 5);
    expect(cutPredecessor(document([a, b]), b)?.id).toBe("a");
  });

  test("a real gap is not a cut", () => {
    const b = media("b", "V1", 6, 5, 5);
    expect(cutPredecessor(document([a, b]), b)).toBeUndefined();
  });

  test("clips on different tracks are not adjacent", () => {
    const b = media("b", "V2", 5, 5, 5);
    expect(cutPredecessor(document([a, b]), b)).toBeUndefined();
  });
});

describe("validation (OpenReel validateTransition)", () => {
  const a = media("a", "V1", 0, 5);
  const b = media("b", "V1", 5, 5, 5);
  const doc = document([a, b]);

  test("accepts a transition between adjacent clips", () => {
    expect(transitionProblem(doc, b, "in", 1)).toBeNull();
    expect(add(doc, "b", "in", 1).clips.find((c) => c.id === "b")!.transition?.in?.duration).toBe(1);
  });

  test("rejects a duration longer than the clip, with the maximum reported", () => {
    const short = document([media("a", "V1", 0, 1, 0), media("b", "V1", 1, 1, 1)]);
    expect(transitionProblem(short, short.clips[1]!, "in", 10)).toBe("VIDEO_EDITOR_TRANSITION_DURATION");
    // Upstream: maxDuration 2 for two 1 s clips; Amble: the clip's own length.
    expect(maxTransitionDuration(short, short.clips[1]!, "in")).toBe(1);
    expect(() => add(short, "b", "in", 10)).toThrow();
  });

  test("rejects zero or negative durations", () => {
    // The operation schema is the gate; the RPC parses every operation with it.
    for (const duration of [0, -1]) {
      expect(
        editorOperationSchema.safeParse({
          type: "add_transition",
          clipId: "b",
          edge: "in",
          transitionType: "fade",
          duration,
        }).success,
      ).toBe(false);
    }
  });

  test("rejects audio clips as a target", () => {
    const audio = document([media("s", "A1", 0, 5)]);
    expect(() => add(audio, "s", "in", 1)).toThrow("VIDEO_EDITOR_TRANSITION_TARGET");
  });

  test("an intro cannot be longer than the outgoing clip's spare source", () => {
    // a plays source 0..5 of a 20 s asset, so it has 15 s spare; trim it so none is left.
    const tight = document([media("a", "V1", 0, 5, 15), media("b", "V1", 5, 5, 5)]);
    expect(transitionProblem(tight, tight.clips[1]!, "in", 1)).toBe("VIDEO_EDITOR_TRANSITION_HANDLE");
  });
});

describe("window and progress (OpenReel isTimeInTransition / calculateTransitionProgress)", () => {
  const clip = {
    duration: 5,
    transition: {
      in: { type: "fade" as const, duration: 1, easing: "linear" as const },
      out: { type: "fade" as const, duration: 1, easing: "linear" as const },
    },
  };

  test("the intro window is the first duration of the clip", () => {
    expect(activeTransition(clip, 0)).toMatchObject({ edge: "in", progress: 0 });
    expect(activeTransition(clip, 0.5)!.progress).toBeCloseTo(0.5, 6);
    expect(activeTransition(clip, 1)).toBeNull();
    expect(activeTransition(clip, 1.1)).toBeNull();
  });

  test("the outro window is the last duration of the clip", () => {
    expect(activeTransition(clip, 3.9)).toBeNull();
    expect(activeTransition(clip, 4.5)).toMatchObject({ edge: "out" });
    expect(activeTransition(clip, 4.5)!.progress).toBeCloseTo(0.5, 6);
    expect(activeTransition(clip, 5)!.progress).toBe(1);
  });

  test("a clip without a transition has no window", () => {
    expect(activeTransition({ duration: 5 }, 0.5)).toBeNull();
  });
});
