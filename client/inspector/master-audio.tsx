import { useCallback, useMemo } from "react";
import { Text, View } from "react-native";
import {
  LOUDNESS_TARGETS,
  MASTER_DEFAULTS,
  MASTER_RANGES,
  resolveMasterAudio,
} from "../../shared/features/master-audio";
import { SectionHeader, Slider, Toggle } from "../audio/controls";
import { useEditorTheme, useStyles } from "../theme";
import type { EditorApi } from "../state";
import { Chip, ChipRow } from "./visual-controls";

const TARGET_LABELS = [
  ["broadcast", "Broadcast"],
  ["podcast", "Podcast"],
  ["streaming", "Streaming"],
] as const;

/**
 * Project-wide loudness normalisation and master limiter. Each control is one
 * `set_master_audio` operation (one undo step), the same one agents use.
 */
export function MasterAudioSection({ api, busy }: { api: EditorApi; busy: boolean }) {
  const styles = useStyles(useEditorTheme());
  const master = resolveMasterAudio(api.document);
  const target = master.normalize?.targetLufs ?? null;
  const ceiling = master.limiter?.ceilingDb ?? null;
  const settle = busy;
  const set = useCallback(
    (patch: {
      normalize?: { targetLufs?: number } | null;
      limiter?: { ceilingDb?: number } | null;
    }) => api.apply({ type: "set_master_audio", ...patch }),
    [api],
  );
  const normalizeToggle = useMemo(
    () => (
      <Toggle
        label="Normalize loudness"
        on={target !== null}
        disabled={busy}
        onChange={(on) => set({ normalize: on ? {} : null })}
      />
    ),
    [target, busy, set],
  );
  const limiterToggle = useMemo(
    () => (
      <Toggle
        label="Master limiter"
        on={ceiling !== null}
        disabled={busy}
        onChange={(on) => set({ limiter: on ? {} : null })}
      />
    ),
    [ceiling, busy, set],
  );
  return (
    <View style={[styles.section, { gap: 8 }]}>
      <SectionHeader
        title="Master audio"
        onReset={
          target !== null || ceiling !== null
            ? () => set({ normalize: null, limiter: null })
            : undefined
        }
        resetLabel="Turn off master audio"
      />
      <SectionHeader title="Normalize loudness" right={normalizeToggle} />
      {target !== null ? (
        <>
          <ChipRow>
            {TARGET_LABELS.map(([id, label]) => (
              <Chip
                key={id}
                label={`${label} ${LOUDNESS_TARGETS[id]}`}
                selected={target === LOUDNESS_TARGETS[id]}
                disabled={busy}
                onPress={() => set({ normalize: { targetLufs: LOUDNESS_TARGETS[id] } })}
              />
            ))}
          </ChipRow>
          <Slider
            label="Target loudness"
            value={target}
            min={MASTER_RANGES.targetLufs[0]}
            max={MASTER_RANGES.targetLufs[1]}
            step={1}
            unit=" LUFS"
            digits={0}
            settle={settle}
            onCommit={(value) => set({ normalize: { targetLufs: value } })}
          />
        </>
      ) : null}
      <SectionHeader title="Limiter" right={limiterToggle} />
      {ceiling !== null ? (
        <Slider
          label="Ceiling"
          value={ceiling}
          min={MASTER_RANGES.ceilingDb[0]}
          max={MASTER_RANGES.ceilingDb[1]}
          step={0.5}
          unit=" dB"
          digits={1}
          settle={settle}
          onCommit={(value) => set({ limiter: { ceilingDb: value } })}
        />
      ) : null}
      <Text style={styles.muted}>
        {target === null && ceiling === null
          ? `Off. Normalizing sets the exported mix to one loudness (default ${MASTER_DEFAULTS.targetLufs} LUFS); the limiter keeps peaks under the ceiling (default ${MASTER_DEFAULTS.ceilingDb} dB).`
          : "Applied to the exported audio, which reports the measured loudness. The preview limits peaks but does not normalize."}
      </Text>
    </View>
  );
}
