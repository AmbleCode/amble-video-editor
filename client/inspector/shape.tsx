import { Text, View } from "react-native";
import type { ShapeClip } from "../../shared/editor";
import { SHAPE_RANGES, STICKERS, type ShapePatch } from "../../shared/features/shapes";
import { useEditorTheme, useStyles } from "../theme";
import type { EditorApi } from "../state";
import { ColorControl, Chips, NumberControl, SectionTitle, ToggleControl } from "./style-controls";
import type { InspectorTabProps } from "./types";

const SHADOW_DEFAULT = { color: "#000000", blur: 8, x: 0, y: 3, opacity: 0.5 };
const GEOMETRY_TYPES = [
  { id: "rectangle", label: "Rectangle" },
  { id: "ellipse", label: "Ellipse" },
  { id: "triangle", label: "Triangle" },
  { id: "line", label: "Line" },
  { id: "arrow", label: "Arrow" },
  { id: "star", label: "Star" },
  { id: "polygon", label: "Polygon" },
  { id: "speech-bubble", label: "Bubble" },
] as const;

function ShapeControls({ api, clip }: { api: EditorApi; clip: ShapeClip }) {
  const theme = useEditorTheme();
  const { shape } = clip;
  const patch = (next: ShapePatch) =>
    api.apply({ type: "update_shape", clipId: clip.id, shape: next });
  const isLine = shape.type === "line" || shape.type === "arrow";
  const hasRadius = shape.type === "rectangle" || shape.type === "speech-bubble";
  const hasSides = shape.type === "star" || shape.type === "polygon";
  const shadow = shape.shadow ?? SHADOW_DEFAULT;
  const geometry = (GEOMETRY_TYPES as ReadonlyArray<{ id: string }>).some(
    (option) => option.id === shape.type,
  );
  return (
    <View style={{ gap: 8 }}>
      {geometry ? (
        <Chips
          label="Shape"
          options={GEOMETRY_TYPES}
          value={shape.type}
          onSelect={(type) => patch({ type })}
        />
      ) : null}
      {shape.type === "sticker" ? (
        <Chips
          label="Sticker"
          options={STICKERS.map((sticker) => ({ id: sticker.emoji, label: sticker.emoji }))}
          value={shape.emoji ?? null}
          onSelect={(emoji) => patch({ emoji, stickerId: null })}
        />
      ) : null}
      {shape.type === "svg" ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
          SVG artwork (sanitised on import). Resize and move it below or with the Transform tab.
        </Text>
      ) : null}

      {shape.type !== "sticker" && shape.type !== "svg" ? (
        <>
          <SectionTitle>Color</SectionTitle>
          <ColorControl
            label={isLine ? "Line color (when width is 0)" : "Fill"}
            value={shape.fill}
            onCommit={(fill) => patch({ fill })}
          />
          {!isLine ? (
            <NumberControl
              label="Fill opacity"
              value={shape.fillOpacity ?? 1}
              min={0}
              max={1}
              step={0.1}
              displayScale={100}
              suffix="%"
              onCommit={(fillOpacity) => patch({ fillOpacity })}
            />
          ) : null}
          <ColorControl
            label="Stroke"
            value={shape.stroke}
            onCommit={(stroke) => patch({ stroke })}
          />
          <NumberControl
            label="Stroke width"
            value={shape.strokeWidth}
            min={SHAPE_RANGES.strokeWidth[0]}
            max={SHAPE_RANGES.strokeWidth[1]}
            step={1}
            onCommit={(strokeWidth) => patch({ strokeWidth })}
          />
          {hasRadius ? (
            <NumberControl
              label="Corner radius"
              value={shape.cornerRadius}
              min={0}
              max={1}
              step={0.05}
              displayScale={100}
              suffix="%"
              onCommit={(cornerRadius) => patch({ cornerRadius })}
            />
          ) : null}
          {hasSides ? (
            <NumberControl
              label={shape.type === "star" ? "Points" : "Sides"}
              value={shape.sides ?? (shape.type === "star" ? 5 : 6)}
              min={SHAPE_RANGES.sides[0]}
              max={SHAPE_RANGES.sides[1]}
              step={1}
              onCommit={(sides) => patch({ sides })}
            />
          ) : null}
          {shape.type === "star" ? (
            <NumberControl
              label="Inner radius"
              value={shape.innerRadius ?? 0.45}
              min={SHAPE_RANGES.innerRadius[0]}
              max={SHAPE_RANGES.innerRadius[1]}
              step={0.05}
              displayScale={100}
              suffix="%"
              onCommit={(innerRadius) => patch({ innerRadius })}
            />
          ) : null}
        </>
      ) : null}

      <SectionTitle>Box (percent of the canvas)</SectionTitle>
      <NumberControl
        label="Left"
        value={shape.x}
        min={SHAPE_RANGES.position[0]}
        max={SHAPE_RANGES.position[1]}
        step={0.01}
        displayScale={100}
        suffix="%"
        onCommit={(x) => patch({ x })}
      />
      <NumberControl
        label="Top"
        value={shape.y}
        min={SHAPE_RANGES.position[0]}
        max={SHAPE_RANGES.position[1]}
        step={0.01}
        displayScale={100}
        suffix="%"
        onCommit={(y) => patch({ y })}
      />
      <NumberControl
        label="Width"
        value={shape.width}
        min={SHAPE_RANGES.size[0]}
        max={SHAPE_RANGES.size[1]}
        step={0.01}
        displayScale={100}
        suffix="%"
        onCommit={(width) => patch({ width })}
      />
      <NumberControl
        label="Height"
        value={shape.height}
        min={SHAPE_RANGES.size[0]}
        max={SHAPE_RANGES.size[1]}
        step={0.01}
        displayScale={100}
        suffix="%"
        onCommit={(height) => patch({ height })}
      />
      <View style={{ flexDirection: "row", gap: 16 }}>
        <ToggleControl
          label="Flip horizontal"
          value={shape.flipX ?? false}
          onToggle={(flipX) => patch({ flipX })}
        />
        <ToggleControl
          label="Flip vertical"
          value={shape.flipY ?? false}
          onToggle={(flipY) => patch({ flipY })}
        />
      </View>

      <SectionTitle>Shadow</SectionTitle>
      <ToggleControl
        label="Shadow"
        value={!!shape.shadow}
        onToggle={(on) => patch({ shadow: on ? SHADOW_DEFAULT : null })}
      />
      {shape.shadow ? (
        <View style={{ gap: 6 }}>
          <NumberControl
            label="Shadow blur"
            value={shadow.blur}
            min={0}
            max={50}
            step={1}
            onCommit={(blur) => patch({ shadow: { ...shadow, blur } })}
          />
          <NumberControl
            label="Shadow x"
            value={shadow.x}
            min={-50}
            max={50}
            step={1}
            onCommit={(x) => patch({ shadow: { ...shadow, x } })}
          />
          <NumberControl
            label="Shadow y"
            value={shadow.y}
            min={-50}
            max={50}
            step={1}
            onCommit={(y) => patch({ shadow: { ...shadow, y } })}
          />
          <NumberControl
            label="Shadow opacity"
            value={shadow.opacity}
            min={0.05}
            max={1}
            step={0.1}
            displayScale={100}
            suffix="%"
            onCommit={(opacity) => patch({ shadow: { ...shadow, opacity } })}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Inspector tab for a selected shape clip: shape type, colours, stroke, geometry and shadow. */
export function ShapeTab({ api, clip }: InspectorTabProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  if (clip?.kind !== "shape") return null;
  return (
    <View style={styles.section}>
      <ShapeControls api={api} clip={clip} />
    </View>
  );
}
