import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
} from "../editor";
import { reframeSize } from "./reframe";
import { resolveFit } from "./transform";

const NOW = "2026-11-02T00:00:00.000Z";
const context = (ids: string[] = []) => {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => ids[index++] ?? `id${index}` };
};

function project(): EditorDocument {
  let document: EditorDocument = {
    ...defaultEditorDocument(NOW),
    assets: [
      {
        id: "a",
        kind: "video",
        name: "a.mp4",
        mime: "video/mp4",
        bytes: 1,
        duration: 20,
        width: 1920,
        height: 1080,
        missing: false,
        source: { kind: "store", key: "k" },
      },
    ],
  };
  document = applyEditorOperation(
    document,
    { type: "add_clip", trackId: "V1", assetId: "a", start: 0, duration: 10 },
    context(["c1"]),
  ).document;
  return applyEditorOperation(
    document,
    { type: "add_title", text: "Hello", start: 0, duration: 3 },
    context(["t1"]),
  ).document;
}

const reframe = (document: EditorDocument, ratio: string, fit: string) =>
  applyEditorOperation(document, editorOperationSchema.parse({ type: "reframe_project", ratio, fit }), context());

describe("reframe_project", () => {
  test("keeps the longer side and sets fit on media clips only", () => {
    const base = project();
    const result = reframe(base, "9:16", "cover");
    expect(result.document.width).toBe(1080);
    expect(result.document.height).toBe(1920);
    const media = result.document.clips.find((clip) => clip.id === "c1")!;
    expect(resolveFit(media as never)).toBe("cover");
    const title = result.document.clips.find((clip) => clip.id === "t1")!;
    expect(title).toEqual(base.clips.find((clip) => clip.id === "t1"));
    expect(result.document.revision).toBe(base.revision + 1);
    expect(() => validateEditorDocument(result.document)).not.toThrow();
  });

  test("reframing back restores the size and the stored fit", () => {
    const base = project();
    const there = reframe(base, "9:16", "cover").document;
    const back = reframe(there, "16:9", "contain").document;
    expect([back.width, back.height]).toEqual([1920, 1080]);
    expect(back.clips).toEqual(base.clips);
  });

  test("does nothing, and keeps the revision, when the shape and fit already match", () => {
    const base = project();
    const result = reframe(base, "16:9", "contain");
    expect(result.document.revision).toBe(base.revision);
  });

  test("replaces an earlier stretch fit", () => {
    const base = project();
    const stretched = applyEditorOperation(
      base,
      { type: "set_clip_fit", clipId: "c1", fit: "stretch" },
      context(),
    ).document;
    const result = reframe(stretched, "1:1", "contain").document;
    expect(resolveFit(result.clips.find((clip) => clip.id === "c1") as never)).toBe("contain");
  });

  test("a size past the limits is scaled down with even sides", () => {
    expect(reframeSize({ width: 7680, height: 4320 }, "9:16")).toEqual({ width: 2430, height: 4320 });
    const wide = reframeSize({ width: 1920, height: 1080 }, "21:9");
    expect(wide.width % 2).toBe(0);
    expect(wide.height % 2).toBe(0);
    expect(wide.width).toBe(1920);
  });

  test("an unknown ratio or fit is refused", () => {
    expect(() => reframe(project(), "5:7", "cover")).toThrow();
    expect(() => reframe(project(), "1:1", "stretch")).toThrow();
  });
});
