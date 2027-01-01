import { describe, expect, test } from "vitest";
import { buildVideoCapabilities, operationJsonSchema, videoCapabilitiesSchema } from "./capabilities";
import {
  CORE_OPERATION_TYPES,
  VIDEO_EDITOR_MAX_ASSETS,
  VIDEO_EDITOR_MAX_CLIPS,
  VIDEO_EDITOR_MAX_TRACKS,
  singleEditorOperationSchema,
} from "./editor";
import { EDITOR_FEATURES } from "./features";

const capabilities = buildVideoCapabilities();

describe("capabilities", () => {
  test("the report validates against its own schema and is JSON-safe", () => {
    expect(videoCapabilitiesSchema.parse(capabilities)).toEqual(capabilities);
    expect(JSON.parse(JSON.stringify(capabilities))).toEqual(capabilities);
  });

  test("it lists exactly the operations the schema accepts, plus batch, with no duplicates", () => {
    const accepted = singleEditorOperationSchema.options.map((option) => option.shape.type.value);
    expect(new Set(capabilities.operations)).toEqual(new Set([...accepted, "batch"]));
    expect(new Set(capabilities.operations).size).toBe(capabilities.operations.length);
    for (const type of CORE_OPERATION_TYPES) expect(capabilities.operations).toContain(type);
  });

  test("every feature's operations are listed under that feature", () => {
    expect(capabilities.features.map((feature) => feature.id)).toEqual(EDITOR_FEATURES.map((feature) => feature.id));
    expect(new Set(capabilities.features.map((feature) => feature.id)).size).toBe(EDITOR_FEATURES.length);
    for (const feature of capabilities.features) {
      for (const type of feature.operations) expect(capabilities.operations, feature.id).toContain(type);
    }
  });

  test("limits mirror the shared constants", () => {
    expect(capabilities.limits).toMatchObject({
      assets: VIDEO_EDITOR_MAX_ASSETS,
      clips: VIDEO_EDITOR_MAX_CLIPS,
      tracks: VIDEO_EDITOR_MAX_TRACKS,
    });
    expect(capabilities.clipKinds.sort()).toEqual(["adjustment", "media", "shape", "title"]);
    expect(capabilities.trackKinds).toEqual(["video", "audio", "title"]);
  });

  test("every range is ordered and every enum is non-empty and free of duplicates", () => {
    for (const [name, [low, high]] of Object.entries(capabilities.ranges)) {
      expect(Number.isFinite(low) && Number.isFinite(high), name).toBe(true);
      expect(low, name).toBeLessThanOrEqual(high);
    }
    for (const [name, values] of Object.entries(capabilities.enums)) {
      expect(values.length, name).toBeGreaterThan(0);
      expect(new Set(values).size, name).toBe(values.length);
    }
  });

  test("agent-facing features are advertised: reframe, silence, markers, captions", () => {
    expect(capabilities.operations).toEqual(expect.arrayContaining(["reframe_project", "remove_silences", "add_marker", "add_subtitle", "slip_clip", "roll_edit", "slide_clip", "set_master_audio"]));
    expect(capabilities.enums.reframeRatios).toEqual(["16:9", "9:16", "1:1", "4:5", "4:3", "21:9"]);
    expect(capabilities.enums.reframeFits).toEqual(["contain", "cover"]);
    expect(capabilities.ranges["silence.spans"]![0]).toBe(1);
  });

  test("a feature subset reports only its own operations", () => {
    const [first] = EDITOR_FEATURES;
    const small = buildVideoCapabilities([first!]);
    expect(small.features).toHaveLength(1);
    for (const type of first!.operations.map((operation) => operation.type)) expect(small.operations).toContain(type);
    expect(small.operations.length).toBeLessThan(capabilities.operations.length);
  });
});

describe("operationJsonSchema", () => {
  test("every advertised operation has a JSON schema that names its type", () => {
    for (const type of capabilities.operations) {
      const schema = operationJsonSchema(type);
      expect(schema, type).not.toBeNull();
      expect(JSON.stringify(schema), type).toContain(type);
    }
  });

  test("unknown types give null, and batch documents its bounds", () => {
    expect(operationJsonSchema("not_an_operation")).toBeNull();
    expect(operationJsonSchema("batch")).toMatchObject({ required: ["type", "operations"], properties: { operations: { minItems: 1, maxItems: 20 } } });
  });

  test("a schema forbids unknown properties, like the validator does", () => {
    const schema = operationJsonSchema("reframe_project") as { additionalProperties?: unknown; required?: string[] };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(expect.arrayContaining(["ratio", "fit"]));
  });
});
