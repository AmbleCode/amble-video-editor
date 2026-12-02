import type { ComponentType } from "react";
import type { GlyphName } from "../icons";
import type { EditorApi } from "../state";
import { CaptionsTool } from "../tools/captions";
import { EffectsTool } from "../tools/effects";
import { GraphicsTool } from "../tools/graphics";
import { MediaTool } from "../tools/media";
import { TextTool } from "../tools/text";
import { TransitionsTool } from "../tools/transitions";

export interface ToolPanelProps {
  api: EditorApi;
}

export interface ToolDefinition {
  id: string;
  label: string;
  glyph: GlyphName;
  Component: ComponentType<ToolPanelProps>;
}

/**
 * The left tool strip, in display order. A stream replaces its tool's component in
 * client/tools/<id>.tsx; adding a brand-new tool is one append-only entry here.
 */
export const TOOLS: readonly ToolDefinition[] = [
  { id: "media", label: "Media", glyph: "media", Component: MediaTool },
  { id: "text", label: "Text", glyph: "text", Component: TextTool },
  { id: "graphics", label: "Graphics", glyph: "graphics", Component: GraphicsTool },
  { id: "effects", label: "Effects", glyph: "effects", Component: EffectsTool },
  { id: "transitions", label: "Transitions", glyph: "transitions", Component: TransitionsTool },
  // Stream E: captions (appended).
  { id: "captions", label: "Captions", glyph: "captions", Component: CaptionsTool },
];

export function toolById(id: string): ToolDefinition {
  return TOOLS.find((tool) => tool.id === id) ?? TOOLS[0]!;
}
