import { describe, expect, test } from "vitest";
import type { VideoAsset } from "../../shared/editor";
import { ASSET_DRAG_MIME, dragPayload, parseDragPayload } from "./drag-payload";

const asset = (over: Partial<VideoAsset> = {}) =>
  ({ id: "a-1", kind: "video", name: "clip.mp4", duration: 12.5, ...over }) as VideoAsset;

describe("asset drag payload", () => {
  test("uses a namespaced MIME type", () => {
    expect(ASSET_DRAG_MIME).toContain("amble");
  });

  test("round-trips an asset", () => {
    expect(parseDragPayload(dragPayload(asset()))).toEqual({
      v: 1,
      assetId: "a-1",
      kind: "video",
      name: "clip.mp4",
      duration: 12.5,
    });
  });

  test("images and unknown lengths carry a null duration", () => {
    expect(parseDragPayload(dragPayload(asset({ kind: "image", duration: null })))?.duration).toBeNull();
    expect(parseDragPayload(JSON.stringify({ v: 1, assetId: "a", kind: "audio", name: "n", duration: "5" }))?.duration).toBeNull();
  });

  test("rejects anything that is not ours", () => {
    const base = { v: 1, assetId: "a", kind: "audio", name: "n", duration: 1 };
    expect(parseDragPayload(null)).toBeNull();
    expect(parseDragPayload("")).toBeNull();
    expect(parseDragPayload("not json")).toBeNull();
    expect(parseDragPayload("null")).toBeNull();
    for (const patch of [
      { v: 2 },
      { assetId: 5 },
      { assetId: "../etc/passwd" },
      { assetId: "" },
      { assetId: "x".repeat(65) },
      { kind: "folder" },
      { name: 3 },
    ])
      expect(parseDragPayload(JSON.stringify({ ...base, ...patch })), JSON.stringify(patch)).toBeNull();
  });

  test("long names are cut to 200 characters", () => {
    const parsed = parseDragPayload(dragPayload(asset({ name: "n".repeat(500) })));
    expect(parsed?.name).toHaveLength(200);
  });
});
