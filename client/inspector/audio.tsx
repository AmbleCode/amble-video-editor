import { useCallback, useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import type { MediaClip, SingleEditorOperation } from "../../shared/editor";
import {
  AUDIO_EQ_BANDS,
  AUDIO_RANGES,
  editableAudio,
  hasAudioProcessing,
} from "../../shared/features/audio";
import { FadeStrip, SectionHeader, Slider, Toggle } from "../audio/controls";
import { BeatsSection } from "../beats/section";
import { SilenceSection } from "../silence/section";
import { useEditorTheme, useStyles } from "../theme";
import type { InspectorTabProps } from "./types";

type AudioPatch = Omit<
  Extract<SingleEditorOperation, { type: "set_clip_audio" }>,
  "type" | "clipId"
>;

/**
 * Audio for a media clip: volume (0 to 200%), fades, pan, five-band EQ, compressor,
 * reverb, delay and ducking. Every control applies its own operation on release, so each
 * edit is one undo step and agents see the same operations (set_clip, set_clip_fade,
 * set_clip_audio).
 */
export function AudioTab({ api, clip, draft, busy }: InspectorTabProps) {
  const styles = useStyles(useEditorTheme());
  if (clip?.kind !== "media")
    return <Text style={styles.muted}>Select a media clip to edit its audio.</Text>;
  const asset = api.document.assets.find((candidate) => candidate.id === clip.assetId);
  if (asset?.kind === "image") {
    return <Text style={styles.muted}>Images have no sound. Select a video or audio clip.</Text>;
  }
  return <AudioControls api={api} clip={clip} draft={draft} busy={busy} />;
}

function AudioControls({
  api,
  clip,
  draft,
  busy,
}: Pick<InspectorTabProps, "api" | "draft" | "busy"> & { clip: MediaClip }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const audio = editableAudio(clip);
  const fadeIn = clip.fadeIn ?? 0;
  const fadeOut = clip.fadeOut ?? 0;
  const setAudio = useCallback(
    (patch: AudioPatch) => api.apply({ type: "set_clip_audio", clipId: clip.id, ...patch }),
    [api, clip.id],
  );
  const setFade = (patch: { fadeIn?: number; fadeOut?: number }) =>
    api.apply({ type: "set_clip_fade", clipId: clip.id, ...patch });
  const setVolume = (volume: number) => {
    draft.set({ volume: String(volume) });
    api.apply({ type: "set_clip", clipId: clip.id, volume });
  };
  const resetAll = () => {
    const operations: SingleEditorOperation[] = [
      { type: "set_clip_audio", clipId: clip.id, reset: true },
    ];
    if (fadeIn > 0 || fadeOut > 0)
      operations.push({ type: "set_clip_fade", clipId: clip.id, fadeIn: 0, fadeOut: 0 });
    if (clip.volume !== 1) {
      draft.set({ volume: "1" });
      operations.push({ type: "set_clip", clipId: clip.id, volume: 1 });
    }
    api.apply(operations.length === 1 ? operations[0]! : { type: "batch", operations });
  };
  const sourceTracks = api.document.tracks.filter(
    (track) => track.kind !== "title" && track.id !== clip.trackId,
  );
  const settle = busy;
  const processed = hasAudioProcessing(clip) || clip.volume !== 1;
  const section = [styles.section, { gap: 6 }];
  const muteToggle = useMemo(
    () => (
      <Toggle
        label={clip.muted ? "Unmute clip" : "Mute clip"}
        text={clip.muted ? "Muted" : "Mute"}
        on={clip.muted}
        onChange={(muted) => api.apply({ type: "set_clip", clipId: clip.id, muted })}
      />
    ),
    [clip.muted, clip.id, api],
  );
  const compressorToggle = useMemo(
    () => (
      <Toggle
        label="Compressor"
        on={audio.compressorOn}
        onChange={(enabled) => setAudio({ compressor: { enabled } })}
      />
    ),
    [audio.compressorOn, setAudio],
  );
  const duckingToggle = useMemo(
    () => (
      <Toggle
        label="Ducking"
        on={audio.duck.enabled}
        onChange={(enabled) => setAudio({ duck: { enabled } })}
      />
    ),
    [audio.duck.enabled, setAudio],
  );
  return (
    <View style={{ gap: 10 }}>
      <View style={section}>
        <SectionHeader
          title="Level"
          onReset={clip.volume !== 1 ? () => setVolume(1) : undefined}
          right={muteToggle}
        />
        <Slider
          label="Volume"
          value={Math.round(clip.volume * 100)}
          min={0}
          max={200}
          step={1}
          unit="%"
          digits={0}
          settle={settle}
          onCommit={(percent) => setVolume(percent / 100)}
        />
        {clip.volume > 1 ? (
          <Text style={styles.muted}>Above 100% boosts the clip; very loud sums can clip.</Text>
        ) : null}
      </View>

      <View style={section}>
        <SectionHeader
          title="Fades"
          onReset={fadeIn > 0 || fadeOut > 0 ? () => setFade({ fadeIn: 0, fadeOut: 0 }) : undefined}
        />
        <FadeStrip duration={clip.duration} fadeIn={fadeIn} fadeOut={fadeOut} />
        <Slider
          label="Fade in"
          value={fadeIn}
          min={0}
          max={Math.max(0.05, Math.min(AUDIO_RANGES.fade[1], clip.duration - fadeOut))}
          step={0.05}
          unit="s"
          digits={2}
          settle={settle}
          onCommit={(value) => setFade({ fadeIn: value })}
        />
        <Slider
          label="Fade out"
          value={fadeOut}
          min={0}
          max={Math.max(0.05, Math.min(AUDIO_RANGES.fade[1], clip.duration - fadeIn))}
          step={0.05}
          unit="s"
          digits={2}
          settle={settle}
          onCommit={(value) => setFade({ fadeOut: value })}
        />
      </View>

      <View style={section}>
        <SectionHeader
          title="Pan"
          onReset={audio.pan !== 0 ? () => setAudio({ pan: 0 }) : undefined}
        />
        <Slider
          label="Left / right"
          value={audio.pan}
          min={AUDIO_RANGES.pan[0]}
          max={AUDIO_RANGES.pan[1]}
          step={0.01}
          digits={2}
          bipolar
          settle={settle}
          onCommit={(pan) => setAudio({ pan })}
        />
      </View>

      <View style={section}>
        <SectionHeader
          title="Equalizer"
          onReset={
            AUDIO_EQ_BANDS.some((band) => audio.eq[band.id] !== 0)
              ? () => setAudio({ eq: null })
              : undefined
          }
        />
        <View style={{ flexDirection: "row", gap: 2 }}>
          {AUDIO_EQ_BANDS.map((band) => (
            <Slider
              key={band.id}
              vertical
              bipolar
              label={band.frequency >= 1000 ? `${band.frequency / 1000}k` : String(band.frequency)}
              value={audio.eq[band.id]}
              min={AUDIO_RANGES.eqGain[0]}
              max={AUDIO_RANGES.eqGain[1]}
              step={0.5}
              unit="dB"
              settle={settle}
              onCommit={(gain) => setAudio({ eq: { [band.id]: gain } })}
            />
          ))}
        </View>
        <Text style={styles.muted}>Gain in dB per band (Hz).</Text>
      </View>

      <View style={section}>
        <SectionHeader
          title="Compressor"
          onReset={
            audio.compressorOn || clip.audio?.compressor
              ? () => setAudio({ compressor: null })
              : undefined
          }
          right={compressorToggle}
        />
        {audio.compressorOn ? (
          <>
            <Slider
              label="Threshold"
              value={audio.compressor.threshold}
              min={AUDIO_RANGES.compressorThreshold[0]}
              max={AUDIO_RANGES.compressorThreshold[1]}
              step={1}
              unit="dB"
              digits={0}
              settle={settle}
              onCommit={(threshold) => setAudio({ compressor: { threshold } })}
            />
            <Slider
              label="Ratio"
              value={audio.compressor.ratio}
              min={AUDIO_RANGES.compressorRatio[0]}
              max={AUDIO_RANGES.compressorRatio[1]}
              step={0.5}
              unit=": 1"
              digits={1}
              settle={settle}
              onCommit={(ratio) => setAudio({ compressor: { ratio } })}
            />
            <Slider
              label="Attack"
              value={audio.compressor.attack}
              min={AUDIO_RANGES.compressorAttack[0]}
              max={AUDIO_RANGES.compressorAttack[1]}
              step={0.001}
              unit="s"
              digits={3}
              settle={settle}
              onCommit={(attack) => setAudio({ compressor: { attack } })}
            />
            <Slider
              label="Release"
              value={audio.compressor.release}
              min={AUDIO_RANGES.compressorRelease[0]}
              max={AUDIO_RANGES.compressorRelease[1]}
              step={0.01}
              unit="s"
              digits={2}
              settle={settle}
              onCommit={(release) => setAudio({ compressor: { release } })}
            />
            <Slider
              label="Knee"
              value={audio.compressor.knee}
              min={AUDIO_RANGES.compressorKnee[0]}
              max={AUDIO_RANGES.compressorKnee[1]}
              step={1}
              unit="dB"
              digits={0}
              settle={settle}
              onCommit={(knee) => setAudio({ compressor: { knee } })}
            />
            <Slider
              label="Makeup gain"
              value={audio.compressor.makeup}
              min={AUDIO_RANGES.compressorMakeup[0]}
              max={AUDIO_RANGES.compressorMakeup[1]}
              step={0.5}
              unit="dB"
              digits={1}
              settle={settle}
              onCommit={(makeup) => setAudio({ compressor: { makeup } })}
            />
          </>
        ) : null}
      </View>

      <View style={section}>
        <SectionHeader
          title="Reverb"
          onReset={clip.audio?.reverb ? () => setAudio({ reverb: null }) : undefined}
        />
        <Slider
          label="Mix"
          value={audio.reverb.mix}
          min={AUDIO_RANGES.reverbMix[0]}
          max={AUDIO_RANGES.reverbMix[1]}
          step={0.01}
          digits={2}
          settle={settle}
          onCommit={(mix) => setAudio({ reverb: { mix } })}
        />
        <Slider
          label="Decay"
          value={audio.reverb.decay}
          min={AUDIO_RANGES.reverbDecay[0]}
          max={AUDIO_RANGES.reverbDecay[1]}
          step={0.1}
          unit="s"
          digits={1}
          settle={settle}
          onCommit={(decay) => setAudio({ reverb: { decay } })}
        />
      </View>

      <View style={section}>
        <SectionHeader
          title="Delay"
          onReset={clip.audio?.delay ? () => setAudio({ delay: null }) : undefined}
        />
        <Slider
          label="Mix"
          value={audio.delay.mix}
          min={AUDIO_RANGES.delayMix[0]}
          max={AUDIO_RANGES.delayMix[1]}
          step={0.01}
          digits={2}
          settle={settle}
          onCommit={(mix) => setAudio({ delay: { mix } })}
        />
        <Slider
          label="Time"
          value={audio.delay.time}
          min={AUDIO_RANGES.delayTime[0]}
          max={AUDIO_RANGES.delayTime[1]}
          step={0.01}
          unit="s"
          digits={2}
          settle={settle}
          onCommit={(time) => setAudio({ delay: { time } })}
        />
        <Slider
          label="Feedback"
          value={audio.delay.feedback}
          min={AUDIO_RANGES.delayFeedback[0]}
          max={AUDIO_RANGES.delayFeedback[1]}
          step={0.01}
          digits={2}
          settle={settle}
          onCommit={(feedback) => setAudio({ delay: { feedback } })}
        />
      </View>

      <View style={section}>
        <SectionHeader
          title="Ducking"
          onReset={clip.audio?.duck ? () => setAudio({ duck: null }) : undefined}
          right={duckingToggle}
        />
        {audio.duck.enabled ? (
          <>
            <Text style={styles.muted}>Lowers this clip while the voice clips play.</Text>
            <View style={styles.wrap}>
              <TrackChip
                label="Any other audio"
                selected={audio.duck.sourceTrackId === undefined}
                onPress={() => setAudio({ duck: { sourceTrackId: null } })}
              />
              {sourceTracks.map((track) => (
                <TrackChip
                  key={track.id}
                  label={track.name}
                  selected={audio.duck.sourceTrackId === track.id}
                  onPress={() => setAudio({ duck: { sourceTrackId: track.id } })}
                />
              ))}
            </View>
            <Slider
              label="Amount"
              value={audio.duck.amount}
              min={AUDIO_RANGES.duckAmount[0]}
              max={AUDIO_RANGES.duckAmount[1]}
              step={0.01}
              digits={2}
              settle={settle}
              onCommit={(amount) => setAudio({ duck: { amount } })}
            />
            <Slider
              label="Attack"
              value={audio.duck.attack}
              min={AUDIO_RANGES.duckAttack[0]}
              max={AUDIO_RANGES.duckAttack[1]}
              step={0.01}
              unit="s"
              digits={2}
              settle={settle}
              onCommit={(attack) => setAudio({ duck: { attack } })}
            />
            <Slider
              label="Release"
              value={audio.duck.release}
              min={AUDIO_RANGES.duckRelease[0]}
              max={AUDIO_RANGES.duckRelease[1]}
              step={0.01}
              unit="s"
              digits={2}
              settle={settle}
              onCommit={(release) => setAudio({ duck: { release } })}
            />
          </>
        ) : null}
      </View>

      <SilenceSection api={api} clip={clip} busy={busy} />

      <BeatsSection api={api} clip={clip} busy={busy} />

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Reset all audio"
        disabled={!processed}
        onPress={resetAll}
        style={[styles.button, { alignSelf: "flex-start", opacity: processed ? 1 : 0.45 }]}
      >
        <Text style={styles.buttonText}>Reset all audio</Text>
      </Pressable>
    </View>
  );
}

function TrackChip({
  label,
  selected,
  onPress,
}: {
  label: string;
  selected: boolean;
  onPress(): void;
}) {
  const theme = useEditorTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Duck under ${label}`}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 999,
        backgroundColor: selected ? theme.colors.accent : theme.colors.surface2,
      }}
    >
      <Text
        style={{
          fontSize: 11,
          color: selected ? theme.colors.accentForeground : theme.colors.foreground,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
