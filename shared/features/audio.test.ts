import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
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
} from "../editor";
import { ProjectStore } from "../../server/project-store";
import {
  AUDIO_DEFAULTS,
  AUDIO_EQ_BAND_IDS,
  AUDIO_RANGES,
  audioFeature,
  effectiveFades,
  hasAudioProcessing,
  pruneClipAudio,
  resolveClipAudio,
} from "./audio";

const NOW = "2026-11-02T00:00:00.000Z";
const context = (ids: string[] = []) => {
  let index = 0;
  return { now: NOW, actor: "agent" as const, id: () => ids[index++] ?? `id${index}` };
};

function asset(id: string, kind: "video" | "audio", duration = 60): VideoAsset {
  return {
    id,
    kind,
    name: `${id}.${kind === "audio" ? "mp3" : "mp4"}`,
    mime: kind === "audio" ? "audio/mpeg" : "video/mp4",
    bytes: 1,
    duration,
    width: kind === "video" ? 1920 : null,
    height: kind === "video" ? 1080 : null,
    missing: false,
    source: { kind: "store", key: `assets/${id}` },
  };
}

function project(): EditorDocument {
  let document: EditorDocument = {
    ...defaultEditorDocument(NOW),
    assets: [asset("v", "video"), asset("m", "audio")],
  };
  document = applyEditorOperation(
    document,
    { type: "add_clip", trackId: "V1", assetId: "v", start: 0, duration: 10 },
    context(["cv"]),
  ).document;
  document = applyEditorOperation(
    document,
    { type: "add_clip", trackId: "A1", assetId: "m", start: 0, duration: 20 },
    context(["cm"]),
  ).document;
  return document;
}

const op = (value: unknown) => value as EditorOperation;
const run = (document: EditorDocument, value: unknown) =>
  applyEditorOperation(document, op(value), context(["split1"]));
const clipOf = (document: EditorDocument, id: string) =>
  document.clips.find((clip) => clip.id === id) as MediaClip;

describe("audio feature", () => {
  test("is registered with operations, notes and shared ranges", () => {
    expect(audioFeature.status).toEqual({ schema: true, operations: true, render: true, ui: true });
    expect(audioFeature.operations.map((operation) => operation.type)).toEqual([
      "set_clip_audio",
      "set_clip_fade",
    ]);
    const capabilities = buildVideoCapabilities();
    expect(capabilities.operations).toContain("set_clip_audio");
    expect(capabilities.operations).toContain("set_clip_fade");
    expect(capabilities.ranges["audio.fade"]).toEqual([...AUDIO_RANGES.fade]);
    expect(capabilities.ranges["audio.eq.gain"]).toEqual([...AUDIO_RANGES.eqGain]);
    expect(capabilities.ranges["audio.duck.release"]).toEqual([...AUDIO_RANGES.duckRelease]);
    expect(capabilities.enums.audioEqBands).toEqual([...AUDIO_EQ_BAND_IDS]);
    expect(audioFeature.agentNotes.join(" ")).toMatch(/set_clip_fade/);
  });

  test("operation schemas accept the documented shapes and reject unknown fields and ranges", () => {
    const ok = (value: unknown) => editorOperationSchema.safeParse(value).success;
    expect(ok({ type: "set_clip_fade", clipId: "cv", fadeIn: 1.5 })).toBe(true);
    expect(ok({ type: "set_clip_fade", clipId: "cv", fadeIn: 61 })).toBe(false);
    expect(ok({ type: "set_clip_fade", clipId: "cv", fadeIn: -1 })).toBe(false);
    expect(ok({ type: "set_clip_audio", clipId: "cv", pan: 1 })).toBe(true);
    expect(ok({ type: "set_clip_audio", clipId: "cv", pan: 1.5 })).toBe(false);
    expect(ok({ type: "set_clip_audio", clipId: "cv", eq: { low: -24, highMid: 24 } })).toBe(true);
    expect(ok({ type: "set_clip_audio", clipId: "cv", eq: { low: 25 } })).toBe(false);
    expect(ok({ type: "set_clip_audio", clipId: "cv", eq: { bass: 1 } })).toBe(false);
    expect(
      ok({ type: "set_clip_audio", clipId: "cv", reverb: null, delay: { feedback: 0.96 } }),
    ).toBe(false);
    expect(ok({ type: "set_clip_audio", clipId: "cv", compressor: { ratio: 21 } })).toBe(false);
    expect(ok({ type: "set_clip_audio", clipId: "cv", surprise: true })).toBe(false);
  });

  test("set_clip_fade stores seconds, clears with 0, and rejects fades longer than the clip", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_fade",
      clipId: "cv",
      fadeIn: 2,
      fadeOut: 3,
    }).document;
    expect(clipOf(document, "cv")).toMatchObject({ fadeIn: 2, fadeOut: 3 });
    const revision = document.revision;
    const same = run(document, { type: "set_clip_fade", clipId: "cv", fadeIn: 2 });
    expect(same.changed).toBe(false);
    expect(same.document.revision).toBe(revision);
    document = run(document, { type: "set_clip_fade", clipId: "cv", fadeIn: 0 }).document;
    expect(clipOf(document, "cv").fadeIn).toBeUndefined();
    expect(clipOf(document, "cv").fadeOut).toBe(3);
    // 10 s clip: 7 + 3 fits exactly, 8 + 3 does not, 11 alone does not.
    expect(() => run(document, { type: "set_clip_fade", clipId: "cv", fadeIn: 7 })).not.toThrow();
    expect(() => run(document, { type: "set_clip_fade", clipId: "cv", fadeIn: 8 })).toThrow(
      "VIDEO_EDITOR_AUDIO_FADE_RANGE",
    );
    expect(() => run(document, { type: "set_clip_fade", clipId: "cv", fadeOut: 11 })).toThrow(
      "VIDEO_EDITOR_AUDIO_FADE_RANGE",
    );
  });

  test("fade and audio operations only apply to existing media clips", () => {
    const document = applyEditorOperation(
      project(),
      { type: "add_title", text: "Hi", start: 0, duration: 2 },
      context(["title1"]),
    ).document;
    expect(() => run(document, { type: "set_clip_fade", clipId: "nope", fadeIn: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_NOT_FOUND",
    );
    expect(() => run(document, { type: "set_clip_fade", clipId: "title1", fadeIn: 1 })).toThrow(
      "VIDEO_EDITOR_CLIP_KIND",
    );
    expect(() => run(document, { type: "set_clip_audio", clipId: "title1", pan: 0.5 })).toThrow(
      "VIDEO_EDITOR_CLIP_KIND",
    );
  });

  test("set_clip_audio merges sections, keeps unspecified values and prunes neutral ones", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      pan: -0.25,
      eq: { low: 3, high: -2 },
      compressor: { threshold: -30 },
      reverb: { mix: 0.3, decay: 2 },
    }).document;
    let audio = clipOf(document, "cm").audio!;
    expect(audio.pan).toBe(-0.25);
    expect(audio.eq).toEqual({ low: 3, lowMid: 0, mid: 0, highMid: 0, high: -2 });
    expect(audio.compressor).toEqual({ ...AUDIO_DEFAULTS.compressor, threshold: -30 });
    expect(audio.reverb).toEqual({ mix: 0.3, decay: 2 });
    expect(audio.delay).toBeUndefined();

    document = run(document, { type: "set_clip_audio", clipId: "cm", eq: { low: 6 } }).document;
    audio = clipOf(document, "cm").audio!;
    expect(audio.eq).toMatchObject({ low: 6, high: -2 });
    expect(audio.reverb).toEqual({ mix: 0.3, decay: 2 });

    // Zeroing every band prunes the section; reverb back to defaults prunes too.
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      eq: { low: 0, high: 0 },
    }).document;
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      reverb: { mix: 0, decay: 1.5 },
    }).document;
    audio = clipOf(document, "cm").audio!;
    expect(audio.eq).toBeUndefined();
    expect(audio.reverb).toBeUndefined();
    // null removes a section outright; neutral everything removes `audio` itself.
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      compressor: null,
      pan: 0,
    }).document;
    expect(clipOf(document, "cm").audio).toBeUndefined();
    expect(JSON.stringify(clipOf(document, "cm"))).not.toContain("audio");
  });

  test("reset clears everything then applies the rest; unchanged requests keep the revision", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      pan: 0.5,
      delay: { mix: 0.4 },
    }).document;
    const noop = run(document, { type: "set_clip_audio", clipId: "cm", pan: 0.5 });
    expect(noop.changed).toBe(false);
    expect(run(document, { type: "set_clip_audio", clipId: "cm" }).changed).toBe(false);
    const reset = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      reset: true,
      eq: { mid: 4 },
    });
    expect(clipOf(reset.document, "cm").audio).toEqual({
      pan: 0,
      eq: { low: 0, lowMid: 0, mid: 4, highMid: 0, high: 0 },
    });
    const cleared = run(document, { type: "set_clip_audio", clipId: "cm", reset: true });
    expect(clipOf(cleared.document, "cm").audio).toBeUndefined();
    expect(cleared.label).toBe("Reset clip audio");
  });

  test("a compressor can be disabled without losing its settings, and is then inert", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      compressor: { ratio: 8 },
    }).document;
    expect(resolveClipAudio(clipOf(document, "cm")).compressor).toMatchObject({ ratio: 8 });
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      compressor: { enabled: false },
    }).document;
    expect(clipOf(document, "cm").audio?.compressor).toMatchObject({ enabled: false, ratio: 8 });
    expect(resolveClipAudio(clipOf(document, "cm")).compressor).toBeNull();
  });

  test("ducking validates its source track", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      duck: { enabled: true, amount: 0.7, sourceTrackId: "V1" },
    }).document;
    expect(clipOf(document, "cm").audio?.duck).toMatchObject({
      enabled: true,
      amount: 0.7,
      sourceTrackId: "V1",
    });
    expect(resolveClipAudio(clipOf(document, "cm")).duck).toMatchObject({
      amount: 0.7,
      sourceTrackId: "V1",
    });
    for (const sourceTrackId of ["A1", "T1", "missing"]) {
      expect(() =>
        run(document, { type: "set_clip_audio", clipId: "cm", duck: { sourceTrackId } }),
      ).toThrow("VIDEO_EDITOR_AUDIO_DUCK_SOURCE");
    }
    document = run(document, {
      type: "set_clip_audio",
      clipId: "cm",
      duck: { sourceTrackId: null },
    }).document;
    expect(clipOf(document, "cm").audio?.duck?.sourceTrackId).toBeUndefined();
    expect(resolveClipAudio(clipOf(document, "cm")).duck?.sourceTrackId).toBeUndefined();
  });

  test("batches share one revision and the document stays valid", () => {
    const document = project();
    const result = run(document, {
      type: "batch",
      operations: [
        { type: "set_clip", clipId: "cm", volume: 1.8 },
        { type: "set_clip_fade", clipId: "cm", fadeIn: 1, fadeOut: 2 },
        { type: "set_clip_audio", clipId: "cm", pan: 0.2, eq: { mid: -3 } },
      ],
    });
    expect(result.document.revision).toBe(document.revision + 1);
    expect(clipOf(result.document, "cm")).toMatchObject({ volume: 1.8, fadeIn: 1, fadeOut: 2 });
    expect(() => validateEditorDocument(result.document)).not.toThrow();
    expect(hasAudioProcessing(clipOf(result.document, "cm"))).toBe(true);
    expect(hasAudioProcessing(clipOf(document, "cm"))).toBe(false);
  });

  test("clip volume up to 2 is accepted", () => {
    const result = run(project(), { type: "set_clip", clipId: "cm", volume: 2 });
    expect(clipOf(result.document, "cm").volume).toBe(2);
    expect(
      editorOperationSchema.safeParse({ type: "set_clip", clipId: "cm", volume: 2.1 }).success,
    ).toBe(false);
  });
});

describe("fades through split and trim", () => {
  test("a split keeps the fade-in on the left half and the fade-out on the right half", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_fade",
      clipId: "cm",
      fadeIn: 2,
      fadeOut: 4,
    }).document;
    const split = run(document, { type: "split_clip", clipId: "cm", at: 8 }).document;
    const left = clipOf(split, "cm");
    const right = clipOf(split, "split1");
    expect(left).toMatchObject({ duration: 8, fadeIn: 2 });
    expect(left.fadeOut).toBeUndefined();
    expect(right).toMatchObject({ start: 8, duration: 12, fadeOut: 4 });
    expect(right.fadeIn).toBeUndefined();
    expect(() => validateEditorDocument(split)).not.toThrow();
  });

  test("a split inside the fade-in shortens it to the left half; a split inside the fade-out to the right half", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_fade",
      clipId: "cm",
      fadeIn: 6,
      fadeOut: 6,
    }).document;
    const early = run(document, { type: "split_clip", clipId: "cm", at: 4 }).document;
    expect(clipOf(early, "cm").fadeIn).toBe(4);
    const late = run(document, { type: "split_clip", clipId: "cm", at: 17 }).document;
    expect(clipOf(late, "split1")).toMatchObject({ duration: 3 });
    expect(clipOf(late, "split1").fadeOut).toBe(3);
  });

  test("a clip with no fades splits without gaining any", () => {
    const split = run(project(), { type: "split_clip", clipId: "cm", at: 5 }).document;
    expect(clipOf(split, "cm").fadeIn).toBeUndefined();
    expect(clipOf(split, "split1").fadeOut).toBeUndefined();
  });

  test("trimming shorter than the fades keeps the document valid and the applied fades fit", () => {
    let document = project();
    document = run(document, {
      type: "set_clip_fade",
      clipId: "cv",
      fadeIn: 4,
      fadeOut: 4,
    }).document;
    document = run(document, { type: "trim_clip", clipId: "cv", inPoint: 0, duration: 2 }).document;
    expect(() => validateEditorDocument(document)).not.toThrow();
    const clip = clipOf(document, "cv");
    const fades = effectiveFades(clip);
    expect(fades.fadeIn + fades.fadeOut).toBeCloseTo(2, 6);
    expect(fades.fadeIn).toBeCloseTo(1, 6);
    expect(fades.fadeOut).toBeCloseTo(1, 6);
  });

  test("effectiveFades leaves fades that fit untouched", () => {
    expect(effectiveFades({ duration: 10, fadeIn: 2, fadeOut: 3 })).toEqual({
      fadeIn: 2,
      fadeOut: 3,
    });
    expect(effectiveFades({ duration: 10 })).toEqual({ fadeIn: 0, fadeOut: 0 });
  });
});

describe("resolveClipAudio", () => {
  test("v1 clips resolve to neutral values", () => {
    const resolved = resolveClipAudio({});
    expect(resolved).toEqual({
      pan: 0,
      eq: { low: 0, lowMid: 0, mid: 0, highMid: 0, high: 0 },
      compressor: null,
      reverb: null,
      delay: null,
      duck: null,
    });
  });

  test("partial stored objects parse to complete ones", async () => {
    const { clipAudioSchema } = await import("./audio");
    const parsed = clipAudioSchema.parse({
      eq: { low: 2 },
      compressor: { ratio: 6 },
      duck: { enabled: true },
    });
    expect(parsed.pan).toBe(0);
    expect(parsed.eq).toEqual({ low: 2, lowMid: 0, mid: 0, highMid: 0, high: 0 });
    expect(parsed.compressor).toMatchObject({ ratio: 6, enabled: true, threshold: -24 });
    expect(parsed.duck).toMatchObject({ enabled: true, amount: 0.6 });
    // The v2 three-band shape written by the first draft of this feature still parses.
    expect(() => clipAudioSchema.parse({ eq: { low: 1, mid: 1, high: 1 } })).not.toThrow();
  });

  test("pruneClipAudio drops neutral content", () => {
    expect(pruneClipAudio({ pan: 0 })).toBeUndefined();
    expect(pruneClipAudio({ pan: 0, reverb: { ...AUDIO_DEFAULTS.reverb } })).toBeUndefined();
    expect(pruneClipAudio({ pan: 0.1 })).toEqual({ pan: 0.1 });
  });
});

// --- v1 data and undo through the real project store ---------------------------------------

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("v1 projects and undo", () => {
  const scope = { projectId: "project", workspaceId: "workspace" };
  async function storeWithV1() {
    const root = await mkdtemp(path.join(os.tmpdir(), "amble-video-audio-"));
    roots.push(root);
    const fixture = new URL("../../server/fixtures/project-v1.json", import.meta.url);
    const digest = createHash("sha256")
      .update(`${scope.projectId}\u0000${scope.workspaceId}`)
      .digest("hex")
      .slice(0, 32);
    await mkdir(path.join(root, "projects"), { recursive: true });
    await writeFile(
      path.join(root, "projects", `${digest}.json`),
      await readFile(fixture, "utf8"),
      "utf8",
    );
    let index = 0;
    return new ProjectStore({ root, now: () => NOW, id: () => `id${++index}` });
  }

  test("a v1 clip has no audio fields and keeps working; edits store v2 fields and undo removes them", async () => {
    const store = await storeWithV1();
    const before = await store.snapshot(scope);
    const music = before.document.clips.find((clip) => clip.id === "clip_music") as MediaClip;
    expect(music.audio).toBeUndefined();
    expect(music.fadeIn).toBeUndefined();
    expect(music.volume).toBe(0.8);
    expect(resolveClipAudio(music).pan).toBe(0);

    const edited = await store.apply(scope, before.document.revision, "manual", (document) =>
      applyEditorOperation(
        document,
        op({
          type: "batch",
          operations: [
            { type: "set_clip_fade", clipId: "clip_music", fadeOut: 2 },
            { type: "set_clip_audio", clipId: "clip_music", duck: { enabled: true, amount: 0.5 } },
          ],
        }),
        { now: NOW, actor: "manual", id: () => "unused" },
      ),
    );
    const next = edited.document.clips.find((clip) => clip.id === "clip_music") as MediaClip;
    expect(next).toMatchObject({ fadeOut: 2, audio: { duck: { enabled: true, amount: 0.5 } } });

    const undone = await store.undo(scope, edited.document.revision);
    const restored = undone.document.clips.find((clip) => clip.id === "clip_music") as MediaClip;
    expect(restored.audio).toBeUndefined();
    expect(restored.fadeOut).toBeUndefined();
    const redone = await store.redo(scope, undone.document.revision);
    expect(
      (redone.document.clips.find((clip) => clip.id === "clip_music") as MediaClip).fadeOut,
    ).toBe(2);
  });
});
