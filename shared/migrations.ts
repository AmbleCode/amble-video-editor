import { VIDEO_EDITOR_SCHEMA_VERSION } from "./limits";

// Stored projects carry `schemaVersion`. Reading migrates older shapes in memory; the
// file is rewritten in the current shape on the next write, and the store keeps the
// previous file beside it (`<file>.previous.json`) as before.
//
// v1 -> v2: every field v2 adds is optional with a neutral default, so a v1 document is
// already valid v2 data once its version number is raised. Later bumps add an entry here.

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Steps keyed by the version they upgrade FROM. */
const DOCUMENT_STEPS: Record<number, (document: Json) => Json> = {
  1: (document) => ({ ...document, schemaVersion: 2 }),
};

/** Upgrades a stored document to the current version. Unknown shapes pass through unchanged. */
export function migrateDocument(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  let current: Json = raw;
  while (
    typeof current.schemaVersion === "number" &&
    current.schemaVersion < VIDEO_EDITOR_SCHEMA_VERSION
  ) {
    const step = DOCUMENT_STEPS[current.schemaVersion];
    if (!step) return raw;
    current = step(current);
  }
  return current;
}

function migrateHistory(entries: unknown): unknown {
  if (!Array.isArray(entries)) return entries;
  return entries.map((entry) =>
    isRecord(entry) ? { ...entry, document: migrateDocument(entry.document) } : entry,
  );
}

/** Upgrades a whole stored project file: the wrapper, its document and both histories. */
export function migrateStoredProject(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if (typeof raw.schemaVersion !== "number" || raw.schemaVersion >= VIDEO_EDITOR_SCHEMA_VERSION)
    return raw;
  return {
    ...raw,
    schemaVersion: VIDEO_EDITOR_SCHEMA_VERSION,
    document: migrateDocument(raw.document),
    past: migrateHistory(raw.past),
    future: migrateHistory(raw.future),
  };
}
