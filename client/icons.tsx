import { Text } from "react-native";

// The plugin host exposes no icon component to panel content, and the extension adds no
// runtime dependency, so icons are single typographic glyphs. Streams that need one more
// add a line here (append-only) instead of inlining characters.
export const GLYPHS = {
  play: "▶",
  pause: "❚❚",
  skipStart: "⏮",
  skipEnd: "⏭",
  scissors: "✂",
  trash: "✕",
  undo: "↶",
  redo: "↷",
  refresh: "⟳",
  eye: "◉",
  eyeOff: "◌",
  mute: "M",
  solo: "S",
  lock: "L",
  plus: "+",
  media: "▣",
  text: "T",
  graphics: "◆",
  captions: "CC",
  effects: "✦",
  transitions: "⇄",
  export: "⬆",
  chevronDown: "▾",
  chevronRight: "▸",
  loop: "↻",
  fullscreen: "⛶",
  marker: "◇",
  zoomIn: "+",
  zoomOut: "−",
  snap: "⌗",
  fit: "↔",
  rangeIn: "[",
  rangeOut: "]",
  trimStart: "⇤",
  trimEnd: "⇥",
  keyboard: "⌨",
  clearRange: "⊘",
  more: "⋯",
  projects: "▤",
  history: "◷",
  dock: "◨",
} as const;
export type GlyphName = keyof typeof GLYPHS;

export function Glyph({
  name,
  color,
  size = 14,
}: {
  name: GlyphName;
  color: string;
  size?: number;
}) {
  return (
    <Text
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={{ color, fontSize: size, lineHeight: size + 4, textAlign: "center" }}
    >
      {GLYPHS[name]}
    </Text>
  );
}
