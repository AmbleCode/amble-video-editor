import { describe, expect, test } from "vitest";
import {
  applyEditorOperation,
  defaultEditorDocument,
  editorOperationSchema,
  validateEditorDocument,
  type EditorDocument,
  type EditorOperation,
} from "../editor";
import { buildVideoCapabilities } from "../capabilities";
import {
  MAX_MARKERS,
  exportSpan,
  markerAt,
  rangeWithIn,
  rangeWithOut,
  resolveWorkRange,
  sortedMarkers,
} from "./markers";

const NOW = "2026-11-02T00:00:00.000Z";

function run(document: EditorDocument, operation: EditorOperation, ids: string[] = []) {
  let index = 0;
  return applyEditorOperation(document, operation, {
    now: NOW,
    actor: "manual",
    id: () => ids[index++] ?? `id${index}`,
  });
}

const empty = () => defaultEditorDocument(NOW);

describe("marker operations", () => {
  test("add_marker assigns an id, keeps markers sorted and bumps the revision once", () => {
    let document = empty();
    document = run(document, { type: "add_marker", time: 8, label: "Outro" }, ["m1"]).document;
    const result = run(document, { type: "add_marker", time: 2.5 }, ["m2"]);
    expect(result.changed).toBe(true);
    expect(result.document.revision).toBe(document.revision + 1);
    expect(result.document.markers).toEqual([
      { id: "m2", time: 2.5, label: "" },
      { id: "m1", time: 8, label: "Outro" },
    ]);
    expect(result.label).toBe("Add marker");
  });

  test("a duplicate marker at the same point and label changes nothing", () => {
    const document = run(empty(), { type: "add_marker", time: 3, label: "A" }, ["m1"]).document;
    const again = run(document, { type: "add_marker", time: 3.0004, label: "A" }, ["m2"]);
    expect(again.changed).toBe(false);
    expect(again.document).toBe(document);
    expect(
      run(document, { type: "add_marker", time: 3, label: "B" }, ["m2"]).document.markers,
    ).toHaveLength(2);
  });

  test("the marker limit is enforced with a stable code", () => {
    const markers = Array.from({ length: MAX_MARKERS }, (_, index) => ({
      id: `m${index}`,
      time: index / 10,
      label: "",
    }));
    const full = { ...empty(), markers };
    expect(() => run(full, { type: "add_marker", time: 400 })).toThrow("VIDEO_EDITOR_MARKER_LIMIT");
  });

  test("update_marker moves, renames and recolours, and no-ops when nothing differs", () => {
    const base = run(empty(), { type: "add_marker", time: 3, label: "A" }, ["m1"]).document;
    const moved = run(base, { type: "update_marker", markerId: "m1", time: 9 });
    expect(moved.document.markers).toEqual([{ id: "m1", time: 9, label: "A" }]);
    expect(moved.label).toBe("Move marker");
    const renamed = run(base, {
      type: "update_marker",
      markerId: "m1",
      label: "B",
      color: "#ff0000",
    });
    expect(renamed.document.markers).toEqual([{ id: "m1", time: 3, label: "B", color: "#ff0000" }]);
    expect(renamed.label).toBe("Edit marker");
    expect(run(base, { type: "update_marker", markerId: "m1", time: 3, label: "A" }).changed).toBe(
      false,
    );
  });

  test("update_marker re-sorts when a marker passes another", () => {
    let document = run(empty(), { type: "add_marker", time: 1 }, ["m1"]).document;
    document = run(document, { type: "add_marker", time: 5 }, ["m2"]).document;
    const result = run(document, { type: "update_marker", markerId: "m1", time: 9 });
    expect(result.document.markers!.map((marker) => marker.id)).toEqual(["m2", "m1"]);
  });

  test("remove_marker deletes it and drops the empty list; an unknown id is rejected", () => {
    const base = run(empty(), { type: "add_marker", time: 3 }, ["m1"]).document;
    const removed = run(base, { type: "remove_marker", markerId: "m1" });
    expect(removed.document.markers).toBeUndefined();
    expect(() => run(base, { type: "remove_marker", markerId: "zz" })).toThrow(
      "VIDEO_EDITOR_MARKER_NOT_FOUND",
    );
    expect(() => run(base, { type: "update_marker", markerId: "zz", time: 1 })).toThrow(
      "VIDEO_EDITOR_MARKER_NOT_FOUND",
    );
  });

  test("marker times outside the project length are rejected by the schema", () => {
    expect(editorOperationSchema.safeParse({ type: "add_marker", time: -1 }).success).toBe(false);
    expect(editorOperationSchema.safeParse({ type: "add_marker", time: 99_999 }).success).toBe(
      false,
    );
    expect(
      editorOperationSchema.safeParse({ type: "add_marker", time: 1, label: "x".repeat(81) })
        .success,
    ).toBe(false);
    expect(
      editorOperationSchema.safeParse({ type: "add_marker", time: 1, extra: true }).success,
    ).toBe(false);
    expect(
      editorOperationSchema.safeParse({
        type: "add_marker",
        time: 1,
        label: "ok",
        color: "#00ff00",
      }).success,
    ).toBe(true);
  });

  test("markers survive validation, a batch and a JSON round trip", () => {
    const batch = run(
      empty(),
      {
        type: "batch",
        operations: [
          { type: "add_marker", time: 1, label: "One" },
          { type: "add_marker", time: 2, label: "Two" },
          { type: "set_range", in: 0.5, out: 4 },
        ],
      },
      ["m1", "m2"],
    );
    expect(batch.document.revision).toBe(2);
    expect(() => validateEditorDocument(JSON.parse(JSON.stringify(batch.document)))).not.toThrow();
  });
});

describe("work range operations", () => {
  test("set_range stores in and out; setting the same range again is a no-op", () => {
    const set = run(empty(), { type: "set_range", in: 1, out: 4.5 });
    expect(set.document.range).toEqual({ in: 1, out: 4.5 });
    expect(run(set.document, { type: "set_range", in: 1, out: 4.5 }).changed).toBe(false);
    expect(run(set.document, { type: "set_range", in: 2, out: 4.5 }).document.range).toEqual({
      in: 2,
      out: 4.5,
    });
  });

  test("set_range requires out after in", () => {
    expect(() => run(empty(), { type: "set_range", in: 4, out: 4 })).toThrow(
      "VIDEO_EDITOR_RANGE_INVALID",
    );
    expect(() => run(empty(), { type: "set_range", in: 5, out: 2 })).toThrow(
      "VIDEO_EDITOR_RANGE_INVALID",
    );
    expect(() => run(empty(), { type: "set_range", in: 1, out: 1.01 })).toThrow(
      "VIDEO_EDITOR_RANGE_INVALID",
    );
  });

  test("clear_range removes it and is a no-op without one", () => {
    const set = run(empty(), { type: "set_range", in: 1, out: 4 }).document;
    const cleared = run(set, { type: "clear_range" });
    expect(cleared.document.range).toBeUndefined();
    expect(cleared.label).toBe("Clear in/out range");
    expect(run(empty(), { type: "clear_range" }).changed).toBe(false);
  });
});

describe("marker and range helpers", () => {
  const document = {
    markers: [
      { id: "b", time: 6, label: "" },
      { id: "a", time: 2, label: "" },
    ],
    range: { in: 2, out: 6 },
  };

  test("sortedMarkers orders by time without mutating, markerAt finds the nearest within a tolerance", () => {
    expect(sortedMarkers(document).map((marker) => marker.id)).toEqual(["a", "b"]);
    expect(document.markers[0]!.id).toBe("b");
    expect(markerAt(document, 2.01, 0.05)?.id).toBe("a");
    expect(markerAt(document, 4, 0.05)).toBeUndefined();
  });

  test("resolveWorkRange ignores a missing or inverted range", () => {
    expect(resolveWorkRange(document)).toEqual({ in: 2, out: 6 });
    expect(resolveWorkRange({ range: null })).toBeNull();
    expect(resolveWorkRange({})).toBeNull();
    expect(resolveWorkRange({ range: { in: 5, out: 5 } })).toBeNull();
  });

  test("exportSpan gives the range clipped to the project, else the whole project", () => {
    expect(exportSpan(document, 20)).toEqual({ start: 2, end: 6 });
    expect(exportSpan(document, 4)).toEqual({ start: 2, end: 4 });
    expect(exportSpan({}, 20)).toEqual({ start: 0, end: 20 });
    expect(exportSpan(document, 1)).toBeNull();
    expect(exportSpan({}, 0)).toBeNull();
  });

  test("rangeWithIn and rangeWithOut build the range for the I and O keys", () => {
    expect(rangeWithIn(null, 3, 10)).toEqual({ in: 3, out: 10 });
    expect(rangeWithIn({ in: 1, out: 6 }, 3, 10)).toEqual({ in: 3, out: 6 });
    // An in point past the old out point moves the out point to the project end.
    expect(rangeWithIn({ in: 1, out: 6 }, 7, 10)).toEqual({ in: 7, out: 10 });
    expect(rangeWithIn(null, 10, 10)).toBeNull();
    expect(rangeWithOut(null, 4)).toEqual({ in: 0, out: 4 });
    expect(rangeWithOut({ in: 2, out: 6 }, 5)).toEqual({ in: 2, out: 5 });
    expect(rangeWithOut({ in: 2, out: 6 }, 1)).toEqual({ in: 0, out: 1 });
    expect(rangeWithOut(null, 0)).toBeNull();
  });
});

describe("markers feature registration", () => {
  test("operations, agent notes and capabilities are advertised together", () => {
    const capabilities = buildVideoCapabilities();
    const feature = capabilities.features.find((item) => item.id === "markers")!;
    expect(feature.status.operations).toBe(true);
    expect(feature.status.ui).toBe(true);
    expect(capabilities.operations).toEqual(
      expect.arrayContaining([
        "add_marker",
        "remove_marker",
        "update_marker",
        "set_range",
        "clear_range",
      ]),
    );
  });
});
