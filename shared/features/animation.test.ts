import { describe, expect, test } from "vitest";
import { buildVideoCapabilities } from "../capabilities";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
  type EditorOperation,
  type MediaClip,
  type VideoAsset,
  type VideoClip,
} from "../editor";
import {
  ANIMATABLE_PROPERTIES,
  animatedPropertyValue,
  evaluateKeyframes,
  splitKeyframeTrack,
  type Keyframe,
} from "./keyframes";
import {
  clampSourceTime,
  clipPlaybackRate,
  clipSourceTime,
  sourceHandleAfter,
  sourceSpan,
} from "./speed";
import {
  TRANSITION_TYPES,
  activeTransition,
  cutPredecessor,
  maxTransitionDuration,
  overlayAlphaForPose,
  transitionPose,
  transitionTailFor,
  type TransitionType,
} from "./transition";

const NOW = "2026-11-02T00:00:00.000Z";
const context = (ids: string[] = []) => {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => ids[index++] ?? `id${index}` };
};

function asset(overrides: Partial<VideoAsset> = {}): VideoAsset {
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
    ...overrides,
  };
}

function apply(
  document: EditorDocument,
  operation: EditorOperation,
  ids: string[] = [],
): EditorDocument {
  return applyEditorOperation(document, operation, context(ids)).document;
}

function reject(document: EditorDocument, operation: EditorOperation): string {
  try {
    applyEditorOperation(document, operation, context());
  } catch (error) {
    return (error as Error).message;
  }
  return "no error";
}

const mediaClip = (document: EditorDocument, id: string) => {
  const clip = document.clips.find((candidate) => candidate.id === id);
  if (!clip || clip.kind !== "media") throw new Error(`no media clip ${id}`);
  return clip;
};

/** One 10s clip c1 at 0..10 using 0..10 of a 20s asset. */
function single(): EditorDocument {
  const document = { ...defaultEditorDocument(NOW), assets: [asset()] };
  return apply(
    document,
    { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 10 },
    ["c1"],
  );
}

/** c1 0..5 (source 0..5) then c2 5..10 (source 8..13) from a 20s asset: c1 has 15s of handle. */
function cut(): EditorDocument {
  let document = { ...defaultEditorDocument(NOW), assets: [asset()] };
  document = apply(
    document,
    { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 5 },
    ["c1"],
  );
  return apply(
    document,
    { type: "add_clip", trackId: "V1", assetId: "a", start: 5, inPoint: 8, duration: 5 },
    ["c2"],
  );
}

describe("keyframe operations", () => {
  test("set_keyframe adds sorted keyframes and updates one at the same time", () => {
    let document = single();
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 4,
      value: 1,
    });
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 0,
      value: 0,
      easing: "quad-out",
    });
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 4,
      value: 0.5,
    });
    expect(document.clips[0]!.keyframes!.opacity).toEqual([
      { t: 0, value: 0, easing: "quad-out" },
      { t: 4, value: 0.5, easing: "linear" },
    ]);
    expect(() => validateEditorDocument(document)).not.toThrow();
  });

  test("bezier and steps parameters are stored only with their easing", () => {
    let document = single();
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "transform.x",
      t: 0,
      value: -1,
      easing: "bezier",
      bezier: [0.2, 0.8, 0.4, 1],
    });
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "transform.x",
      t: 5,
      value: 1,
      easing: "steps",
      steps: 6,
    });
    const frames = document.clips[0]!.keyframes!["transform.x"]!;
    expect(frames[0]).toMatchObject({ easing: "bezier", bezier: [0.2, 0.8, 0.4, 1] });
    expect(frames[1]).toMatchObject({ easing: "steps", steps: 6 });
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "transform.x",
      t: 0,
      value: -1,
      easing: "linear",
    });
    expect(document.clips[0]!.keyframes!["transform.x"]![0]).toEqual({
      t: 0,
      value: -1,
      easing: "linear",
    });
  });

  test("rejections carry their own codes", () => {
    const document = single();
    expect(
      reject(document, {
        type: "set_keyframe",
        clipId: "c1",
        property: "nonsense",
        t: 0,
        value: 0,
      }),
    ).toBe("VIDEO_EDITOR_KEYFRAME_PROPERTY");
    expect(
      reject(document, { type: "set_keyframe", clipId: "c1", property: "opacity", t: 0, value: 2 }),
    ).toBe("VIDEO_EDITOR_KEYFRAME_VALUE");
    expect(
      reject(document, {
        type: "set_keyframe",
        clipId: "c1",
        property: "opacity",
        t: 11,
        value: 1,
      }),
    ).toBe("VIDEO_EDITOR_KEYFRAME_TIME");
    expect(
      reject(document, {
        type: "set_keyframe",
        clipId: "nope",
        property: "opacity",
        t: 0,
        value: 1,
      }),
    ).toBe("VIDEO_EDITOR_CLIP_NOT_FOUND");
    expect(
      reject(document, { type: "remove_keyframe", clipId: "c1", property: "opacity", t: 1 }),
    ).toBe("VIDEO_EDITOR_KEYFRAME_NOT_FOUND");
    const titled = apply(document, { type: "add_title", text: "Hi", start: 0, duration: 3 }, [
      "t1",
    ]);
    expect(
      reject(titled, { type: "set_keyframe", clipId: "t1", property: "volume", t: 0, value: 1 }),
    ).toBe("VIDEO_EDITOR_KEYFRAME_PROPERTY");
    expect(
      apply(titled, {
        type: "set_keyframe",
        clipId: "t1",
        property: "opacity",
        t: 0,
        value: 0.2,
      }).clips.find((clip) => clip.id === "t1")!.keyframes,
    ).toBeDefined();
    // The wire schema rejects absurd numbers before the reducer runs.
    expect(
      editorOperationSchema.safeParse({
        type: "set_keyframe",
        clipId: "c1",
        property: "opacity",
        t: 0,
        value: 5_000_000,
      }).success,
    ).toBe(false);
  });

  test("a repeated identical keyframe is a no-op and keeps the revision", () => {
    const document = apply(single(), {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 1,
      value: 0.5,
    });
    const again = applyEditorOperation(
      document,
      { type: "set_keyframe", clipId: "c1", property: "opacity", t: 1, value: 0.5 },
      context(),
    );
    expect(again.changed).toBe(false);
  });

  test("remove_keyframe drops the track and the field when the last keyframe goes", () => {
    let document = single();
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 1,
      value: 0.5,
    });
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 3,
      value: 1,
    });
    document = apply(document, {
      type: "remove_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 1,
    });
    expect(document.clips[0]!.keyframes!.opacity).toHaveLength(1);
    document = apply(document, {
      type: "remove_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 3,
    });
    expect("keyframes" in document.clips[0]!).toBe(false);
  });

  test("move_keyframe re-times, changes value and refuses a collision", () => {
    let document = single();
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 1,
      value: 0,
    });
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 3,
      value: 1,
    });
    expect(
      reject(document, {
        type: "move_keyframe",
        clipId: "c1",
        property: "opacity",
        from: 1,
        to: 3,
      }),
    ).toBe("VIDEO_EDITOR_KEYFRAME_ORDER");
    document = apply(document, {
      type: "move_keyframe",
      clipId: "c1",
      property: "opacity",
      from: 1,
      to: 6,
      value: 0.25,
    });
    expect(document.clips[0]!.keyframes!.opacity!.map((frame) => [frame.t, frame.value])).toEqual([
      [3, 1],
      [6, 0.25],
    ]);
  });

  test("set_clip_keyframes replaces everything and null clears", () => {
    let document = single();
    document = apply(document, {
      type: "set_clip_keyframes",
      clipId: "c1",
      keyframes: {
        "transform.scale": [
          { t: 4, value: 2, easing: "linear" },
          { t: 0, value: 1, easing: "cubic-out" },
        ],
        opacity: [{ t: 0, value: 0.5, easing: "linear" }],
      },
    });
    expect(document.clips[0]!.keyframes!["transform.scale"]!.map((frame) => frame.t)).toEqual([
      0, 4,
    ]);
    document = apply(document, { type: "set_clip_keyframes", clipId: "c1", keyframes: null });
    expect("keyframes" in document.clips[0]!).toBe(false);
    expect(
      reject(document, {
        type: "set_clip_keyframes",
        clipId: "c1",
        keyframes: { bogus: [{ t: 0, value: 0, easing: "linear" }] },
      }),
    ).toBe("VIDEO_EDITOR_KEYFRAME_PROPERTY");
  });

  test("operations compose inside a batch with one revision and apply in order", () => {
    const document = single();
    const result = applyEditorOperation(
      document,
      {
        type: "batch",
        operations: [
          { type: "set_keyframe", clipId: "c1", property: "opacity", t: 0, value: 0 },
          { type: "set_keyframe", clipId: "c1", property: "opacity", t: 2, value: 1 },
          { type: "add_transition", clipId: "c1", edge: "in", transitionType: "fade", duration: 1 },
          { type: "set_clip_speed", clipId: "c1", speed: 2 },
        ],
      },
      context(),
    );
    expect(result.document.revision).toBe(document.revision + 1);
    const clip = mediaClip(result.document, "c1");
    expect(clip.keyframes!.opacity).toHaveLength(2);
    expect(clip.transition!.in!.type).toBe("fade");
    expect(clip.speed).toBe(2);
    expect(clip.duration).toBe(5);
  });
});

describe("keyframe evaluation", () => {
  const frames: Keyframe[] = [
    { t: 1, value: 10, easing: "linear" },
    { t: 3, value: 30, easing: "hold" },
    { t: 5, value: 0, easing: "quad-in" },
  ];

  test("holds before the first and after the last keyframe", () => {
    expect(evaluateKeyframes(frames, 0)).toBe(10);
    expect(evaluateKeyframes(frames, 9)).toBe(0);
    expect(evaluateKeyframes([{ t: 2, value: 7, easing: "linear" }], 0)).toBe(7);
  });

  test("interpolates each segment with the easing of the keyframe it starts at", () => {
    expect(evaluateKeyframes(frames, 2)).toBeCloseTo(20, 9);
    expect(evaluateKeyframes(frames, 3)).toBe(30);
    expect(evaluateKeyframes(frames, 4.9)).toBe(30); // hold until the next keyframe
    expect(evaluateKeyframes(frames, 5)).toBe(0);
    const eased: Keyframe[] = [
      { t: 0, value: 0, easing: "quad-in" },
      { t: 2, value: 4, easing: "linear" },
    ];
    expect(evaluateKeyframes(eased, 1)).toBeCloseTo(1, 9); // 4 * 0.5^2
  });

  test("a clip value is clamped to the property range and falls back to the static value", () => {
    const document = apply(single(), {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 0,
      value: 0.5,
    });
    const clip = document.clips[0]!;
    expect(animatedPropertyValue(clip, "opacity", 5)).toBe(0.5);
    expect(animatedPropertyValue(single().clips[0]!, "opacity", 5)).toBe(1);
    expect(animatedPropertyValue(single().clips[0]!, "transform.scale", 5)).toBe(1);
    const wild = {
      ...clip,
      keyframes: { opacity: [{ t: 0, value: 900, easing: "linear" as const }] },
    } as VideoClip;
    expect(animatedPropertyValue(wild, "opacity", 0)).toBe(1);
  });

  test("the animatable list covers transform, opacity, volume and filters with ranges", () => {
    const paths = ANIMATABLE_PROPERTIES.map((property) => property.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        "opacity",
        "volume",
        "transform.x",
        "transform.scale",
        "filters.blur",
      ]),
    );
    expect(new Set(paths).size).toBe(paths.length);
    const capabilities = buildVideoCapabilities();
    expect(capabilities.enums.animatableProperties).toEqual(paths);
    expect(capabilities.ranges["animate.transform.scale"]).toEqual([0.01, 20]);
    expect(capabilities.enums.easings!.length).toBeGreaterThanOrEqual(30);
  });
});

describe("split keeps animation continuous", () => {
  test("a linear ramp is cut into two ramps that meet at the same value", () => {
    let document = single();
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 0,
      value: 0,
    });
    document = apply(document, {
      type: "set_keyframe",
      clipId: "c1",
      property: "opacity",
      t: 10,
      value: 1,
    });
    document = apply(document, { type: "split_clip", clipId: "c1", at: 4 }, ["c2"]);
    const left = document.clips.find((clip) => clip.id === "c1")!;
    const right = document.clips.find((clip) => clip.id === "c2")!;
    expect(left.keyframes!.opacity!.map((frame) => [frame.t, frame.value])).toEqual([
      [0, 0],
      [4, 0.4],
    ]);
    expect(right.keyframes!.opacity!.map((frame) => [frame.t, frame.value])).toEqual([
      [0, 0.4],
      [6, 1],
    ]);
    for (const time of [0, 1, 2, 3, 3.999]) {
      expect(animatedPropertyValue(left, "opacity", time)).toBeCloseTo(time / 10, 6);
    }
    for (const time of [0, 1, 3, 6]) {
      expect(animatedPropertyValue(right, "opacity", time)).toBeCloseTo((4 + time) / 10, 6);
    }
    expect(() => validateEditorDocument(document)).not.toThrow();
  });

  test("keyframes entirely before or after the cut stay as a held value on the right or left", () => {
    const track: Keyframe[] = [
      { t: 1, value: 5, easing: "linear" },
      { t: 2, value: 9, easing: "linear" },
    ];
    const afterAll = splitKeyframeTrack(track, 6);
    expect(afterAll.left).toEqual(track);
    expect(afterAll.right).toEqual([{ t: 0, value: 9, easing: "linear" }]);
    const beforeAll = splitKeyframeTrack(track, 0.5);
    expect(beforeAll.left).toEqual([{ t: 0.5, value: 5, easing: "linear" }]);
    expect(beforeAll.right.map((frame) => [frame.t, frame.value])).toEqual([
      [0.5, 5],
      [1.5, 9],
    ]);
  });

  test("a keyframe exactly on the cut is shared by both sides", () => {
    const track: Keyframe[] = [
      { t: 0, value: 0, easing: "linear" },
      { t: 4, value: 1, easing: "cubic-in" },
      { t: 8, value: 0, easing: "linear" },
    ];
    const { left, right } = splitKeyframeTrack(track, 4);
    expect(left.map((frame) => frame.t)).toEqual([0, 4]);
    expect(right.map((frame) => [frame.t, frame.value, frame.easing])).toEqual([
      [0, 1, "cubic-in"],
      [4, 0, "linear"],
    ]);
  });

  test("the cut value is exact for eased segments and the segment keeps its easing", () => {
    const track: Keyframe[] = [
      { t: 0, value: 0, easing: "quad-in" },
      { t: 10, value: 100, easing: "linear" },
    ];
    const { left, right } = splitKeyframeTrack(track, 5);
    expect(evaluateKeyframes(left, 5)).toBeCloseTo(25, 9); // 100 * 0.5^2
    expect(evaluateKeyframes(right, 0)).toBeCloseTo(25, 9);
    expect(right[0]!.easing).toBe("quad-in");
    expect(evaluateKeyframes(right, 5)).toBe(100);
  });

  test("a clip without keyframes splits unchanged", () => {
    const document = apply(single(), { type: "split_clip", clipId: "c1", at: 4 }, ["c2"]);
    expect("keyframes" in document.clips[0]!).toBe(false);
    expect("keyframes" in document.clips[1]!).toBe(false);
  });
});

describe("speed and reverse", () => {
  test("the time map is forward, mirrored for reverse and clamped", () => {
    const clip = { inPoint: 2, duration: 4, speed: 2 };
    expect(clipSourceTime(clip, 0)).toBe(2);
    expect(clipSourceTime(clip, 1)).toBe(4);
    expect(clipSourceTime(clip, 4)).toBe(10);
    expect(clipSourceTime({ ...clip, reverse: true }, 0)).toBe(10);
    expect(clipSourceTime({ ...clip, reverse: true }, 1)).toBe(8);
    expect(clipSourceTime({ ...clip, reverse: true }, 4)).toBe(2);
    expect(clipSourceTime({ ...clip, reverse: true }, 6)).toBe(0); // tail past the end clamps at zero
    expect(clipPlaybackRate({})).toBe(1);
    expect(sourceSpan(clip)).toBe(8);
    expect(clampSourceTime(25, 20)).toBeLessThan(20);
    expect(clampSourceTime(-3, 20)).toBe(0);
    expect(clampSourceTime(5, null)).toBe(5);
  });

  test("set_clip_speed keeps the source range by default and rescales the duration", () => {
    let document = apply(single(), { type: "set_clip_speed", clipId: "c1", speed: 2 });
    let clip = mediaClip(document, "c1");
    expect(clip).toMatchObject({ speed: 2, duration: 5, inPoint: 0 });
    document = apply(document, { type: "set_clip_speed", clipId: "c1", speed: 0.5 });
    clip = mediaClip(document, "c1");
    expect(clip.duration).toBe(20);
    expect(
      editorOperationSchema.safeParse({ type: "set_clip_speed", clipId: "c1", speed: 11 }).success,
    ).toBe(false);
    expect(
      editorOperationSchema.safeParse({ type: "set_clip_speed", clipId: "c1", speed: 0.05 })
        .success,
    ).toBe(false);
    document = apply(document, { type: "set_clip_speed", clipId: "c1", speed: 1 });
    clip = mediaClip(document, "c1");
    expect("speed" in clip).toBe(false);
    expect(clip.duration).toBe(10);
  });

  test("keep:'duration' consumes more source and is bounded by the asset", () => {
    const document = single();
    expect(
      mediaClip(
        apply(document, { type: "set_clip_speed", clipId: "c1", speed: 2, keep: "duration" }),
        "c1",
      ),
    ).toMatchObject({
      speed: 2,
      duration: 10,
    });
    // 10s at 3x needs 30 source seconds; the asset has 20.
    expect(
      reject(document, { type: "set_clip_speed", clipId: "c1", speed: 3, keep: "duration" }),
    ).toBe("VIDEO_EDITOR_MEDIA_RANGE");
  });

  test("slowing a clip into the next one is an overlap and is refused", () => {
    const document = cut();
    expect(reject(document, { type: "set_clip_speed", clipId: "c1", speed: 0.5 })).toBe(
      "VIDEO_EDITOR_OVERLAP",
    );
    expect(
      mediaClip(apply(document, { type: "set_clip_speed", clipId: "c1", speed: 2 }), "c1").duration,
    ).toBe(2.5);
  });

  test("a clip too short to hold the speed is refused with its own code", () => {
    const document = apply(single(), {
      type: "trim_clip",
      clipId: "c1",
      inPoint: 0,
      duration: 0.1,
    });
    expect(reject(document, { type: "set_clip_speed", clipId: "c1", speed: 10 })).toBe(
      "VIDEO_EDITOR_SPEED_DURATION",
    );
  });

  test("images and titles cannot be retimed; audio cannot be reversed", () => {
    let document = {
      ...defaultEditorDocument(NOW),
      assets: [
        asset(),
        asset({ id: "img", kind: "image", name: "p.png", duration: null, mime: "image/png" }),
        asset({ id: "snd", kind: "audio", name: "s.mp3", mime: "audio/mpeg" }),
      ],
    };
    document = apply(
      document,
      { type: "add_clip", trackId: "V1", assetId: "img", start: 0, duration: 3 },
      ["i1"],
    );
    document = apply(
      document,
      { type: "add_clip", trackId: "A1", assetId: "snd", start: 0, duration: 3 },
      ["s1"],
    );
    document = apply(document, { type: "add_title", text: "Hi", start: 0, duration: 3 }, ["t1"]);
    expect(reject(document, { type: "set_clip_speed", clipId: "i1", speed: 2 })).toBe(
      "VIDEO_EDITOR_CLIP_KIND",
    );
    expect(reject(document, { type: "set_clip_speed", clipId: "t1", speed: 2 })).toBe(
      "VIDEO_EDITOR_CLIP_KIND",
    );
    expect(reject(document, { type: "set_clip_reverse", clipId: "s1", reverse: true })).toBe(
      "VIDEO_EDITOR_REVERSE_UNSUPPORTED",
    );
    expect(
      mediaClip(apply(document, { type: "set_clip_speed", clipId: "s1", speed: 2 }), "s1").speed,
    ).toBe(2);
  });

  test("set_clip_reverse toggles and clears the flag", () => {
    let document = apply(single(), { type: "set_clip_reverse", clipId: "c1", reverse: true });
    expect(mediaClip(document, "c1").reverse).toBe(true);
    expect(
      applyEditorOperation(
        document,
        { type: "set_clip_reverse", clipId: "c1", reverse: true },
        context(),
      ).changed,
    ).toBe(false);
    document = apply(document, { type: "set_clip_reverse", clipId: "c1", reverse: false });
    expect("reverse" in mediaClip(document, "c1")).toBe(false);
  });

  test("trim and validation honour speed through sourceSpan", () => {
    const sped = apply(single(), {
      type: "set_clip_speed",
      clipId: "c1",
      speed: 2,
      keep: "duration",
    });
    // 10s at 2x = 20 source seconds = the whole asset; moving the in-point forward overruns it.
    expect(reject(sped, { type: "trim_clip", clipId: "c1", inPoint: 1, duration: 10 })).toBe(
      "VIDEO_EDITOR_MEDIA_RANGE",
    );
    expect(
      mediaClip(apply(sped, { type: "trim_clip", clipId: "c1", inPoint: 4, duration: 8 }), "c1")
        .inPoint,
    ).toBe(4);
  });

  test("splitting a sped-up clip maps the source range; a reversed split swaps the halves", () => {
    const sped = apply(single(), {
      type: "set_clip_speed",
      clipId: "c1",
      speed: 2,
      keep: "duration",
    });
    const split = apply(sped, { type: "split_clip", clipId: "c1", at: 4 }, ["c2"]);
    expect(mediaClip(split, "c1")).toMatchObject({ inPoint: 0, duration: 4, speed: 2 });
    expect(mediaClip(split, "c2")).toMatchObject({ inPoint: 8, duration: 6, speed: 2 });
    // Reverse: the earlier timeline part plays the later source.
    const reversed = apply(sped, { type: "set_clip_reverse", clipId: "c1", reverse: true });
    const cutReversed = apply(reversed, { type: "split_clip", clipId: "c1", at: 4 }, ["c2"]);
    const left = mediaClip(cutReversed, "c1");
    const right = mediaClip(cutReversed, "c2");
    expect(left).toMatchObject({ duration: 4, inPoint: 12, reverse: true });
    expect(right).toMatchObject({ duration: 6, inPoint: 0, reverse: true });
    // The picture is continuous across the cut and the whole range is still covered.
    expect(clipSourceTime(left, left.duration)).toBeCloseTo(clipSourceTime(right, 0), 9);
    expect(clipSourceTime(left, 0)).toBeCloseTo(clipSourceTime(mediaClip(reversed, "c1"), 0), 9);
    expect(clipSourceTime(right, right.duration)).toBeCloseTo(0, 9);
    expect(() => validateEditorDocument(cutReversed)).not.toThrow();
  });

  test("spare source after a clip follows speed and direction", () => {
    const document = cut();
    const first = mediaClip(document, "c1");
    expect(sourceHandleAfter(first, 20, false)).toBe(15);
    expect(sourceHandleAfter({ ...first, speed: 2 } as MediaClip, 20, false)).toBe(5); // (20 - 10) / 2
    expect(sourceHandleAfter({ ...first, inPoint: 6, reverse: true } as MediaClip, 20, false)).toBe(
      6,
    );
    expect(sourceHandleAfter(first, null, false)).toBe(Number.POSITIVE_INFINITY);
    expect(sourceHandleAfter(first, 20, true)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("transitions", () => {
  test("add_transition on a lone clip defaults to 0.5s and replaces on the same edge", () => {
    let document = apply(single(), {
      type: "add_transition",
      clipId: "c1",
      edge: "in",
      transitionType: "wipe-left",
    });
    expect(mediaClip(document, "c1").transition).toEqual({
      in: { type: "wipe-left", duration: 0.5, easing: "ease-in-out" },
    });
    document = apply(document, {
      type: "add_transition",
      clipId: "c1",
      edge: "out",
      transitionType: "fade",
      duration: 2,
      easing: "linear",
    });
    expect(mediaClip(document, "c1").transition!.out).toEqual({
      type: "fade",
      duration: 2,
      easing: "linear",
    });
    document = apply(document, {
      type: "update_transition",
      clipId: "c1",
      edge: "in",
      duration: 1,
    });
    expect(mediaClip(document, "c1").transition!.in).toMatchObject({
      type: "wipe-left",
      duration: 1,
    });
    document = apply(document, { type: "remove_transition", clipId: "c1", edge: "in" });
    expect(mediaClip(document, "c1").transition).toEqual({
      out: { type: "fade", duration: 2, easing: "linear" },
    });
    document = apply(document, { type: "remove_transition", clipId: "c1", edge: "out" });
    expect("transition" in mediaClip(document, "c1")).toBe(false);
    expect(() => validateEditorDocument(document)).not.toThrow();
  });

  test("every shipped type is accepted by the wire schema and published", () => {
    expect(TRANSITION_TYPES.length).toBeGreaterThanOrEqual(10);
    for (const transitionType of TRANSITION_TYPES) {
      expect(
        editorOperationSchema.safeParse({
          type: "add_transition",
          clipId: "c1",
          edge: "in",
          transitionType,
        }).success,
      ).toBe(true);
    }
    expect(buildVideoCapabilities().enums.transitionTypes).toEqual([...TRANSITION_TYPES]);
  });

  test("durations are validated against the clip and the other edge", () => {
    const document = single();
    expect(
      reject(document, {
        type: "add_transition",
        clipId: "c1",
        edge: "in",
        transitionType: "fade",
        duration: 10.5,
      }),
    ).toBe("VIDEO_EDITOR_TRANSITION_DURATION");
    const withOut = apply(document, {
      type: "add_transition",
      clipId: "c1",
      edge: "out",
      transitionType: "fade",
      duration: 6,
    });
    expect(
      reject(withOut, {
        type: "add_transition",
        clipId: "c1",
        edge: "in",
        transitionType: "fade",
        duration: 5,
      }),
    ).toBe("VIDEO_EDITOR_TRANSITION_DURATION");
    expect(maxTransitionDuration(withOut, withOut.clips[0]!, "in")).toBe(4);
  });

  test("the default duration shrinks to fit the clip", () => {
    const document = apply(single(), {
      type: "trim_clip",
      clipId: "c1",
      inPoint: 0,
      duration: 0.3,
    });
    const result = apply(document, {
      type: "add_transition",
      clipId: "c1",
      edge: "in",
      transitionType: "fade",
    });
    expect(mediaClip(result, "c1").transition!.in!.duration).toBe(0.3);
  });

  test("not-found and target errors", () => {
    const document = single();
    expect(
      reject(document, { type: "update_transition", clipId: "c1", edge: "in", duration: 1 }),
    ).toBe("VIDEO_EDITOR_TRANSITION_NOT_FOUND");
    expect(reject(document, { type: "remove_transition", clipId: "c1", edge: "out" })).toBe(
      "VIDEO_EDITOR_TRANSITION_NOT_FOUND",
    );
    let withAudio = {
      ...defaultEditorDocument(NOW),
      assets: [asset({ id: "snd", kind: "audio", name: "s.mp3", mime: "audio/mpeg" })],
    };
    withAudio = apply(
      withAudio,
      { type: "add_clip", trackId: "A1", assetId: "snd", start: 0, duration: 3 },
      ["s1"],
    );
    expect(
      reject(withAudio, {
        type: "add_transition",
        clipId: "s1",
        edge: "in",
        transitionType: "fade",
      }),
    ).toBe("VIDEO_EDITOR_TRANSITION_TARGET");
  });

  test("a cut transition needs spare source on the outgoing clip", () => {
    const document = cut();
    expect(cutPredecessor(document, document.clips[1]!)?.id).toBe("c1");
    const ok = apply(document, {
      type: "add_transition",
      clipId: "c2",
      edge: "in",
      transitionType: "dissolve",
      duration: 2,
    });
    expect(mediaClip(ok, "c2").transition!.in!.duration).toBe(2);
    // c1 plays source 15..20 of 20: no spare source after it.
    const noHandle = apply(document, { type: "trim_clip", clipId: "c1", inPoint: 15, duration: 5 });
    expect(
      reject(noHandle, {
        type: "add_transition",
        clipId: "c2",
        edge: "in",
        transitionType: "fade",
        duration: 1,
      }),
    ).toBe("VIDEO_EDITOR_TRANSITION_HANDLE");
    // With 0.4s spare the default shortens and a longer request fails.
    const little = apply(document, { type: "trim_clip", clipId: "c1", inPoint: 14.6, duration: 5 });
    expect(
      reject(little, {
        type: "add_transition",
        clipId: "c2",
        edge: "in",
        transitionType: "fade",
        duration: 0.5,
      }),
    ).toBe("VIDEO_EDITOR_TRANSITION_HANDLE");
    expect(
      mediaClip(
        apply(little, { type: "add_transition", clipId: "c2", edge: "in", transitionType: "fade" }),
        "c2",
      ).transition!.in!.duration,
    ).toBe(0.4);
    // A reversed outgoing clip uses the spare source BEFORE its in-point: c1 starts at 0.
    const reversed = apply(document, { type: "set_clip_reverse", clipId: "c1", reverse: true });
    expect(
      reject(reversed, {
        type: "add_transition",
        clipId: "c2",
        edge: "in",
        transitionType: "fade",
        duration: 1,
      }),
    ).toBe("VIDEO_EDITOR_TRANSITION_HANDLE");
  });

  test("titles and images have no source limit", () => {
    let titles = apply(
      defaultEditorDocument(NOW),
      { type: "add_title", text: "A", start: 0, duration: 2 },
      ["t1"],
    );
    titles = apply(titles, { type: "add_title", text: "B", start: 2, duration: 2 }, ["t2"]);
    const result = apply(titles, {
      type: "add_transition",
      clipId: "t2",
      edge: "in",
      transitionType: "fade",
      duration: 1.5,
    });
    expect(result.clips.find((clip) => clip.id === "t2")!.transition!.in!.duration).toBe(1.5);
  });

  test("a split makes a plain cut and distributes the edges", () => {
    let document = apply(single(), {
      type: "add_transition",
      clipId: "c1",
      edge: "in",
      transitionType: "fade",
      duration: 1,
    });
    document = apply(document, {
      type: "add_transition",
      clipId: "c1",
      edge: "out",
      transitionType: "iris",
      duration: 1,
    });
    document = apply(document, { type: "split_clip", clipId: "c1", at: 5 }, ["c2"]);
    expect(Object.keys(mediaClip(document, "c1").transition!)).toEqual(["in"]);
    expect(Object.keys(mediaClip(document, "c2").transition!)).toEqual(["out"]);
    document = apply(single(), {
      type: "add_transition",
      clipId: "c1",
      edge: "in",
      transitionType: "fade",
      duration: 1,
    });
    document = apply(document, { type: "split_clip", clipId: "c1", at: 5 }, ["c2"]);
    expect("transition" in mediaClip(document, "c2")).toBe(false);
  });

  test("activeTransition and transitionTailFor follow the windows", () => {
    let document = apply(cut(), {
      type: "add_transition",
      clipId: "c2",
      edge: "in",
      transitionType: "fade",
      duration: 1,
    });
    document = apply(document, {
      type: "add_transition",
      clipId: "c2",
      edge: "out",
      transitionType: "fade",
      duration: 2,
      easing: "linear",
    });
    const c2 = document.clips.find((clip) => clip.id === "c2")!;
    expect(activeTransition(c2, 0.5)).toMatchObject({ edge: "in" });
    expect(activeTransition(c2, 2)).toBeNull();
    expect(activeTransition(c2, 4)).toMatchObject({ edge: "out" });
    expect(activeTransition(c2, 4)!.progress).toBeCloseTo(0.5, 6);
    expect(transitionTailFor(document, c2, 5.5)?.outgoing.id).toBe("c1");
    expect(transitionTailFor(document, c2, 6.5)).toBeNull();
    expect(transitionTailFor(document, c2, 4)).toBeNull();
  });

  test("every type starts hidden and ends settled, and leaves cleanly", () => {
    for (const type of TRANSITION_TYPES as readonly TransitionType[]) {
      const start = transitionPose(type, "in", 0, "edge");
      const hiddenAtStart =
        overlayAlphaForPose(start) === 0 ||
        Math.hypot(start.offsetX, start.offsetY) >= 1 ||
        (start.tint !== null && start.tint.amount >= 1);
      expect(hiddenAtStart, `${type} hidden at 0`).toBe(true);
      const end = transitionPose(type, "in", 1, "edge");
      expect(overlayAlphaForPose(end), `${type} visible at 1`).toBeGreaterThan(0.99);
      expect(
        end.offsetX === 0 && end.offsetY === 0 && end.scale === 1,
        `${type} in place at 1`,
      ).toBe(true);
      const settledOut = transitionPose(type, "out", 0, "edge");
      expect(overlayAlphaForPose(settledOut), `${type} visible at out 0`).toBeGreaterThan(0.99);
      const gone = transitionPose(type, "out", 1, "edge");
      const goneByOffset = Math.hypot(gone.offsetX, gone.offsetY) >= 1;
      expect(
        overlayAlphaForPose(gone) < 0.01 || goneByOffset || (gone.tint?.amount ?? 0) >= 1,
        `${type} gone at out 1`,
      ).toBe(true);
    }
  });

  test("specific poses", () => {
    expect(transitionPose("fade", "in", 0.25).alpha).toBe(0.25);
    expect(transitionPose("fade", "out", 0.25, "cross").alpha).toBe(1);
    expect(transitionPose("slide-left", "in", 0.25)).toMatchObject({ offsetX: 0.75, offsetY: 0 });
    expect(transitionPose("push-left", "out", 0.25, "cross")).toMatchObject({ offsetX: -0.25 });
    expect(transitionPose("slide-left", "out", 0.25, "cross").offsetX).toBe(0);
    expect(transitionPose("wipe-right", "in", 0.4).reveal).toEqual({
      kind: "rect",
      x0: 0,
      x1: 0.4,
      y0: 0,
      y1: 1,
    });
    expect(transitionPose("wipe-up", "in", 0.4).reveal).toEqual({
      kind: "rect",
      x0: 0,
      x1: 1,
      y0: 0.6,
      y1: 1,
    });
    expect(transitionPose("iris", "in", 0.5).reveal).toEqual({ kind: "circle", radius: 0.5 });
    expect(transitionPose("dip-black", "in", 0.25, "cross").alpha).toBe(0);
    expect(transitionPose("dip-black", "out", 0.25, "cross").tint).toEqual({
      color: "#000000",
      amount: 0.5,
    });
    expect(transitionPose("dip-white", "in", 0.75, "cross").tint).toEqual({
      color: "#ffffff",
      amount: 0.5,
    });
    expect(transitionPose("zoom-in", "in", 0).scale).toBeCloseTo(0.3, 9);
  });
});

describe("v1 compatibility", () => {
  test("clips without any of the new fields stay valid and unchanged by the new features", () => {
    const document = single();
    const clip = document.clips[0]!;
    for (const key of ["keyframes", "transition", "speed", "reverse"])
      expect(key in clip).toBe(false);
    expect(() => validateEditorDocument(document)).not.toThrow();
    const split = apply(document, { type: "split_clip", clipId: "c1", at: 3 }, ["c2"]);
    for (const clipSplit of split.clips) {
      for (const key of ["keyframes", "transition", "speed", "reverse"])
        expect(key in clipSplit).toBe(false);
    }
  });

  test("legacy easing names and bezier stored by phase 0 still validate", () => {
    const document = single();
    const stored = {
      ...document,
      clips: document.clips.map((clip) =>
        Object.assign({}, clip, {
          keyframes: {
            opacity: [
              { t: 0, value: 0, easing: "ease-in" },
              { t: 1, value: 1, easing: "bezier", bezier: [0.1, 0, 0.9, 1] },
              { t: 2, value: 0, easing: "hold" },
            ],
          },
          transition: { in: { type: "dissolve", duration: 1, easing: "ease-in-out" } },
        }),
      ),
    } as unknown as EditorDocument;
    expect(() => validateEditorDocument(stored)).not.toThrow();
  });
});
