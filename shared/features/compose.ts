// Composes the zod fragments each feature contributes into the shapes editor.ts uses.
// Appending a feature means adding one spread per group it contributes to. Nothing
// else in the document schema needs to change.
import { audioMediaShape } from "./audio";
import { colorVisualShape } from "./color";
import { compositeMediaShape, compositeVisualShape } from "./composite";
import { filtersVisualShape } from "./filters";
import { keyframesVisualShape } from "./keyframes";
import { markersDocumentShape } from "./markers";
import { masterAudioDocumentShape } from "./master-audio";
import { speedMediaShape } from "./speed";
import { subtitlesDocumentShape } from "./subtitles";
import { textStyleShape } from "./text";
import { tracksTrackShape } from "./tracks";
import { transformMediaShape, transformVisualShape } from "./transform";
import { transitionVisualShape } from "./transition";

/** Optional fields on every clip kind (media, title, shape, adjustment). */
export const visualClipShape = {
  ...transformVisualShape,
  ...filtersVisualShape,
  ...colorVisualShape,
  ...compositeVisualShape,
  ...keyframesVisualShape,
  ...transitionVisualShape,
};

/** Optional fields on media clips only (they have pixels and audio). */
export const mediaClipShape = {
  ...transformMediaShape,
  ...compositeMediaShape,
  ...speedMediaShape,
  ...audioMediaShape,
};

/** Optional fields on tracks. */
export const trackShape = { ...tracksTrackShape };

/** Optional fields on the document. */
export const documentShape = {
  ...markersDocumentShape,
  ...masterAudioDocumentShape,
  ...subtitlesDocumentShape,
};

/** Optional fields on a title's style. */
export const titleStyleExtension = { ...textStyleShape };
