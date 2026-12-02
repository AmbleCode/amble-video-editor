import { describe, expect, test } from "vitest";
import { buildVideoCapabilities } from "./capabilities";

describe("capabilities report what the export accepts", () => {
  const capabilities = buildVideoCapabilities();

  test("range-limited export is listed with its bounds", () => {
    expect(capabilities.enums.exportOptions).toContain("range");
    expect(capabilities.ranges["export.rangeSeconds"]![0]).toBe(0.1);
    expect(capabilities.enums.exportPresets).toContain("youtube-1080p");
  });

  test("local captions are listed with the model and the clip length limit", () => {
    expect(capabilities.enums.localCaptionModels).toEqual(["whisper-tiny.en"]);
    expect(capabilities.ranges["captions.clipSeconds"]).toEqual([0.3, 1800]);
  });
});
