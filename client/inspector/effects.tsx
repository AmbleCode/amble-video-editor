import { useState } from "react";
import { Text, TextInput, View } from "react-native";
import {
  BLEND_MODES,
  COMPOSITE_RANGES,
  MASK_SHAPES,
  STARTER_MASK,
  resolveBlendMode,
  resolveChromaKey,
  resolveMask,
  type ClipChromaKey,
} from "../../shared/features/composite";
import { FILTER_RANGES, LOOK_INTENSITY_RANGE, resolveFilters } from "../../shared/features/filters";
import { findLook } from "../../shared/looks";
import { COLOR } from "../format";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import type { InspectorTabProps } from "./types";
import { Chip, ChipRow, Group, Note, SliderRow, Toggle, useCommit } from "./visual-controls";

const FILTER_FIELDS = [
  { key: "brightness", label: "Brightness", neutral: 0 },
  { key: "contrast", label: "Contrast", neutral: 0 },
  { key: "saturation", label: "Saturation", neutral: 0 },
  { key: "hue", label: "Hue", neutral: 0, unit: "deg" },
  { key: "blur", label: "Blur", neutral: 0, unit: "px" },
  { key: "grayscale", label: "Grayscale", neutral: 0 },
  { key: "sepia", label: "Sepia", neutral: 0 },
  { key: "invert", label: "Invert", neutral: 0 },
  { key: "vignette", label: "Vignette", neutral: 0 },
  { key: "grain", label: "Grain", neutral: 0 },
  { key: "sharpen", label: "Sharpen", neutral: 0 },
] as const;

const KEY_SWATCHES = [
  { label: "Green", value: "#00ff00" },
  { label: "Blue", value: "#0000ff" },
  { label: "Magenta", value: "#ff00ff" },
  { label: "White", value: "#ffffff" },
  { label: "Black", value: "#000000" },
] as const;

const MASK_FIELDS = [
  { key: "x", label: "Mask X", range: COMPOSITE_RANGES.maskPosition },
  { key: "y", label: "Mask Y", range: COMPOSITE_RANGES.maskPosition },
  { key: "width", label: "Mask width", range: COMPOSITE_RANGES.maskSize },
  { key: "height", label: "Mask height", range: COMPOSITE_RANGES.maskSize },
  { key: "feather", label: "Mask feather", range: COMPOSITE_RANGES.maskFeather },
  { key: "cornerRadius", label: "Mask corner radius", range: COMPOSITE_RANGES.maskRadius },
] as const;

/** Filters and the current look, blend mode, mask and chroma key. */
export function EffectsTab({ api, clip }: InspectorTabProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const commit = useCommit(api);
  const [keyText, setKeyText] = useState<string | null>(null);
  const [lookAmount, setLookAmount] = useState(1);
  if (!clip) return <Text style={styles.muted}>Select a clip on the timeline.</Text>;
  const id = clip.id;
  const filters = resolveFilters(clip);
  const blend = resolveBlendMode(clip);
  const mask = resolveMask(clip);
  const chroma = resolveChromaKey(clip as { chromaKey?: ClipChromaKey });
  const look = filters.preset ? findLook(filters.preset) : undefined;
  const setFilter = (patch: Record<string, number>) =>
    commit({ type: "set_clip_filters", clipId: id, filters: patch });
  const setMask = (patch: Record<string, unknown> | null) =>
    commit({ type: "set_clip_mask", clipId: id, mask: patch as never });
  const setKey = (patch: Record<string, unknown> | null) =>
    commit({ type: "set_clip_chroma_key", clipId: id, chromaKey: patch as never });
  const isMedia = clip.kind === "media";

  return (
    <View style={{ gap: 10 }}>
      {clip.kind === "adjustment" ? (
        <Note>
          This adjustment layer applies its filters, colour, mask, opacity and blend mode to
          everything on lower tracks while it plays.
        </Note>
      ) : null}
      {look ? (
        <Group
          title={`Look: ${look.name}`}
          onReset={() => commit({ type: "reset_clip_filters", clipId: id })}
          resetLabel="Remove look filters"
        >
          <SliderRow
            label="Look intensity"
            value={lookAmount}
            range={LOOK_INTENSITY_RANGE}
            scale={100}
            decimals={0}
            unit="%"
            onCommit={(intensity) => {
              setLookAmount(intensity);
              commit({ type: "apply_clip_look", clipId: id, look: look.id, intensity });
            }}
          />
          <Note>
            Sets the filters below and the Color tab. Change them by hand to leave the look.
          </Note>
        </Group>
      ) : null}

      <Group
        title="Filters"
        onReset={() => commit({ type: "reset_clip_filters", clipId: id })}
        resetLabel="Reset filters"
      >
        {FILTER_FIELDS.map((field) => (
          <SliderRow
            key={field.key}
            label={field.label}
            value={filters[field.key]}
            range={FILTER_RANGES[field.key]}
            sliderRange={field.key === "blur" ? [0, 60] : undefined}
            neutral={field.neutral}
            unit={"unit" in field ? field.unit : undefined}
            onCommit={(value) => setFilter({ [field.key]: value })}
          />
        ))}
        <Note>
          Vignette, grain and sharpen are drawn per pixel and cost more on large projects.
        </Note>
      </Group>

      <Group
        title="Blend mode"
        onReset={() => commit({ type: "set_clip_blend", clipId: id, blendMode: "normal" })}
        resetLabel="Reset blend mode"
      >
        <ChipRow>
          {BLEND_MODES.map((mode) => (
            <Chip
              key={mode}
              label={mode}
              accessibilityLabel={`Blend ${mode}`}
              selected={blend === mode}
              onPress={() => commit({ type: "set_clip_blend", clipId: id, blendMode: mode })}
            />
          ))}
        </ChipRow>
      </Group>

      <Group title="Mask" onReset={mask ? () => setMask(null) : undefined} resetLabel="Remove mask">
        {mask ? (
          <>
            <ChipRow>
              {MASK_SHAPES.map((shape) => (
                <Chip
                  key={shape}
                  label={shape[0]!.toUpperCase() + shape.slice(1)}
                  accessibilityLabel={`Mask shape ${shape}`}
                  selected={mask.shape === shape}
                  onPress={() => setMask({ shape })}
                />
              ))}
            </ChipRow>
            {MASK_FIELDS.map((field) => (
              <SliderRow
                key={field.key}
                label={field.label}
                value={mask[field.key]}
                range={field.range}
                sliderRange={
                  field.key === "width" || field.key === "height" ? [0.01, 1.5] : undefined
                }
                scale={100}
                decimals={1}
                unit="%"
                onCommit={(value) => setMask({ [field.key]: value })}
              />
            ))}
            <SliderRow
              label="Mask rotation"
              value={mask.rotation}
              range={COMPOSITE_RANGES.maskRotation}
              sliderRange={[-180, 180]}
              neutral={0}
              decimals={1}
              unit="deg"
              onCommit={(rotation) => setMask({ rotation })}
            />
            <Toggle
              label="Invert mask"
              value={mask.invert}
              onChange={(invert) => setMask({ invert })}
            />
          </>
        ) : (
          <>
            <Note>
              Show only part of the clip through a rectangle, rounded rectangle or ellipse.
            </Note>
            <Action label="Add mask" onPress={() => setMask({ ...STARTER_MASK })} />
          </>
        )}
      </Group>

      {isMedia ? (
        <Group
          title="Chroma key"
          onReset={chroma ? () => setKey(null) : undefined}
          resetLabel="Remove chroma key"
        >
          {chroma ? (
            <>
              <Toggle
                label="Key enabled"
                value={chroma.enabled}
                onChange={(enabled) => setKey({ enabled })}
              />
              <ChipRow>
                {KEY_SWATCHES.map((swatch) => (
                  <Chip
                    key={swatch.value}
                    label={swatch.label}
                    accessibilityLabel={`Key colour ${swatch.label}`}
                    selected={chroma.color.toLowerCase() === swatch.value}
                    onPress={() => setKey({ color: swatch.value })}
                  />
                ))}
              </ChipRow>
              <TextInput
                accessibilityLabel="Key colour hex"
                value={keyText ?? chroma.color}
                onChangeText={setKeyText}
                onBlur={() => {
                  if (keyText !== null && COLOR.test(keyText) && keyText !== chroma.color)
                    setKey({ color: keyText.toLowerCase() });
                  setKeyText(null);
                }}
                autoCapitalize="none"
                maxLength={7}
                style={styles.input}
              />
              <SliderRow
                label="Key similarity"
                value={chroma.similarity}
                range={COMPOSITE_RANGES.chromaSimilarity}
                scale={100}
                decimals={0}
                unit="%"
                onCommit={(similarity) => setKey({ similarity })}
              />
              <SliderRow
                label="Key smoothness"
                value={chroma.smoothness}
                range={COMPOSITE_RANGES.chromaSmoothness}
                scale={100}
                decimals={0}
                unit="%"
                onCommit={(smoothness) => setKey({ smoothness })}
              />
              <SliderRow
                label="Spill suppression"
                value={chroma.spill}
                range={COMPOSITE_RANGES.chromaSpill}
                scale={100}
                decimals={0}
                unit="%"
                onCommit={(spill) => setKey({ spill })}
              />
            </>
          ) : (
            <>
              <Note>Make a colour (usually a green or blue screen) transparent.</Note>
              <Action label="Add chroma key" onPress={() => setKey({})} />
            </>
          )}
        </Group>
      ) : null}
    </View>
  );
}
