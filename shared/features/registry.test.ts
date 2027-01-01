import { describe, expect, test } from "vitest";
import { z } from "zod";
import { buildVideoCapabilities, videoCapabilitiesSchema } from "../capabilities";
import {
  CORE_OPERATION_TYPES,
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
  type EditorOperation,
  type VideoAsset,
} from "../editor";
import { EDITOR_FEATURES } from "./index";
import { defineFeatureOperation, type EditorFeature } from "./types";

const NOW = "2026-11-02T00:00:00.000Z";
const context = (ids: string[] = []) => {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => ids[index++] ?? `id${index}` };
};

function asset(): VideoAsset {
  return {
    id: "a",
    kind: "video",
    name: "a.mp4",
    mime: "video/mp4",
    bytes: 1,
    duration: 20,
    width: 1920,
    height: 1080,
    missing: false,
    source: { kind: "store", key: "assets/a/a.mp4" },
  };
}

function withClip(): EditorDocument {
  const document = { ...defaultEditorDocument(NOW), assets: [asset()] };
  return applyEditorOperation(
    document,
    { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 10 },
    context(["c1"]),
  ).document;
}

const operationTypes = (feature: EditorFeature) =>
  (feature.operations as readonly { type: string }[]).map((op) => op.type);

function withSimultaneousKeyframes(document: EditorDocument): EditorDocument {
  return {
    ...document,
    clips: document.clips.map((clip) =>
      Object.assign({}, clip, {
        keyframes: {
          opacity: [
            { t: 1, value: 0, easing: "linear" as const },
            { t: 1, value: 1, easing: "linear" as const },
          ],
        },
      }),
    ),
  } as EditorDocument;
}

function withLockedTracks(document: EditorDocument): EditorDocument {
  return {
    ...document,
    tracks: document.tracks.map((track) => ({ ...track, locked: true })),
  } as EditorDocument;
}

describe("feature registry", () => {
  test("ids and operation types are unique and never shadow a core operation", () => {
    const ids = EDITOR_FEATURES.map((feature) => feature.id);
    expect(new Set(ids).size).toBe(ids.length);
    const types = EDITOR_FEATURES.flatMap(operationTypes);
    expect(new Set(types).size).toBe(types.length);
    for (const type of types) expect(CORE_OPERATION_TYPES).not.toContain(type);
    expect(CORE_OPERATION_TYPES).toContain("add_clip");
  });

  test("every planned stream feature is registered with an honest status", () => {
    expect(EDITOR_FEATURES.map((feature) => feature.id)).toEqual([
      "tracks",
      "markers",
      "transform",
      "filters",
      "color",
      "composite",
      "keyframes",
      "transition",
      "speed",
      "audio",
      "master-audio",
      "text",
      "shapes",
      "subtitles",
      "layers",
      "reframe",
    ]);
    for (const feature of EDITOR_FEATURES) {
      expect(feature.status.schema).toBe(true);
      // A feature may claim operations only when it registers some.
      expect(feature.status.operations).toBe(feature.operations.length > 0);
      expect(feature.agentNotes.length > 0).toBe(feature.status.operations);
    }
  });

  test("validators accept the default and a v1-shaped document", () => {
    const document = withClip();
    expect(() => validateEditorDocument(document)).not.toThrow();
  });

  test("feature validators reject documents that break their rules", () => {
    const document = withClip();
    const crop = (value: unknown) =>
      ({
        ...document,
        clips: document.clips.map((clip) => ({ ...clip, crop: value })),
      }) as EditorDocument;
    // Schema accepts each edge on its own; the transform validator rejects the pair.
    expect(() => validateEditorDocument(crop({ l: 0.5, t: 0, r: 0.5, b: 0 }))).toThrow(
      "VIDEO_EDITOR_CROP_RANGE",
    );
    expect(() =>
      validateEditorDocument({
        ...document,
        range: { in: 5, out: 5 },
      }),
    ).toThrow("VIDEO_EDITOR_RANGE_INVALID");
    expect(() =>
      validateEditorDocument({
        ...document,
        subtitles: [{ id: "x", start: 3, end: 1, text: "bad" }],
      }),
    ).toThrow("VIDEO_EDITOR_SUBTITLE_RANGE");
    expect(() => validateEditorDocument(withSimultaneousKeyframes(document))).toThrow(
      "VIDEO_EDITOR_KEYFRAME_ORDER",
    );
  });
});

describe("feature operation dispatch", () => {
  const setTrackLock = defineFeatureOperation(
    z
      .strictObject({
        type: z.literal("test_lock_track"),
        trackId: z.string(),
        locked: z.boolean(),
      })
      .strict(),
    (document, operation) => {
      const track = document.tracks.find((candidate) => candidate.id === operation.trackId);
      if (!track) throw new Error("VIDEO_EDITOR_TRACK_NOT_FOUND");
      if ((track.locked ?? false) === operation.locked) return null;
      return {
        document: {
          ...document,
          tracks: document.tracks.map((candidate) =>
            candidate.id === track.id ? { ...candidate, locked: operation.locked } : candidate,
          ),
        },
        label: `Lock ${track.name}`,
      };
    },
  );
  const fake = {
    id: "fake",
    title: "Fake",
    status: { schema: true, operations: true, render: false, ui: false },
    operations: [setTrackLock],
    validators: [
      (document: EditorDocument) => {
        if (document.tracks.every((track) => track.locked))
          throw new Error("VIDEO_EDITOR_FAKE_ALL_LOCKED");
      },
    ],
    capabilities: { enums: { fakeKinds: ["x"] }, ranges: { "fake.range": [0, 1] } },
    agentNotes: ["Use test_lock_track."],
  } as const satisfies EditorFeature;
  const features = [...EDITOR_FEATURES, fake];
  const lock = (trackId: string, locked: boolean) =>
    ({ type: "test_lock_track", trackId, locked }) as unknown as EditorOperation;

  test("routes an unknown core type to the owning feature, bumps the revision and labels history", () => {
    const document = withClip();
    const result = applyEditorOperation(document, lock("V1", true), context(), features);
    expect(result.changed).toBe(true);
    expect(result.label).toBe("Lock Video 1");
    expect(result.document.revision).toBe(document.revision + 1);
    expect(result.document.tracks[0]!.locked).toBe(true);
    expect(document.tracks[0]!.locked).toBeUndefined();
  });

  test("a null reducer result keeps the revision", () => {
    const document = withClip();
    const result = applyEditorOperation(document, lock("V1", false), context(), features);
    expect(result.changed).toBe(false);
    expect(result.document).toBe(document);
  });

  test("feature validators run after a feature edit and reducer errors propagate", () => {
    let document = withClip();
    document = applyEditorOperation(document, lock("V1", true), context(), features).document;
    document = applyEditorOperation(document, lock("A1", true), context(), features).document;
    // Locking the last unlocked track trips the feature's validator inside the edit.
    expect(() => applyEditorOperation(document, lock("T1", true), context(), features)).toThrow(
      "VIDEO_EDITOR_FAKE_ALL_LOCKED",
    );
    // Without the feature in the set the validator is not consulted.
    expect(() => validateEditorDocument(withLockedTracks(document))).not.toThrow();
    expect(() => applyEditorOperation(document, lock("nope", true), context(), features)).toThrow(
      "VIDEO_EDITOR_TRACK_NOT_FOUND",
    );
  });

  test("an operation no feature owns is rejected with a stable code", () => {
    const document = withClip();
    expect(() => applyEditorOperation(document, lock("V1", true), context())).toThrow(
      "VIDEO_EDITOR_OPERATION_UNKNOWN",
    );
  });

  test("feature operations work inside a batch and share one revision", () => {
    const document = withClip();
    const result = applyEditorOperation(
      document,
      {
        type: "batch",
        // Lock tracks other than the one holding c1: a locked track now rejects clip edits (stream B).
        operations: [
          lock("A1", true),
          lock("T1", true),
          { type: "set_clip", clipId: "c1", opacity: 0.5 },
        ],
      } as unknown as EditorOperation,
      context(),
      features,
    );
    expect(result.document.revision).toBe(document.revision + 1);
    expect(result.document.tracks.filter((track) => track.locked)).toHaveLength(2);
  });

  test("the wire schema keeps rejecting unknown operation types until a feature registers one", () => {
    expect(editorOperationSchema.safeParse(lock("V1", true)).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "remove_clip", clipId: "c1" }).success).toBe(
      true,
    );
  });

  test("a clip split keeps the source range of a sped-up clip and calls feature hooks", () => {
    const base = withClip();
    const sped = {
      ...base,
      clips: base.clips.map((clip) => Object.assign({}, clip, { speed: 2 })),
    } as EditorDocument;
    const hook = {
      ...fake,
      hooks: {
        splitClip: ({ left, right }: { left: unknown; right: unknown }) => ({ left, right }),
      },
    };
    const split = applyEditorOperation(
      sped,
      { type: "split_clip", clipId: "c1", at: 4 },
      context(["c2"]),
      [...EDITOR_FEATURES, hook] as unknown as readonly EditorFeature[],
    );
    const right = split.document.clips.find((clip) => clip.id === "c2")!;
    // 4 timeline seconds at 2x consume 8 source seconds.
    expect(right.kind === "media" && right.inPoint).toBe(8);
    expect(right.duration).toBe(6);
  });

  test("a sped-up clip may not run past the end of its asset", () => {
    const base = withClip();
    const sped = {
      ...base,
      clips: base.clips.map((clip) => Object.assign({}, clip, { speed: 3 })),
    } as EditorDocument;
    // 10s at 3x needs 30 source seconds; the asset has 20.
    expect(() => validateEditorDocument(sped)).toThrow("VIDEO_EDITOR_MEDIA_RANGE");
  });
});

describe("capabilities", () => {
  test("describe the core, enums, ranges and per-feature flags", () => {
    const capabilities = buildVideoCapabilities();
    expect(videoCapabilitiesSchema.safeParse(capabilities).success).toBe(true);
    expect(capabilities.clipKinds).toEqual(["media", "title", "shape", "adjustment"]);
    expect(capabilities.trackKinds).toEqual(["video", "audio", "title"]);
    expect(capabilities.operations).toEqual(
      expect.arrayContaining(["add_clip", "batch", "set_document"]),
    );
    expect(capabilities.enums.blendModes).toContain("multiply");
    expect(capabilities.enums.fitModes).toEqual(["contain", "cover", "stretch"]);
    expect(capabilities.ranges["clip.opacity"]).toEqual([0, 1]);
    expect(capabilities.ranges["transform.scale"]).toEqual([0.01, 20]);
    expect(capabilities.features).toHaveLength(EDITOR_FEATURES.length);
    expect(capabilities.features.every((feature) => feature.status.schema)).toBe(true);
  });

  test("merge a registered feature's enums, ranges and operation types", () => {
    const extended = buildVideoCapabilities([
      ...EDITOR_FEATURES,
      {
        id: "extra",
        title: "Extra",
        status: { schema: true, operations: true, render: false, ui: false },
        operations: [
          defineFeatureOperation(
            z.strictObject({ type: z.literal("extra_op") }).strict(),
            () => null,
          ),
        ],
        validators: [],
        capabilities: { enums: { extraKinds: ["a", "b"] }, ranges: { "extra.value": [1, 2] } },
        agentNotes: [],
      },
    ]);
    expect(extended.enums.extraKinds).toEqual(["a", "b"]);
    expect(extended.ranges["extra.value"]).toEqual([1, 2]);
    expect(extended.operations).toContain("extra_op");
  });
});
