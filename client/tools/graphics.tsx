import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { STICKERS, type ShapeInput } from "../../shared/features/shapes";
import { ColorControl, NumberControl, SectionTitle } from "../inspector/style-controls";
import type { ToolPanelProps } from "../layout/tools";
import { useEditorState } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import { canUseFiles, pickTextFile } from "./text-file";

interface ShapeTileDefinition {
  id: string;
  label: string;
  glyph: string;
  shape: ShapeInput;
}

const SHAPE_TILES: readonly ShapeTileDefinition[] = [
  { id: "rectangle", label: "Rectangle", glyph: "▭", shape: { type: "rectangle" } },
  {
    id: "rounded",
    label: "Rounded rectangle",
    glyph: "▢",
    shape: { type: "rectangle", cornerRadius: 0.3 },
  },
  {
    id: "ellipse",
    label: "Ellipse",
    glyph: "⬭",
    shape: { type: "ellipse", width: 0.35, height: 0.3 },
  },
  { id: "circle", label: "Circle", glyph: "●", shape: { type: "ellipse" } },
  { id: "triangle", label: "Triangle", glyph: "▲", shape: { type: "triangle" } },
  { id: "line", label: "Line", glyph: "╱", shape: { type: "line" } },
  { id: "arrow", label: "Arrow", glyph: "➜", shape: { type: "arrow" } },
  { id: "star", label: "Star", glyph: "★", shape: { type: "star" } },
  { id: "polygon", label: "Polygon", glyph: "⬢", shape: { type: "polygon", sides: 6 } },
  { id: "speech-bubble", label: "Speech bubble", glyph: "◖", shape: { type: "speech-bubble" } },
];

/** Shapes, emoji stickers and SVG import. Everything lands at the playhead for 3 seconds. */
export function GraphicsTool({ api }: ToolPanelProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const busy = !!useEditorState(api.store, (state) => state.busy);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  const [fill, setFill] = useState("#3b82f6");
  const [stroke, setStroke] = useState("#ffffff");
  const [strokeWidth, setStrokeWidth] = useState(0);
  const [svg, setSvg] = useState("");
  const [svgNote, setSvgNote] = useState<string | null>(null);

  const addShape = (shape: ShapeInput) => {
    const isLine = shape.type === "line" || shape.type === "arrow";
    api.apply({
      type: "add_shape",
      start: playhead,
      duration: 3,
      shape: {
        ...shape,
        fill,
        stroke,
        ...(isLine ? { strokeWidth: Math.max(strokeWidth, 6) } : { strokeWidth }),
      },
    });
    api.store.set({ inspectorTab: "shape" });
  };
  const addSvg = (markup: string) => {
    if (!markup.trim()) return;
    api.apply({ type: "add_svg", svg: markup, start: playhead, duration: 3 });
    api.store.set({ inspectorTab: "shape" });
  };

  return (
    <ScrollView contentContainerStyle={{ padding: 12, gap: 8 }}>
      <SectionTitle>Shapes</SectionTitle>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {SHAPE_TILES.map((tile) => (
          <Pressable
            key={tile.id}
            accessibilityRole="button"
            accessibilityLabel={`Add ${tile.label}`}
            disabled={busy}
            onPress={() => addShape(tile.shape)}
            style={{
              width: 44,
              height: 44,
              borderRadius: 9,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface2,
              alignItems: "center",
              justifyContent: "center",
              opacity: busy ? 0.5 : 1,
            }}
          >
            <Text style={{ color: fill, fontSize: 22, lineHeight: 26 }}>{tile.glyph}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.section}>
        <ColorControl label="New shape fill" value={fill} onCommit={setFill} />
        <ColorControl label="New shape stroke" value={stroke} onCommit={setStroke} />
        <NumberControl
          label="Stroke width"
          value={strokeWidth}
          min={0}
          max={100}
          step={1}
          onCommit={setStrokeWidth}
        />
      </View>

      <SectionTitle>Stickers</SectionTitle>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        {STICKERS.map((sticker) => (
          <Pressable
            key={sticker.id}
            accessibilityRole="button"
            accessibilityLabel={`Add sticker ${sticker.label}`}
            disabled={busy}
            onPress={() => {
              api.apply({
                type: "add_shape",
                start: playhead,
                duration: 3,
                shape: { type: "sticker", stickerId: sticker.id },
              });
              api.store.set({ inspectorTab: "shape" });
            }}
            style={{
              width: 34,
              height: 34,
              borderRadius: 8,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: theme.colors.surface2,
              opacity: busy ? 0.5 : 1,
            }}
          >
            <Text style={{ fontSize: 19 }}>{sticker.emoji}</Text>
          </Pressable>
        ))}
      </View>

      <SectionTitle>SVG graphic</SectionTitle>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
        Paste SVG markup or pick a file. Only plain shapes, paths and gradients are kept; scripts,
        images, text and external links are refused.
      </Text>
      <TextInput
        accessibilityLabel="SVG markup"
        value={svg}
        onChangeText={(value) => {
          setSvg(value);
          setSvgNote(null);
        }}
        multiline
        numberOfLines={4}
        autoCapitalize="none"
        placeholder={'<svg viewBox="0 0 24 24">…</svg>'}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={[styles.input, { minHeight: 70, textAlignVertical: "top", fontSize: 11 }]}
      />
      <View style={styles.row}>
        <Action
          label="Add SVG"
          primary
          disabled={busy || !svg.trim()}
          onPress={() => addSvg(svg)}
        />
        {canUseFiles() ? (
          <Action
            label="Choose SVG file"
            disabled={busy}
            onPress={() => {
              void pickTextFile(".svg,image/svg+xml").then((file) => {
                if (!file) {
                  setSvgNote("No SVG file was read (cancelled or over 1 MB).");
                  return undefined;
                }
                setSvgNote(`Importing ${file.name}`);
                addSvg(file.text);
                return undefined;
              });
            }}
          />
        ) : null}
      </View>
      {svgNote ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{svgNote}</Text>
      ) : null}
    </ScrollView>
  );
}
