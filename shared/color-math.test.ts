import { describe, expect, test } from "vitest";
import {
  BUILTIN_LUTS,
  LUT_MAX_SIZE,
  adjustHsl,
  base64TextToBytes,
  buildGrade,
  buildHslTables,
  builtinLut,
  bytesToBase64Text,
  curveTable,
  decodeLut,
  encodeLut,
  gradePixel,
  gradePixels,
  importCube,
  isIdentityCurve,
  isNeutralColor,
  parseCube,
  resampleLut,
  sampleLut,
  toneChannel,
  type ToneParams,
} from "./color-math";
import { DEFAULT_COLOR, colorSchema } from "./features/color";

const neutralTone: ToneParams = {
  exposure: 0,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  lift: 0,
  gamma: 1,
  gain: 1,
};

function identityCube(size: number): string {
  const lines = ['TITLE "Identity"', `LUT_3D_SIZE ${size}`];
  for (let b = 0; b < size; b += 1)
    for (let g = 0; g < size; g += 1)
      for (let r = 0; r < size; r += 1)
        lines.push(`${r / (size - 1)} ${g / (size - 1)} ${b / (size - 1)}`);
  return lines.join("\n");
}

describe("curves", () => {
  test("identity and flat curves", () => {
    expect(
      isIdentityCurve([
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ]),
    ).toBe(true);
    expect(isIdentityCurve(undefined)).toBe(true);
    const table = curveTable(undefined);
    expect(table[0]).toBe(0);
    expect(table[128]).toBe(128);
    expect(table[255]).toBe(255);
  });

  test("a lifted black point raises the shadows and is flat beyond the end points", () => {
    const table = curveTable([
      { x: 0, y: 0.2 },
      { x: 1, y: 1 },
    ]);
    expect(table[0]).toBe(51);
    expect(table[255]).toBe(255);
    const clipped = curveTable([
      { x: 0.25, y: 0.1 },
      { x: 0.75, y: 0.9 },
    ]);
    expect(clipped[0]).toBe(Math.round(0.1 * 255));
    expect(clipped[255]).toBe(Math.round(0.9 * 255));
  });

  test("control points may arrive unsorted and the curve never overshoots (monotone)", () => {
    const points = [
      { x: 1, y: 1 },
      { x: 0.5, y: 0.2 },
      { x: 0, y: 0 },
      { x: 0.8, y: 0.25 },
    ];
    const table = curveTable(points);
    for (let index = 1; index < 256; index += 1)
      expect(table[index]!).toBeGreaterThanOrEqual(table[index - 1]!);
    expect(table[128]).toBeGreaterThan(40);
    expect(table[128]).toBeLessThan(80);
  });

  test("an S curve darkens shadows and brightens highlights", () => {
    const table = curveTable([
      { x: 0, y: 0 },
      { x: 0.25, y: 0.15 },
      { x: 0.75, y: 0.85 },
      { x: 1, y: 1 },
    ]);
    expect(table[64]).toBeLessThan(64);
    expect(table[192]).toBeGreaterThan(192);
    expect(table[128]).toBeGreaterThanOrEqual(126);
    expect(table[128]).toBeLessThanOrEqual(130);
  });
});

describe("tone maths", () => {
  test("neutral parameters are the identity", () => {
    for (const value of [0, 0.25, 0.5, 1]) {
      for (const channel of ["r", "g", "b"] as const)
        expect(toneChannel(value, channel, neutralTone)).toBeCloseTo(value, 6);
    }
  });

  test("exposure doubles per stop, warm raises red and lowers blue", () => {
    expect(toneChannel(0.25, "g", { ...neutralTone, exposure: 1 })).toBeCloseTo(0.5, 6);
    expect(toneChannel(0.4, "r", { ...neutralTone, temperature: 0.5 })).toBeGreaterThan(0.4);
    expect(toneChannel(0.4, "b", { ...neutralTone, temperature: 0.5 })).toBeLessThan(0.4);
    expect(toneChannel(0.4, "g", { ...neutralTone, tint: 0.5 })).toBeLessThan(0.4);
  });

  test("shadows lift darks more than lights, highlights the reverse, gamma and lift behave", () => {
    const shadows = { ...neutralTone, shadows: 1 };
    expect(toneChannel(0.1, "g", shadows) - 0.1).toBeGreaterThan(
      toneChannel(0.9, "g", shadows) - 0.9,
    );
    const highlights = { ...neutralTone, highlights: -1 };
    expect(toneChannel(0.9, "g", highlights)).toBeLessThan(0.9);
    expect(toneChannel(0.1, "g", highlights)).toBeCloseTo(0.1, 1);
    expect(toneChannel(0.5, "g", { ...neutralTone, gamma: 2 })).toBeCloseTo(Math.sqrt(0.5), 6);
    expect(toneChannel(0, "g", { ...neutralTone, lift: 0.2 })).toBeCloseTo(0.2, 6);
    expect(toneChannel(1, "g", { ...neutralTone, gain: 0.5 })).toBeCloseTo(0.5, 6);
    expect(toneChannel(0.9, "g", { ...neutralTone, gain: 4 })).toBe(1);
  });
});

describe("grade", () => {
  test("an ungraded colour is neutral and builds no grade", () => {
    expect(isNeutralColor(DEFAULT_COLOR)).toBe(true);
    expect(buildGrade(DEFAULT_COLOR)).toBeNull();
    expect(isNeutralColor(colorSchema.parse({ exposure: 0.5 }))).toBe(false);
  });

  test("tables map pixels, per channel gain tints, curves compose after the tone chain", () => {
    const warm = buildGrade(colorSchema.parse({ temperature: 0.6 }))!;
    const [r, g, b] = gradePixel(warm, 100, 100, 100);
    expect(r).toBeGreaterThan(100);
    expect(g).toBe(100);
    expect(b).toBeLessThan(100);
    const curved = buildGrade(
      colorSchema.parse({
        curves: {
          master: [
            { x: 0, y: 0.5 },
            { x: 1, y: 1 },
          ],
        },
      }),
    )!;
    expect(gradePixel(curved, 0, 0, 0)).toEqual([128, 128, 128]);
    const wheels = buildGrade(colorSchema.parse({ gain: { r: 0.5, g: 1, b: 1 } }))!;
    expect(gradePixel(wheels, 200, 200, 200)).toEqual([100, 200, 200]);
  });

  test("gradePixels edits RGBA bytes in place and leaves alpha alone", () => {
    const grade = buildGrade(colorSchema.parse({ exposure: 1 }))!;
    const data = new Uint8ClampedArray([50, 60, 70, 255, 200, 10, 0, 128]);
    gradePixels(data, grade);
    expect(Array.from(data)).toEqual([100, 120, 140, 255, 255, 20, 0, 128]);
  });
});

describe("hsl bands", () => {
  test("no active entries give no tables", () => {
    expect(buildHslTables([{ band: "red", hue: 0, saturation: 0, luminance: 0 }])).toBeNull();
    expect(buildHslTables(undefined)).toBeNull();
  });

  test("desaturating red leaves blue alone and greys out a red pixel", () => {
    const tables = buildHslTables([{ band: "red", hue: 0, saturation: -1, luminance: 0 }])!;
    const [r, g, b] = adjustHsl(tables, 255, 0, 0);
    expect(Math.abs(r - g)).toBeLessThan(3);
    expect(Math.abs(g - b)).toBeLessThan(3);
    expect(adjustHsl(tables, 0, 0, 255)).toEqual([0, 0, 255]);
    expect(adjustHsl(tables, 128, 128, 128)).toEqual([128, 128, 128]);
  });

  test("a hue shift on green moves it toward yellow or aqua", () => {
    const tables = buildHslTables([{ band: "green", hue: 1, saturation: 0, luminance: 0 }])!;
    const [r, g, b] = adjustHsl(tables, 0, 255, 0);
    expect(b).toBeGreaterThan(r); // +30 degrees from 120 is 150, toward aqua
    expect(g).toBe(255);
  });
});

describe(".cube parsing and 3D LUTs", () => {
  test("parses an identity table and samples it back", () => {
    const { title, lut } = parseCube(identityCube(5));
    expect(title).toBe("Identity");
    expect(lut.size).toBe(5);
    const out = [0, 0, 0];
    sampleLut(lut, 0.3, 0.6, 0.9, out);
    expect(out[0]).toBeCloseTo(0.3, 5);
    expect(out[1]).toBeCloseTo(0.6, 5);
    expect(out[2]).toBeCloseTo(0.9, 5);
  });

  test("red varies fastest, comments and blank lines are ignored, DOMAIN scales values", () => {
    const text = [
      "# comment",
      "",
      "LUT_3D_SIZE 2",
      "DOMAIN_MIN 0 0 0",
      "DOMAIN_MAX 2 2 2",
      "0 0 0",
      "2 0 0",
      "0 2 0",
      "2 2 0",
      "0 0 2",
      "2 0 2",
      "0 2 2",
      "2 2 2",
    ].join("\n");
    const { lut } = parseCube(text);
    expect(Array.from(lut.data.slice(3, 6))).toEqual([1, 0, 0]);
    expect(Array.from(lut.data.slice(6, 9))).toEqual([0, 1, 0]);
    expect(Array.from(lut.data.slice(12, 15))).toEqual([0, 0, 1]);
  });

  test("malformed, 1D and oversized files are rejected with codes", () => {
    expect(() => parseCube("LUT_1D_SIZE 4\n0 0 0")).toThrow("VIDEO_EDITOR_LUT_INVALID");
    expect(() => parseCube("0 0 0")).toThrow("VIDEO_EDITOR_LUT_INVALID");
    expect(() => parseCube("LUT_3D_SIZE 2\n0 0 0\n1 1 1")).toThrow("VIDEO_EDITOR_LUT_INVALID");
    expect(() => parseCube("LUT_3D_SIZE 2\n" + "x y z\n".repeat(8))).toThrow(
      "VIDEO_EDITOR_LUT_INVALID",
    );
    expect(() => parseCube("LUT_3D_SIZE 1")).toThrow("VIDEO_EDITOR_LUT_INVALID");
    expect(() => parseCube("LUT_3D_SIZE 200")).toThrow("VIDEO_EDITOR_LUT_TOO_LARGE");
    expect(() => parseCube("# ".repeat(5_000_000))).toThrow("VIDEO_EDITOR_LUT_TOO_LARGE");
    expect(() => parseCube(identityCube(2) + "\n0 0 0")).toThrow("VIDEO_EDITOR_LUT_INVALID");
  });

  test("a 33 point table is resampled to the stored size and still reproduces colours", () => {
    const stored = importCube(identityCube(33));
    expect(stored.size).toBe(LUT_MAX_SIZE);
    expect(stored.name).toBe("Identity");
    const lut = decodeLut(stored.size, stored.data)!;
    const out = [0, 0, 0];
    sampleLut(lut, 0.5, 0.25, 0.75, out);
    expect(out[0]! * 255).toBeCloseTo(127.5, -0.5);
    expect(out[1]! * 255).toBeCloseTo(63.75, -0.5);
    expect(out[2]! * 255).toBeCloseTo(191.25, -0.5);
    // The encoded size is bounded so a project stays small.
    expect(stored.data.length).toBeLessThanOrEqual(20_000);
  });

  test("encode and decode round trip, and bad input decodes to null", () => {
    const lut = resampleLut(parseCube(identityCube(2)).lut, 4);
    const encoded = encodeLut(lut);
    const decoded = decodeLut(encoded.size, encoded.data)!;
    expect(decoded.size).toBe(4);
    for (let index = 0; index < lut.data.length; index += 1) {
      expect(decoded.data[index]).toBeCloseTo(lut.data[index]!, 2);
    }
    expect(decodeLut(4, "AAAA")).toBeNull();
    expect(decodeLut(40, encoded.data)).toBeNull();
    expect(decodeLut(4, "not base64!")).toBeNull();
  });

  test("base64 helpers match the standard alphabet", () => {
    expect(bytesToBase64Text(new Uint8Array([72, 101, 108, 108, 111]))).toBe("SGVsbG8=");
    expect(Array.from(base64TextToBytes("SGVsbG8=")!)).toEqual([72, 101, 108, 108, 111]);
    expect(base64TextToBytes("abc")).toBeNull();
  });

  test("built-in LUTs exist, stay inside 0..1 and noir is monochrome", () => {
    for (const entry of BUILTIN_LUTS) {
      const lut = builtinLut(entry.id)!;
      expect(lut.size).toBe(LUT_MAX_SIZE);
      expect(Math.min(...lut.data)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...lut.data)).toBeLessThanOrEqual(1);
    }
    expect(builtinLut("missing")).toBeNull();
    const noir = buildGrade(colorSchema.parse({ lut: { id: "noir", intensity: 1 } }))!;
    const [r, g, b] = gradePixel(noir, 200, 80, 40);
    expect(Math.abs(r - g)).toBeLessThan(3);
    expect(Math.abs(g - b)).toBeLessThan(3);
    const half = buildGrade(colorSchema.parse({ lut: { id: "noir", intensity: 0 } }))!;
    expect(gradePixel(half, 200, 80, 40)).toEqual([200, 80, 40]);
  });
});
