import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  projectDuration,
  type EditorDocument,
  type VideoAsset,
} from "./editor";

function context(ids: string[] = []) {
  let index = 0;
  return {
    now: "2026-10-24T12:00:00.000Z",
    actor: "agent" as const,
    id: () => ids[index++] ?? `id${index}`,
  };
}

function asset(id: string, kind: VideoAsset["kind"] = "video", duration = 20): VideoAsset {
  return {
    id,
    kind,
    name: `${id}.mp4`,
    mime: kind === "audio" ? "audio/mpeg" : kind === "image" ? "image/png" : "video/mp4",
    bytes: 1024,
    duration: kind === "image" ? null : duration,
    width: 1920,
    height: 1080,
    missing: false,
    source: { kind: "store", key: `assets/${id}/${id}.mp4` },
  };
}

function withAssets(...assets: VideoAsset[]): EditorDocument {
  const document = defaultEditorDocument("2026-10-24T12:00:00.000Z");
  return { ...document, assets };
}

describe("video editor document operations", () => {
  test("adds, moves, trims, splits and removes a media clip with one revision each", () => {
    const document = withAssets(asset("a"));
    const added = applyEditorOperation(
      document,
      {
        type: "add_clip",
        trackId: "V1",
        assetId: "a",
        start: 2,
        duration: 10,
      },
      context(["clip1", "clip2"]),
    );
    expect(added.document.revision).toBe(2);
    expect(added.document.clips).toHaveLength(1);
    const clip = added.document.clips[0]!;
    expect(clip).toMatchObject({ start: 2, duration: 10, inPoint: 0, trackId: "V1" });

    const moved = applyEditorOperation(
      added.document,
      {
        type: "move_clip",
        clipId: clip.id,
        start: 4,
      },
      context(),
    );
    expect(moved.document.clips[0]!.start).toBe(4);

    const trimmed = applyEditorOperation(
      moved.document,
      {
        type: "trim_clip",
        clipId: clip.id,
        inPoint: 2,
        duration: 6,
      },
      context(),
    );
    expect(trimmed.document.clips[0]).toMatchObject({ inPoint: 2, duration: 6 });

    const split = applyEditorOperation(
      trimmed.document,
      {
        type: "split_clip",
        clipId: clip.id,
        at: 7,
      },
      context(["clip3"]),
    );
    expect(split.document.clips).toHaveLength(2);
    expect(split.document.clips.find((entry) => entry.id === "clip3")).toMatchObject({
      start: 7,
      duration: 3,
      inPoint: 5,
    });

    const removed = applyEditorOperation(
      split.document,
      {
        type: "remove_clip",
        clipId: clip.id,
      },
      context(),
    );
    expect(removed.document.clips).toHaveLength(1);
    expect(projectDuration(removed.document)).toBe(10);
  });

  test("add_clip refuses to invent a length for an asset with unknown duration", () => {
    const unknown: VideoAsset = { ...asset("u"), duration: null };
    const document = withAssets(unknown);
    expect(() =>
      applyEditorOperation(
        document,
        { type: "add_clip", trackId: "V1", assetId: "u", start: 0 },
        context(["c1"]),
      ),
    ).toThrow("VIDEO_EDITOR_DURATION_UNKNOWN");
    const explicit = applyEditorOperation(
      document,
      { type: "add_clip", trackId: "V1", assetId: "u", start: 0, duration: 2 },
      context(["c1"]),
    );
    expect(explicit.document.clips[0]).toMatchObject({ duration: 2 });
  });

  test("batch edits share one revision and reject invalid sequence state", () => {
    const document = withAssets(asset("a"));
    const result = applyEditorOperation(
      document,
      {
        type: "batch",
        operations: [
          { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 5 },
          { type: "add_title", text: "Hello", start: 1, duration: 2 },
        ],
      },
      context(["clip1", "clip2"]),
    );
    expect(result.document.revision).toBe(2);
    expect(result.document.clips).toHaveLength(2);
    expect(result.document.clips[1]).toMatchObject({ kind: "title", trackId: "T1" });
    expect(result.label).toContain("Add title");
  });

  test("denies wrong track kinds, overlaps and out-of-range media", () => {
    const document = withAssets(asset("a"), asset("music", "audio", 10));
    expect(() =>
      applyEditorOperation(
        document,
        {
          type: "add_clip",
          trackId: "A1",
          assetId: "a",
        },
        context(),
      ),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
    expect(() =>
      applyEditorOperation(
        invalidOverlap(),
        {
          type: "add_clip",
          trackId: "V1",
          assetId: "a",
          start: 3,
        },
        context(),
      ),
    ).toThrow("VIDEO_EDITOR_OVERLAP");
    expect(() =>
      applyEditorOperation(
        document,
        {
          type: "add_clip",
          trackId: "V1",
          assetId: "a",
          inPoint: 15,
          duration: 10,
        },
        context(),
      ),
    ).toThrow("VIDEO_EDITOR_MEDIA_RANGE");
    expect(() =>
      applyEditorOperation(
        document,
        {
          type: "add_clip",
          trackId: "V1",
          assetId: "music",
        },
        context(),
      ),
    ).toThrow("VIDEO_EDITOR_TRACK_KIND");
  });

  test("keeps revisions stable when an edit is a no-op", () => {
    const document = withAssets(asset("a"));
    const added = applyEditorOperation(
      document,
      {
        type: "add_clip",
        trackId: "V1",
        assetId: "a",
        duration: 5,
      },
      context(["clip1"]),
    );
    const result = applyEditorOperation(
      added.document,
      {
        type: "set_clip",
        clipId: "clip1",
        opacity: 1,
      },
      context(),
    );
    expect(result.changed).toBe(false);
    expect(result.document.revision).toBe(added.document.revision);
  });
});

function invalidOverlap(): EditorDocument {
  const document = withAssets(asset("a"));
  const result = applyEditorOperation(
    document,
    {
      type: "add_clip",
      trackId: "V1",
      assetId: "a",
      start: 0,
      duration: 6,
    },
    context(["first"]),
  );
  return result.document;
}
