import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { CAPTION_RUNTIME_FILES } from "../shared/captions";

// The host checks the shipped caption runtime against PROVENANCE.json before offering
// auto-captions (VIDEO_EDITOR_CAPTION_RUNTIME_MISSING / _DAMAGED). A rename or a format pass over
// vendor/ silently turns auto-captions off, so the shipped files are checked here as well.
const vendor = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "vendor");

async function provenance(): Promise<Record<string, { bytes: number; sha256: string }>> {
  const parsed = JSON.parse(await readFile(path.join(vendor, "PROVENANCE.json"), "utf8")) as {
    files: Record<string, { bytes: number; sha256: string }>;
  };
  return parsed.files;
}

test("every caption runtime file the panel loads is recorded in PROVENANCE.json", async () => {
  const files = await provenance();
  for (const name of CAPTION_RUNTIME_FILES) expect(Object.keys(files)).toContain(name);
});

test("every vendored file matches its recorded size and checksum byte for byte", async () => {
  for (const [name, expected] of Object.entries(await provenance())) {
    const bytes = await readFile(path.join(vendor, name));
    expect({ name, bytes: bytes.length }).toEqual({ name, bytes: expected.bytes });
    expect({ name, sha256: createHash("sha256").update(bytes).digest("hex") }).toEqual({
      name,
      sha256: expected.sha256,
    });
  }
});
