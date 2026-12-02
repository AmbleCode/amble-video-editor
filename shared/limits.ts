// Core limits. Kept free of imports so feature modules and editor.ts can both use
// them without an import cycle. editor.ts re-exports every constant.
export const VIDEO_EDITOR_SCHEMA_VERSION = 2;
export const VIDEO_EDITOR_MAX_ASSETS = 100;
export const VIDEO_EDITOR_MAX_CLIPS = 500;
export const VIDEO_EDITOR_MAX_DURATION = 3_600;
export const VIDEO_EDITOR_MAX_EXPORT_SECONDS = 600;
export const VIDEO_EDITOR_MAX_HISTORY = 50;
export const VIDEO_EDITOR_MAX_IMPORT_BYTES = 512 * 1024 * 1024;
export const VIDEO_EDITOR_MAX_EXPORT_BYTES = 1024 * 1024 * 1024;
export const VIDEO_EDITOR_MAX_PROJECT_BYTES = 2 * 1024 * 1024 * 1024;
export const VIDEO_EDITOR_MAX_JOBS = 20;
export const VIDEO_EDITOR_EXPORT_STALE_MS = 300_000;
export const VIDEO_EDITOR_MAX_TRACKS = 12;
