import { AnimateTab } from "./animate";
import { AudioTab } from "./audio";
import { ColorTab } from "./color";
import { EffectsTab } from "./effects";
import { ProjectTab } from "./project";
import { ShapeTab } from "./shape";
import { SpeedTab } from "./speed";
import { TextTab } from "./text";
import { TransformTab } from "./transform";
import type { InspectorTab } from "./types";

export type { InspectorTab, InspectorTabProps } from "./types";

const hasClip = (clip: unknown) => clip !== null;

/**
 * The inspector tab registry, in display order. A stream fills its tab's component in
 * client/inspector/<id>.tsx; adding a brand-new tab is one append-only entry here.
 */
export const INSPECTOR_TABS: readonly InspectorTab[] = [
  { id: "transform", label: "Transform", appliesTo: hasClip, Component: TransformTab },
  { id: "color", label: "Color", appliesTo: hasClip, Component: ColorTab },
  { id: "effects", label: "Effects", appliesTo: hasClip, Component: EffectsTab },
  { id: "audio", label: "Audio", appliesTo: (clip) => clip?.kind === "media", Component: AudioTab },
  { id: "speed", label: "Speed", appliesTo: (clip) => clip?.kind === "media", Component: SpeedTab },
  { id: "animate", label: "Animate", appliesTo: hasClip, Component: AnimateTab },
  { id: "text", label: "Text", appliesTo: () => true, Component: TextTab },
  { id: "project", label: "Project", appliesTo: () => true, Component: ProjectTab },
  // Stream E: shape clips get their own tab (appended; shows only for a selected shape).
  { id: "shape", label: "Shape", appliesTo: (clip) => clip?.kind === "shape", Component: ShapeTab },
];

/** The tab to show: the preferred one if it applies, else Project (no selection) or the first. */
export function activeInspectorTab(preferred: string, clip: unknown): InspectorTab {
  const applicable = INSPECTOR_TABS.filter((tab) => tab.appliesTo(clip as never));
  return (
    applicable.find((tab) => tab.id === preferred) ??
    (clip === null ? applicable.find((tab) => tab.id === "project") : undefined) ??
    applicable[0]!
  );
}
