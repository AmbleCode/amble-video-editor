import { describe, expect, test } from "vitest";
import type { VideoAsset } from "../../shared/editor";
import { blobAsFile, looksImportable, probeAssetDuration } from "../media";
import { lengthBadge, sizeLabel, visibleAssets } from "./bin-model";
import { ASSET_DRAG_MIME, dragPayload, parseDragPayload } from "./drag-payload";
import { probeRecording, recordErrorCode, recordingName } from "./recorder";
import { containRect, thumbnailTime } from "./thumbnails";

function asset(
  id: string,
  name: string,
  kind: VideoAsset["kind"],
  bytes: number,
  duration: number | null,
): VideoAsset {
  return {
    id,
    kind,
    name,
    mime: `${kind}/x`,
    bytes,
    duration,
    width: null,
    height: null,
    missing: false,
    source: { kind: "store", key: `assets/${id}/${name}` },
  };
}

const ASSETS = [
  asset("a", "Beach 10.mp4", "video", 5_000_000, 30),
  asset("b", "beach 2.mp4", "video", 9_000_000, 5),
  asset("c", "Theme.mp3", "audio", 3_000_000, 120),
  asset("d", "Logo.png", "image", 20_000, null),
];

describe("media bin model", () => {
  test("filters by kind and name, case-insensitively", () => {
    expect(
      visibleAssets(ASSETS, { query: "BEACH", kind: "all", sort: "oldest" }).map((a) => a.id),
    ).toEqual(["a", "b"]);
    expect(
      visibleAssets(ASSETS, { query: "", kind: "audio", sort: "oldest" }).map((a) => a.id),
    ).toEqual(["c"]);
    expect(visibleAssets(ASSETS, { query: "zzz", kind: "all", sort: "oldest" })).toEqual([]);
  });

  test("sorts newest first, by natural name, length and size", () => {
    const ids = (sort: "newest" | "name" | "length" | "size") =>
      visibleAssets(ASSETS, { query: "", kind: "all", sort }).map((a) => a.id);
    expect(ids("newest")).toEqual(["d", "c", "b", "a"]);
    expect(ids("name")).toEqual(["b", "a", "d", "c"]);
    expect(ids("length")).toEqual(["c", "a", "b", "d"]);
    expect(ids("size")).toEqual(["b", "a", "c", "d"]);
  });

  test("badges", () => {
    expect(lengthBadge(65.4)).toBe("1:05");
    expect(lengthBadge(null)).toBe("");
    expect(sizeLabel(2_621_440)).toBe("2.5 MiB");
    expect(sizeLabel(100)).toBe("1 KiB");
  });
});

describe("drag payload", () => {
  test("round trips and rejects foreign data", () => {
    const text = dragPayload(ASSETS[0]!);
    expect(ASSET_DRAG_MIME).toBe("application/x-amble-video-asset");
    expect(parseDragPayload(text)).toMatchObject({ assetId: "a", kind: "video", duration: 30 });
    expect(parseDragPayload("nope")).toBeNull();
    expect(
      parseDragPayload(
        JSON.stringify({ v: 1, assetId: "../x", kind: "video", name: "n", duration: 1 }),
      ),
    ).toBeNull();
    expect(parseDragPayload(null)).toBeNull();
  });
});

describe("thumbnails and files", () => {
  test("contain fit and frame time", () => {
    expect(containRect(1920, 1080, 160, 90)).toEqual({ x: 0, y: 0, width: 160, height: 90 });
    expect(containRect(1080, 1920, 160, 90)).toEqual({ x: 55, y: 0, width: 51, height: 90 });
    expect(thumbnailTime(60)).toBe(1);
    expect(thumbnailTime(4)).toBeCloseTo(0.4);
    expect(thumbnailTime(Infinity)).toBe(0);
  });

  test("recognises importable drops by type or extension and wraps blobs", () => {
    const file = (name: string, type: string) => ({
      name,
      type,
      size: 1,
      arrayBuffer: async () => new ArrayBuffer(0),
      slice: () => file(name, type),
    });
    expect(looksImportable(file("a.mov", ""))).toBe(true);
    expect(looksImportable(file("a.txt", "text/plain"))).toBe(false);
    expect(looksImportable(file("x", "audio/ogg"))).toBe(true);
    const small = {
      size: 3,
      type: "",
      arrayBuffer: async () => new ArrayBuffer(3),
      slice: () => {
        throw new Error("unused");
      },
    };
    const wrapped = blobAsFile(
      { size: 10, type: "", arrayBuffer: async () => new ArrayBuffer(10), slice: () => small },
      "r.webm",
      "video/webm",
    );
    expect(wrapped.slice(0, 3).size).toBe(3);
    expect(wrapped.name).toBe("r.webm");
  });
});

describe("probeAssetDuration", () => {
  function fakeBrowser(duration: number, fail = false) {
    return {
      document: {
        createElement: () => {
          const listeners = new Map<string, () => void>();
          const video = {
            preload: "",
            duration,
            videoWidth: 320,
            videoHeight: 240,
            remove: () => undefined,
            addEventListener: (type: string, listener: () => void) => {
              listeners.set(type, listener);
              setTimeout(() => {
                if (type === (fail ? "error" : "loadedmetadata")) listener();
              }, 0);
            },
          };
          return video;
        },
      },
    } as never;
  }
  const urls = { resolve: async () => "blob:x", dispose: () => undefined };
  const unknown = asset("w", "qa-clip.mp4", "video", 30_387, null);

  test("reads the real length of a workspace-imported clip instead of a default", async () => {
    expect(await probeAssetDuration(fakeBrowser(2), urls, unknown)).toBe(2);
  });

  test("returns null, never a fabricated length, when the file cannot be probed", async () => {
    expect(await probeAssetDuration(fakeBrowser(2, true), urls, unknown)).toBeNull();
    expect(await probeAssetDuration(fakeBrowser(Number.NaN), urls, unknown)).toBeNull();
    expect(
      await probeAssetDuration(fakeBrowser(2), urls, asset("i", "a.png", "image", 5, null)),
    ).toBeNull();
  });

  test("keeps a recorded length without probing", async () => {
    const known = asset("k", "k.mp4", "video", 10, 7);
    expect(await probeAssetDuration(null as never, urls, known)).toBe(7);
  });
});

describe("recording probes", () => {
  test("hides sources the browser lacks", () => {
    const none = { screen: false, camera: false, voice: false };
    expect(probeRecording(null)).toEqual(none);
    expect(
      probeRecording({
        MediaRecorder: class MediaRecorder {
          state = "inactive";
        },
      } as never),
    ).toEqual(none);
    const phone = {
      MediaRecorder: class MediaRecorder {
        state = "inactive";
      },
      navigator: { mediaDevices: { getUserMedia: async () => ({}) } },
    } as never;
    expect(probeRecording(phone)).toEqual({ screen: false, camera: true, voice: true });
    const full = {
      MediaRecorder: class MediaRecorder {
        state = "inactive";
      },
      navigator: {
        mediaDevices: { getUserMedia: async () => ({}), getDisplayMedia: async () => ({}) },
      },
    } as never;
    expect(probeRecording(full).screen).toBe(true);
    const noRecorder = { navigator: { mediaDevices: { getUserMedia: async () => ({}) } } } as never;
    expect(probeRecording(noRecorder)).toEqual(none);
  });

  test("explains permission and device errors", () => {
    expect(recordErrorCode({ name: "NotAllowedError" })).toBe("VIDEO_EDITOR_RECORD_DENIED");
    expect(recordErrorCode({ name: "NotFoundError" })).toBe("VIDEO_EDITOR_RECORD_UNAVAILABLE");
    expect(recordErrorCode(new Error("boom"))).toBe("VIDEO_EDITOR_RECORD_FAILED");
    expect(recordErrorCode(new Error("VIDEO_EDITOR_RECORD_EMPTY"))).toBe(
      "VIDEO_EDITOR_RECORD_EMPTY",
    );
  });

  test("names recordings portably", () => {
    const at = new Date(2026, 10, 2, 9, 5, 7);
    expect(recordingName("screen", "video/webm;codecs=vp9", at)).toBe(
      "Screen recording 2026-11-02 09-05-07.webm",
    );
    expect(recordingName("voice", "audio/mp4", at)).toBe("Voice-over 2026-11-02 09-05-07.m4a");
  });
});
