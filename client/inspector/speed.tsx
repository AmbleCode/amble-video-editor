import { useState } from "react";
import { Text, View } from "react-native";
import {
  SPEED_AUDIO_BAND,
  SPEED_PRESETS,
  SPEED_RANGE,
  clipPlaybackRate,
  sourceSpan,
} from "../../shared/features/speed";
import { Chip, NumberInput } from "./anim-ui";
import { useEditorTheme, useStyles } from "../theme";
import type { InspectorTabProps } from "./types";

type Keep = "source" | "duration";

/** Speed presets, a free speed field, reverse, and what each choice does to the clip length. */
export function SpeedTab({ api, clip, busy }: InspectorTabProps) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const [keep, setKeep] = useState<Keep>("source");
  if (!clip) return <Text style={styles.muted}>Select a clip on the timeline.</Text>;
  if (clip.kind !== "media")
    return <Text style={styles.muted}>Speed applies to video and audio clips.</Text>;
  const asset = api.document.assets.find((candidate) => candidate.id === clip.assetId);
  const isImage = asset?.kind === "image";
  const isAudio = asset?.kind === "audio";
  if (isImage)
    return <Text style={styles.muted}>Images have no speed. Change the clip length instead.</Text>;
  const speed = clipPlaybackRate(clip);
  const outsideAudioBand = speed < SPEED_AUDIO_BAND[0] || speed > SPEED_AUDIO_BAND[1];
  const setSpeed = (next: number) =>
    api.apply({ type: "set_clip_speed", clipId: clip.id, speed: next, keep });
  return (
    <View style={{ gap: 12 }}>
      <View style={styles.section}>
        <Text style={styles.text}>Speed</Text>
        <View style={styles.row}>
          <NumberInput
            inline
            label="Multiplier"
            accessibilityLabel="Speed multiplier"
            value={speed}
            min={SPEED_RANGE[0]}
            max={SPEED_RANGE[1]}
            precision={2}
            width={72}
            disabled={busy}
            onCommit={setSpeed}
          />
          <Text style={styles.subtitle}>
            {SPEED_RANGE[0]}x to {SPEED_RANGE[1]}x
          </Text>
        </View>
        <View style={styles.wrap}>
          {SPEED_PRESETS.map((preset) => (
            <Chip
              key={preset}
              label={`${preset}x`}
              accessibilityLabel={`Speed ${preset}x`}
              active={Math.abs(speed - preset) < 1e-6}
              disabled={busy}
              onPress={() => setSpeed(preset)}
            />
          ))}
          <Chip
            label="Reset"
            disabled={busy || (clip.speed === undefined && !clip.reverse)}
            onPress={() => {
              const operations = [];
              if (clip.speed !== undefined)
                operations.push({
                  type: "set_clip_speed" as const,
                  clipId: clip.id,
                  speed: 1,
                  keep,
                });
              if (clip.reverse)
                operations.push({
                  type: "set_clip_reverse" as const,
                  clipId: clip.id,
                  reverse: false,
                });
              if (operations.length === 1) api.apply(operations[0]!);
              else if (operations.length > 1) api.apply({ type: "batch", operations });
            }}
          />
        </View>
        <Text style={styles.label}>When the speed changes</Text>
        <View style={styles.wrap}>
          <Chip
            label="Keep the footage"
            accessibilityLabel="Keep the source range"
            active={keep === "source"}
            onPress={() => setKeep("source")}
          />
          <Chip
            label="Keep the clip length"
            accessibilityLabel="Keep the clip length"
            active={keep === "duration"}
            onPress={() => setKeep("duration")}
          />
        </View>
        <Text style={styles.subtitle}>
          {keep === "source"
            ? "The clip plays the same footage, so it gets shorter or longer on the timeline (it may not overlap the next clip)."
            : "The clip keeps its length and uses more or less footage (it must fit inside the media)."}
        </Text>
        <Text style={styles.subtitle}>
          {`Clip ${clip.duration.toFixed(2)}s on the timeline, ${sourceSpan(clip).toFixed(2)}s of footage.`}
        </Text>
        {outsideAudioBand ? (
          <Text style={[styles.subtitle, { color: theme.colors.statusWarning }]}>
            Browsers may mute sound outside {SPEED_AUDIO_BAND[0]}x to {SPEED_AUDIO_BAND[1]}x, in the
            preview and in the export.
          </Text>
        ) : null}
      </View>
      <View style={styles.section}>
        <Text style={styles.text}>Reverse</Text>
        <Chip
          label={clip.reverse ? "Playing backwards" : "Play backwards"}
          accessibilityLabel="Reverse clip"
          active={!!clip.reverse}
          disabled={busy || isAudio}
          onPress={() =>
            api.apply({ type: "set_clip_reverse", clipId: clip.id, reverse: !clip.reverse })
          }
        />
        <Text style={styles.subtitle}>
          {isAudio
            ? "Audio clips cannot be reversed in the browser."
            : "A reversed clip is silent. A browser cannot play video backwards, so the editor seeks to every frame: preview and export are slower and may stutter on long or high-resolution clips."}
        </Text>
      </View>
    </View>
  );
}
