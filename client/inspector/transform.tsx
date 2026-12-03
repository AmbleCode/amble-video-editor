import { useState } from "react";
import { Text, View } from "react-native";
import type { VideoClip } from "../../shared/editor";
import {
  CROP_RANGE,
  FIT_MODES,
  PIP_DEFAULT_SCALE,
  PIP_POSITIONS,
  PIP_RANGES,
  TRANSFORM_RANGES,
  resolveCrop,
  resolveFit,
  resolveTransform,
  type PipPosition,
} from "../../shared/features/transform";
import { useEditorTheme, useStyles } from "../theme";
import { Field } from "../ui";
import type { InspectorTabProps } from "./types";
import { Chip, ChipRow, Group, Note, SliderRow, useCommit } from "./visual-controls";

const PIP_LABELS: Record<PipPosition, string> = {
  "top-left": "Top left",
  "top-center": "Top",
  "top-right": "Top right",
  "center-left": "Left",
  center: "Centre",
  "center-right": "Right",
  "bottom-left": "Bottom left",
  "bottom-center": "Bottom",
  "bottom-right": "Bottom right",
};
const PIP_SIZES = [0.2, 0.3, 0.4, 0.5] as const;

/**
 * Timing and opacity (the shared clip draft), then position, scale, rotation, anchor,
 * flips, fit, crop and picture-in-picture presets. Every control applies its own
 * operation when released, so one drag is one undo step.
 */
export function TransformTab({ api, clip, draft }: InspectorTabProps) {
  const styles = useStyles(useEditorTheme());
  const commit = useCommit(api);
  const [pipScale, setPipScale] = useState<number>(PIP_DEFAULT_SCALE);
  if (!clip) return <Text style={styles.muted}>Select a clip on the timeline.</Text>;
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.section}>
        <Text style={styles.text}>
          {clip.kind === "title"
            ? "Title"
            : clip.kind === "shape"
              ? "Shape"
              : clip.kind === "adjustment"
                ? "Adjustment layer"
                : "Media clip"}
        </Text>
        <Field
          label="Start (seconds)"
          value={draft.start}
          setValue={(start) => draft.set({ start })}
        />
        <Field
          label="Duration (seconds)"
          value={draft.length}
          setValue={(length) => draft.set({ length })}
        />
        {clip.kind === "media" ? (
          <Field
            label="Source in-point"
            value={draft.inPoint}
            setValue={(inPoint) => draft.set({ inPoint })}
          />
        ) : null}
        <Field
          label="Opacity (0–1)"
          value={draft.opacity}
          setValue={(opacity) => draft.set({ opacity })}
        />
      </View>
      {clip.kind === "adjustment" ? (
        <Group title="Position">
          <Note>
            An adjustment layer has no position of its own. It applies the Color and Effects tabs to
            everything beneath it.
          </Note>
        </Group>
      ) : (
        <GeometryControls
          clip={clip}
          commit={commit}
          pipScale={pipScale}
          setPipScale={setPipScale}
        />
      )}
    </View>
  );
}

function GeometryControls({
  clip,
  commit,
  pipScale,
  setPipScale,
}: {
  clip: VideoClip;
  commit: ReturnType<typeof useCommit>;
  pipScale: number;
  setPipScale(value: number): void;
}) {
  const transform = resolveTransform(clip);
  const isMedia = clip.kind === "media";
  const crop = resolveCrop(clip as { crop?: undefined });
  const fit = resolveFit(clip as { fit?: undefined });
  const id = clip.id;
  const setTransform = (patch: Record<string, number | boolean>) =>
    commit({ type: "set_clip_transform", clipId: id, transform: patch });
  const setCrop = (patch: Record<string, number>) =>
    commit({ type: "set_clip_crop", clipId: id, crop: patch });
  return (
    <>
      <Group
        title="Position and size"
        onReset={() => commit({ type: "reset_clip_transform", clipId: id })}
        resetLabel="Reset transform"
      >
        <SliderRow
          label="Position X"
          value={transform.x}
          range={TRANSFORM_RANGES.x}
          sliderRange={[-1, 1]}
          neutral={0}
          scale={100}
          decimals={1}
          unit="%"
          onCommit={(x) => setTransform({ x })}
        />
        <SliderRow
          label="Position Y"
          value={transform.y}
          range={TRANSFORM_RANGES.y}
          sliderRange={[-1, 1]}
          neutral={0}
          scale={100}
          decimals={1}
          unit="%"
          onCommit={(y) => setTransform({ y })}
        />
        <SliderRow
          label="Scale"
          value={transform.scale}
          range={TRANSFORM_RANGES.scale}
          sliderRange={[0.05, 3]}
          neutral={1}
          scale={100}
          decimals={1}
          unit="%"
          onCommit={(scale) => setTransform({ scale })}
        />
        <SliderRow
          label="Rotation"
          value={transform.rotation}
          range={TRANSFORM_RANGES.rotation}
          sliderRange={[-180, 180]}
          neutral={0}
          decimals={1}
          unit="deg"
          onCommit={(rotation) => setTransform({ rotation })}
        />
        <ChipRow>
          <Chip
            label="Flip horizontal"
            selected={transform.flipH}
            onPress={() => commit({ type: "flip_clip", clipId: id, axis: "horizontal" })}
          />
          <Chip
            label="Flip vertical"
            selected={transform.flipV}
            onPress={() => commit({ type: "flip_clip", clipId: id, axis: "vertical" })}
          />
        </ChipRow>
      </Group>
      <Group title="Anchor">
        <Note>
          {isMedia
            ? "The point the clip scales and rotates around, as a share of the picture."
            : "The point the layer scales and rotates around, as a share of the canvas."}
        </Note>
        <SliderRow
          label="Anchor X"
          value={transform.anchorX}
          range={TRANSFORM_RANGES.anchorX}
          neutral={0.5}
          scale={100}
          decimals={1}
          unit="%"
          onCommit={(anchorX) => setTransform({ anchorX })}
        />
        <SliderRow
          label="Anchor Y"
          value={transform.anchorY}
          range={TRANSFORM_RANGES.anchorY}
          neutral={0.5}
          scale={100}
          decimals={1}
          unit="%"
          onCommit={(anchorY) => setTransform({ anchorY })}
        />
      </Group>
      {isMedia ? (
        <>
          <Group title="Fit">
            <ChipRow>
              {FIT_MODES.map((mode) => (
                <Chip
                  key={mode}
                  label={mode[0]!.toUpperCase() + mode.slice(1)}
                  accessibilityLabel={`Fit ${mode}`}
                  selected={fit === mode}
                  onPress={() => commit({ type: "set_clip_fit", clipId: id, fit: mode })}
                />
              ))}
            </ChipRow>
            <Note>
              Contain shows the whole picture, cover fills the canvas, stretch ignores the aspect
              ratio.
            </Note>
          </Group>
          <Group
            title="Crop"
            onReset={() =>
              commit({ type: "set_clip_crop", clipId: id, crop: { l: 0, t: 0, r: 0, b: 0 } })
            }
            resetLabel="Reset crop"
          >
            {(["l", "t", "r", "b"] as const).map((edge) => (
              <SliderRow
                key={edge}
                label={{ l: "Crop left", t: "Crop top", r: "Crop right", b: "Crop bottom" }[edge]}
                value={crop[edge]}
                range={CROP_RANGE}
                scale={100}
                decimals={1}
                unit="%"
                onCommit={(value) => setCrop({ [edge]: value })}
              />
            ))}
          </Group>
        </>
      ) : null}
      <Group title="Picture in picture">
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {PIP_POSITIONS.map((position) => (
            <View key={position} style={{ width: "31%" }}>
              <Chip
                label={PIP_LABELS[position]}
                accessibilityLabel={`Picture in picture ${PIP_LABELS[position].toLowerCase()}`}
                onPress={() =>
                  commit({ type: "apply_pip_preset", clipId: id, position, scale: pipScale })
                }
              />
            </View>
          ))}
        </View>
        <ChipRow>
          {PIP_SIZES.map((size) => (
            <Chip
              key={size}
              label={`${Math.round(size * 100)}%`}
              accessibilityLabel={`Picture in picture size ${Math.round(size * 100)}%`}
              selected={Math.abs(pipScale - size) < 1e-6}
              onPress={() => setPipScale(Math.min(PIP_RANGES.scale[1], size))}
            />
          ))}
        </ChipRow>
      </Group>
    </>
  );
}
