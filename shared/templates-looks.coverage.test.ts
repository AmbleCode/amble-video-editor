import { describe, expect, test } from "vitest";
import { applyEditorOperation, defaultEditorDocument, validateEditorDocument } from "./editor";
import { BUILTIN_LUTS } from "./color-math";
import { LOOKS, LOOK_CATEGORIES, LOOK_FILTER_KEYS, findLook, mixToward } from "./looks";
import { applyTemplate, listTemplates, templateById, templateOperations } from "./templates";
import {
  CAPTION_MAX_CLIP_SECONDS,
  CAPTION_MODEL,
  CAPTION_MODEL_BYTES,
  CAPTION_SAMPLE_RATE,
} from "./captions";

const NOW = "2026-12-21T00:00:00.000Z";
const context = () => {
  let index = 0;
  return { now: NOW, actor: "manual" as const, id: () => `t${(index += 1)}` };
};

describe("templates", () => {
  test("summaries match the operations: title count, duration and canvas", () => {
    for (const summary of listTemplates()) {
      const operations = templateOperations(summary.id);
      const titles = operations.filter((operation) => operation.type === "add_title");
      expect(titles, summary.id).toHaveLength(summary.titles);
      const end = Math.max(...titles.map((operation) => (operation as { start: number; duration: number }).start + (operation as { duration: number }).duration));
      expect(end, summary.id).toBeCloseTo(summary.duration, 6);
      const canvas = operations.find((operation) => operation.type === "set_document");
      expect(Boolean(canvas), summary.id).toBe(summary.canvas !== null);
      expect(templateById(summary.id)).toEqual(summary);
    }
    expect(templateById("nope")).toBeNull();
  });

  test("applying one produces a valid document with all titles inside the duration", () => {
    for (const summary of listTemplates()) {
      const result = applyTemplate(defaultEditorDocument(NOW), summary.id, context());
      expect(result.changed).toBe(true);
      expect(result.label).toBe(`Apply template ${summary.name}`);
      expect(result.document.revision).toBe(2);
      expect(result.document.clips.filter((clip) => clip.kind === "title")).toHaveLength(summary.titles);
      expect(() => validateEditorDocument(result.document), summary.id).not.toThrow();
    }
  });

  test("applyCanvas false keeps the canvas; start offsets every title and rounds to ms", () => {
    const plain = templateOperations("countdown", { applyCanvas: false });
    expect(plain.some((operation) => operation.type === "set_document")).toBe(false);
    const shifted = templateOperations("countdown", { start: 1.0004 });
    const starts = shifted.filter((operation) => operation.type === "add_title").map((operation) => (operation as { start: number }).start);
    expect(starts).toEqual([1, 2, 3, 4]);
    const document = { ...defaultEditorDocument(NOW), width: 640, height: 360 };
    const kept = applyTemplate(document, "countdown", context(), { applyCanvas: false });
    expect([kept.document.width, kept.document.height]).toEqual([640, 360]);
  });

  test("unknown ids and bad start values are refused without changing the input", () => {
    const document = defaultEditorDocument(NOW);
    const before = JSON.stringify(document);
    expect(() => applyTemplate(document, "nope", context())).toThrow("VIDEO_EDITOR_TEMPLATE_NOT_FOUND");
    expect(() => templateOperations("nope")).toThrow("VIDEO_EDITOR_TEMPLATE_NOT_FOUND");
    for (const start of [-1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() => applyTemplate(document, "countdown", context(), { start }), String(start)).toThrow("VIDEO_EDITOR_TIME");
    expect(JSON.stringify(document)).toBe(before);
  });

  test("applying the same template twice at the same time overlaps and is refused atomically", () => {
    const once = applyTemplate(defaultEditorDocument(NOW), "countdown", context()).document;
    const snapshot = JSON.stringify(once);
    expect(() => applyTemplate(once, "countdown", context())).toThrow();
    expect(JSON.stringify(once)).toBe(snapshot);
    expect(() => applyTemplate(once, "countdown", context(), { start: 30 })).not.toThrow();
  });
});

describe("looks", () => {
  test("ids are unique and URL-safe, categories known, lookups exact", () => {
    const ids = LOOKS.map((look) => look.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const look of LOOKS) {
      expect(look.id).toMatch(/^[a-z0-9-]+$/);
      expect(look.name.length).toBeGreaterThan(0);
      expect(LOOK_CATEGORIES).toContain(look.category);
      expect(findLook(look.id)).toBe(look);
      // A look has to do something.
      expect(Boolean(look.filters ?? look.color ?? look.lut), look.id).toBe(true);
    }
    expect(findLook("nope")).toBeUndefined();
    expect(findLook("")).toBeUndefined();
  });

  test("every category has at least one look, every filter key is a real filter key and every lut exists", () => {
    for (const category of LOOK_CATEGORIES) expect(LOOKS.some((look) => look.category === category), category).toBe(true);
    const lutIds = new Set(BUILTIN_LUTS.map((lut) => lut.id));
    for (const look of LOOKS) {
      for (const key of Object.keys(look.filters ?? {})) expect(LOOK_FILTER_KEYS as readonly string[], `${look.id}.${key}`).toContain(key);
      if (look.lut) expect(lutIds.has(look.lut), `${look.id} lut ${look.lut}`).toBe(true);
    }
  });

  test("mixToward scales linearly between neutral and value", () => {
    expect(mixToward(0, 10, 0)).toBe(0);
    expect(mixToward(0, 10, 1)).toBe(10);
    expect(mixToward(1, 3, 0.5)).toBe(2);
    expect(mixToward(1, 0.5, 2)).toBe(0);
  });
});

describe("caption model constants", () => {
  test("the pinned model lists unique files whose sizes add up to the total", () => {
    expect(CAPTION_MODEL.files.length).toBeGreaterThan(0);
    expect(new Set(CAPTION_MODEL.files.map((file) => file.name)).size).toBe(CAPTION_MODEL.files.length);
    expect(CAPTION_MODEL_BYTES).toBe(CAPTION_MODEL.files.reduce((sum, file) => sum + file.bytes, 0));
    for (const file of CAPTION_MODEL.files) {
      expect(file.name).not.toMatch(/\.\.|\\|^\//);
      expect(file.bytes).toBeGreaterThan(0);
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(CAPTION_SAMPLE_RATE).toBe(16_000);
    expect(CAPTION_MAX_CLIP_SECONDS).toBe(1800);
  });
});

// Keep the dispatcher honest: a batch containing a template's operations is what a template is.
test("a template equals applying its operations as one batch", () => {
  const document = defaultEditorDocument(NOW);
  const direct = applyEditorOperation(document, { type: "batch", operations: templateOperations("intro-title") }, context());
  const viaTemplate = applyTemplate(document, "intro-title", context());
  expect(viaTemplate.document).toEqual(direct.document);
});
