import { describe, expect, test } from "vitest";
import type { BrowserWindow } from "../dom";
import { probeRecording, recordErrorCode, recorderMime, recordingName } from "./recorder";

const win = (over: Record<string, unknown>) => over as unknown as BrowserWindow;

describe("recording support", () => {
  test("nothing is available without MediaRecorder or media devices", () => {
    const none = { screen: false, camera: false, voice: false };
    expect(probeRecording(null)).toEqual(none);
    expect(probeRecording(win({}))).toEqual(none);
    expect(probeRecording(win({ MediaRecorder: {} }))).toEqual(none);
    expect(probeRecording(win({ MediaRecorder: {}, navigator: {} }))).toEqual(none);
  });

  test("each source needs its own capture call", () => {
    const base = { MediaRecorder: {} };
    expect(
      probeRecording(win({ ...base, navigator: { mediaDevices: { getUserMedia() {} } } })),
    ).toEqual({ screen: false, camera: true, voice: true });
    expect(
      probeRecording(win({ ...base, navigator: { mediaDevices: { getDisplayMedia() {} } } })),
    ).toEqual({ screen: true, camera: false, voice: false });
  });

  test("recorderMime picks the first supported type for the source", () => {
    const only = (...types: string[]) =>
      win({ MediaRecorder: { isTypeSupported: (t: string) => types.includes(t) } });
    expect(recorderMime(only("video/webm;codecs=vp8,opus", "video/webm"), "screen")).toBe(
      "video/webm;codecs=vp8,opus",
    );
    expect(recorderMime(only("video/mp4"), "camera")).toBe("video/mp4");
    expect(recorderMime(only("audio/webm"), "voice")).toBe("audio/webm");
    expect(recorderMime(only("video/webm"), "voice")).toBeNull(); // a video type is no use for audio
    expect(recorderMime(only(), "screen")).toBeNull();
    expect(recorderMime(win({}), "screen")).toBeNull();
  });
});

describe("recording errors and names", () => {
  test("recordErrorCode maps browser failures to codes", () => {
    const named = (name: string) => Object.assign(new Error("x"), { name });
    expect(recordErrorCode(named("NotAllowedError"))).toBe("VIDEO_EDITOR_RECORD_DENIED");
    expect(recordErrorCode(named("SecurityError"))).toBe("VIDEO_EDITOR_RECORD_DENIED");
    expect(recordErrorCode(named("NotFoundError"))).toBe("VIDEO_EDITOR_RECORD_UNAVAILABLE");
    expect(recordErrorCode(named("NotReadableError"))).toBe("VIDEO_EDITOR_RECORD_UNAVAILABLE");
    expect(recordErrorCode(named("AbortError"))).toBe("VIDEO_EDITOR_RECORD_FAILED");
    expect(recordErrorCode(new Error("VIDEO_EDITOR_RECORD_EMPTY happened"))).toBe(
      "VIDEO_EDITOR_RECORD_EMPTY",
    );
    expect(recordErrorCode(null)).toBe("VIDEO_EDITOR_RECORD_FAILED");
    expect(recordErrorCode("string")).toBe("VIDEO_EDITOR_RECORD_FAILED");
  });

  test("recordingName is sortable and picks the extension from the container", () => {
    const at = new Date(2026, 10, 2, 9, 5, 7);
    expect(recordingName("screen", "video/webm;codecs=vp9", at)).toBe(
      "Screen recording 2026-11-02 09-05-07.webm",
    );
    expect(recordingName("camera", "video/mp4", at)).toBe("Webcam recording 2026-11-02 09-05-07.mp4");
    expect(recordingName("voice", "audio/mp4", at)).toBe("Voice-over 2026-11-02 09-05-07.m4a");
    expect(recordingName("voice", "audio/ogg;codecs=opus", at)).toBe(
      "Voice-over 2026-11-02 09-05-07.ogg",
    );
  });
});
