// The feature registry. Each feature owns one file in this folder and contributes zod
// fragments (see compose.ts), operations, validators, capabilities and agent notes.
//
// Adding to a feature never needs an edit here. Adding a brand-new feature is two
// append-only lines: import it and add it to FEATURES (plus one spread in compose.ts
// if it contributes fields).
import { audioFeature } from "./audio";
import { colorFeature } from "./color";
import { compositeFeature } from "./composite";
import { filtersFeature } from "./filters";
import { keyframesFeature } from "./keyframes";
import { layersFeature } from "./layers";
import { markersFeature } from "./markers";
import { masterAudioFeature } from "./master-audio";
import { reframeFeature } from "./reframe";
import { shapesFeature } from "./shapes";
import { speedFeature } from "./speed";
import { subtitlesFeature } from "./subtitles";
import { textFeature } from "./text";
import { tracksFeature } from "./tracks";
import { transformFeature } from "./transform";
import { transitionFeature } from "./transition";
import type { FeatureOperation } from "./types";

export const EDITOR_FEATURES = [
  tracksFeature,
  markersFeature,
  transformFeature,
  filtersFeature,
  colorFeature,
  compositeFeature,
  keyframesFeature,
  transitionFeature,
  speedFeature,
  audioFeature,
  masterAudioFeature,
  textFeature,
  shapesFeature,
  subtitlesFeature,
  layersFeature,
  reframeFeature,
] as const;

/** Every feature operation schema, as a typed tuple so `EditorOperation` stays precise. */
const featureOperations = [
  ...tracksFeature.operations,
  ...markersFeature.operations,
  ...transformFeature.operations,
  ...filtersFeature.operations,
  ...colorFeature.operations,
  ...compositeFeature.operations,
  ...keyframesFeature.operations,
  ...transitionFeature.operations,
  ...speedFeature.operations,
  ...audioFeature.operations,
  ...masterAudioFeature.operations,
  ...textFeature.operations,
  ...shapesFeature.operations,
  ...subtitlesFeature.operations,
  ...layersFeature.operations,
  ...reframeFeature.operations,
] as const;
type SchemasOf<Operations extends readonly { schema: unknown }[]> = {
  [Index in keyof Operations]: Operations[Index] extends { schema: infer Schema } ? Schema : never;
};
export type FeatureOperationSchemas = SchemasOf<typeof featureOperations>;
export const featureOperationSchemas = (featureOperations as readonly FeatureOperation[]).map(
  (operation) => operation.schema,
) as unknown as FeatureOperationSchemas;

export { adjustmentClipSchema, layerClipSchemas } from "./layers";
export {
  documentShape,
  mediaClipShape,
  titleStyleExtension,
  trackShape,
  visualClipShape,
} from "./compose";
export type { EditorFeature, FeatureEdit, FeatureOperation } from "./types";
export { defineFeatureOperation } from "./types";
