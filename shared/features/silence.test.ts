import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  type EditorDocument,
  type EditorOperation,
  type MediaClip,
  type VideoAsset,
} from "../editor";
import { MAX_SILENCE_SPANS, planSilenceCuts } from "./silence-ops";

const NOW = "2026-11-04T00:00:00.000Z";
let counter = 0;
const context = () => ({ now: NOW, actor: "agent" as const, id: () => `n${++counter}` });

function asset(): VideoAsset {
  return {
    id: "a",
    kind: "video",
    name: "talk",
    mime: "video/mp4",
    bytes: 1,
    duration: 60,
    width: 640,
    height: 360,
    missing: false,
    source: { kind: "store", key: "k" },
  };
}

function apply(document: EditorDocument, operation: EditorOperation) {
  return applyEditorOperation(document, operation, context());
}

function expectTitleNotMedia(document: EditorDocument) {
  const title = document.clips.find((clip) => clip.kind === "title")!;
  expect(() =>
    apply(document, {
      type: "remove_silences",
      clipId: title.id,
      spans: [{ start: 20.5, end: 21.5 }],
    }),
  ).toThrow("VIDEO_EDITOR_CLIP_KIND");
}

/** A clip at 2s..12s of the source starting at 5s, plus a later clip at 14s on the same track. */
function seeded(extra: Partial<MediaClip> = {}): EditorDocument {
  counter = 0;
  let document: EditorDocument = { ...defaultEditorDocument(NOW), assets: [asset()] };
  document = apply(document, {
    type: "add_clip",
    trackId: "V1",
    assetId: "a",
    start: 2,
    duration: 10,
    inPoint: 5,
  }).document;
  document = apply(document, {
    type: "add_clip",
    trackId: "V1",
    assetId: "a",
    start: 14,
    duration: 3,
    inPoint: 40,
  }).document;
  if (Object.keys(extra).length > 0) {
    document = {
      ...document,
      clips: document.clips.map((clip) =>
        clip.start === 2 ? ({ ...clip, ...extra } as typeof clip) : clip,
      ),
    };
  }
  return document;
}

const firstId = (document: EditorDocument) => document.clips.find((clip) => clip.start === 2)!.id;

const onTrack = (document: EditorDocument) =>
  document.clips
    .filter((clip): clip is MediaClip => clip.kind === "media")
    .sort((a, b) => a.start - b.start)
    .map((clip) => ({ start: clip.start, duration: clip.duration, inPoint: clip.inPoint }));

describe("remove_silences", () => {
  test("cuts the spans out and closes the gaps, moving later clips earlier", () => {
    const document = seeded();
    const clipId = firstId(document);
    const result = apply(document, {
      type: "remove_silences",
      clipId,
      spans: [
        { start: 8, end: 9 },
        { start: 4, end: 5 },
      ],
    });
    expect(result.changed).toBe(true);
    expect(result.document.revision).toBe(document.revision + 1);
    expect(onTrack(result.document)).toEqual([
      { start: 2, duration: 2, inPoint: 5 },
      { start: 4, duration: 3, inPoint: 8 }, // source 5 + (5 - 2)
      { start: 7, duration: 3, inPoint: 12 }, // source 5 + (9 - 2)
      { start: 12, duration: 3, inPoint: 40 }, // the later clip moved up by the 2 s removed
    ]);
    expect(result.label).toBe("Remove 2 silences (2.0s)");
    // The first piece keeps the original clip id.
    expect(result.document.clips.some((clip) => clip.id === clipId && clip.start === 2)).toBe(true);
  });

  test("without ripple the gaps stay", () => {
    const document = seeded();
    const result = apply(document, {
      type: "remove_silences",
      clipId: firstId(document),
      ripple: false,
      spans: [
        { start: 4, end: 5 },
        { start: 8, end: 9 },
      ],
    });
    expect(onTrack(result.document)).toEqual([
      { start: 2, duration: 2, inPoint: 5 },
      { start: 5, duration: 3, inPoint: 8 },
      { start: 9, duration: 3, inPoint: 12 },
      { start: 14, duration: 3, inPoint: 40 },
    ]);
  });

  test("speed scales the source offsets, and a span reaching past the clip start trims it", () => {
    const document = seeded({ speed: 2 });
    const result = apply(document, {
      type: "remove_silences",
      clipId: firstId(document),
      spans: [
        { start: 0, end: 3 },
        { start: 6, end: 7 },
      ],
    });
    // 0-3 is clamped to the clip start (2-3); 6-7 is in the middle.
    expect(onTrack(result.document).slice(0, 2)).toEqual([
      { start: 2, duration: 3, inPoint: 7 }, // 5 + (3 - 2) * 2
      { start: 5, duration: 5, inPoint: 15 }, // 5 + (7 - 2) * 2
    ]);
  });

  test("slivers shorter than a split piece are absorbed into the cut", () => {
    const document = seeded();
    const clip = document.clips.find((candidate) => candidate.start === 2)!;
    const cuts = planSilenceCuts(clip, [
      { start: 2.02, end: 4 }, // 0.02 s would remain at the head
      { start: 4.03, end: 6 }, // 0.03 s between the two spans
      { start: 11.97, end: 12 }, // under the minimum span, dropped
    ]);
    expect(cuts).toEqual([{ start: 2, end: 6 }]);
  });

  test("spans too short to cut change nothing and do not advance the revision", () => {
    const document = seeded();
    const tiny = apply(document, {
      type: "remove_silences",
      clipId: firstId(document),
      spans: [{ start: 5, end: 5.02 }],
    });
    expect(tiny.changed).toBe(false);
    expect(tiny.document).toBe(document);
  });

  test("split hooks run, so keyframes stay continuous across a cut", () => {
    let document = seeded();
    const clipId = firstId(document);
    for (const [t, value] of [
      [0, 0],
      [10, 1],
    ] as const) {
      document = apply(document, {
        type: "set_keyframe",
        clipId,
        property: "opacity",
        t,
        value,
      }).document;
    }
    const result = apply(document, {
      type: "remove_silences",
      clipId,
      spans: [{ start: 6, end: 7 }],
    });
    const pieces = result.document.clips.filter((clip) => clip.kind === "media" && clip.start < 12);
    expect(pieces).toHaveLength(2);
    for (const piece of pieces) expect(piece.keyframes?.opacity?.length).toBeGreaterThanOrEqual(2);
  });

  describe("rejections throw and leave the document alone", () => {
    const rejects = (
      mutate: (document: EditorDocument, clipId: string) => [EditorDocument, EditorOperation],
      code: string,
    ) => {
      const base = seeded();
      const [document, operation] = mutate(base, firstId(base));
      expect(() => apply(document, operation)).toThrow(code);
    };
    const unknownClip = (document: EditorDocument): [EditorDocument, EditorOperation] => [
      document,
      { type: "remove_silences", clipId: "nope", spans: [{ start: 3, end: 4 }] },
    ];
    const withSpan = (start: number, end: number) => (document: EditorDocument, clipId: string) =>
      [document, { type: "remove_silences" as const, clipId, spans: [{ start, end }] }] as [
        EditorDocument,
        EditorOperation,
      ];
    const withReversedClip = (document: EditorDocument, clipId: string) =>
      [
        {
          ...document,
          clips: document.clips.map((clip) =>
            clip.id === clipId ? ({ ...clip, reverse: true } as typeof clip) : clip,
          ),
        },
        { type: "remove_silences" as const, clipId, spans: [{ start: 5, end: 6 }] },
      ] as [EditorDocument, EditorOperation];
    const onLockedTrack = (document: EditorDocument, clipId: string) =>
      [
        {
          ...document,
          tracks: document.tracks.map((track) =>
            track.id === "V1" ? { ...track, locked: true } : track,
          ),
        },
        { type: "remove_silences" as const, clipId, spans: [{ start: 5, end: 6 }] },
      ] as [EditorDocument, EditorOperation];

    test("span outside the clip", () => rejects(withSpan(20, 21), "VIDEO_EDITOR_SILENCE_RANGE"));
    test("backwards span", () => rejects(withSpan(5, 4), "VIDEO_EDITOR_SILENCE_SPAN"));
    test("everything", () => rejects(withSpan(0, 30), "VIDEO_EDITOR_SILENCE_ALL"));
    test("unknown clip", () => rejects(unknownClip, "VIDEO_EDITOR_CLIP_NOT_FOUND"));
    test("a title is not a media clip", () => {
      let document = seeded();
      document = apply(document, {
        type: "add_title",
        text: "Hi",
        start: 20,
        duration: 3,
      }).document;
      expectTitleNotMedia(document);
    });
    test("a reversed clip", () => rejects(withReversedClip, "VIDEO_EDITOR_SILENCE_REVERSED"));
    test("a locked track", () => rejects(onLockedTrack, "VIDEO_EDITOR_TRACK_LOCKED"));
  });

  test("the schema bounds the span list and rejects unknown fields", () => {
    const good = { type: "remove_silences", clipId: "c1", spans: [{ start: 1, end: 2 }] };
    expect(editorOperationSchema.safeParse(good).success).toBe(true);
    expect(editorOperationSchema.safeParse({ ...good, spans: [] }).success).toBe(false);
    expect(
      editorOperationSchema.safeParse({
        ...good,
        spans: Array.from({ length: MAX_SILENCE_SPANS + 1 }, (_, index) => ({
          start: index,
          end: index + 0.5,
        })),
      }).success,
    ).toBe(false);
    expect(editorOperationSchema.safeParse({ ...good, thresholdDb: -30 }).success).toBe(false);
    expect(
      editorOperationSchema.safeParse({ ...good, spans: [{ start: -1, end: 2 }] }).success,
    ).toBe(false);
  });
});
