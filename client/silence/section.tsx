import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { MediaClip } from "../../shared/editor";
import type { SilenceSpan } from "../../shared/features/silence-ops";
import { SectionHeader, Slider, Toggle } from "../audio/controls";
import { getWaveformSource } from "../audio/waveform";
import { errorCode, friendlyError, seconds } from "../format";
import type { EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import { analyzeClipSilence, silenceBlocker } from "./analyze";
import {
  SILENCE_DEFAULTS,
  SILENCE_RANGES,
  silenceOperation,
  totalSilence,
  type SilenceSettings,
} from "./detect";

interface Found {
  /** What the clip looked like when it was scanned; a different clip invalidates the list. */
  clipKey: string;
  spans: SilenceSpan[];
  /** Indexes the person turned off. */
  skipped: ReadonlySet<number>;
}

const clipKeyOf = (clip: MediaClip) =>
  `${clip.id}|${clip.start}|${clip.duration}|${clip.inPoint}|${clip.speed ?? 1}|${clip.assetId}`;

/**
 * Silence finder for the selected media clip: scan its audio, review the spans, remove the
 * ones you keep ticked as one undoable edit (`remove_silences`, the operation agents use).
 */
export function SilenceSection({
  api,
  clip,
  busy: editBusy,
}: {
  api: EditorApi;
  clip: MediaClip;
  busy: boolean;
}) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const [settings, setSettings] = useState<SilenceSettings>({ ...SILENCE_DEFAULTS });
  const [ripple, setRipple] = useState(true);
  const [found, setFound] = useState<Found | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const asset = api.document.assets.find((candidate) => candidate.id === clip.assetId);
  const blocker = silenceBlocker(asset, clip);
  const key = clipKeyOf(clip);
  // The list belongs to one clip in one state; anything else makes it stale.
  const stale = found !== null && found.clipKey !== key;
  useEffect(() => {
    run.current += 1; // a scan still running for another clip is dropped
    setScanning(false);
    setError(null);
    setFound(null);
  }, [clip.id]);

  const scan = async () => {
    const source = getWaveformSource();
    if (!asset || !source) {
      setError("VIDEO_EDITOR_AUDIO_UNSUPPORTED");
      return;
    }
    const mine = ++run.current;
    setScanning(true);
    setError(null);
    try {
      const spans = await analyzeClipSilence({
        source,
        asset,
        clip,
        settings,
        signal: {
          get aborted() {
            return run.current !== mine;
          },
        } as AbortSignal,
      });
      if (run.current !== mine) return;
      setFound({ clipKey: key, spans, skipped: new Set() });
    } catch (failure) {
      if (run.current !== mine) return;
      setFound(null);
      setError(errorCode(failure));
    } finally {
      if (run.current === mine) setScanning(false);
    }
  };

  const chosen = found && !stale ? found.spans.filter((_, index) => !found.skipped.has(index)) : [];
  const removable = totalSilence(chosen);
  const apply = () => {
    if (chosen.length === 0) return;
    api.apply(silenceOperation(clip.id, chosen, ripple));
    setFound(null);
  };
  const toggle = (index: number) =>
    setFound((current) => {
      if (!current) return current;
      const skipped = new Set(current.skipped);
      if (skipped.has(index)) skipped.delete(index);
      else skipped.add(index);
      return { ...current, skipped };
    });
  const set = (patch: Partial<SilenceSettings>) =>
    setSettings((current) => ({ ...current, ...patch }));
  const busy = scanning || editBusy;

  return (
    <View style={[styles.section, { gap: 6 }]}>
      <SectionHeader title="Silence" />
      {blocker ? (
        <Text style={styles.muted}>{friendlyError(blocker)}</Text>
      ) : (
        <>
          <Slider
            label="Quiet below"
            value={settings.thresholdDb}
            min={SILENCE_RANGES.thresholdDb[0]}
            max={SILENCE_RANGES.thresholdDb[1]}
            step={1}
            unit=" dB"
            digits={0}
            onCommit={(thresholdDb) => set({ thresholdDb })}
          />
          <Slider
            label="At least"
            value={settings.minSeconds}
            min={SILENCE_RANGES.minSeconds[0]}
            max={SILENCE_RANGES.minSeconds[1]}
            step={0.05}
            unit=" s"
            digits={2}
            onCommit={(minSeconds) => set({ minSeconds })}
          />
          <Slider
            label="Keep around speech"
            value={settings.paddingSeconds}
            min={SILENCE_RANGES.paddingSeconds[0]}
            max={SILENCE_RANGES.paddingSeconds[1]}
            step={0.01}
            unit=" s"
            digits={2}
            onCommit={(paddingSeconds) => set({ paddingSeconds })}
          />
          <View style={styles.row}>
            <Toggle label="Close gaps" text="Close gaps" on={ripple} onChange={setRipple} />
            <View style={{ flex: 1 }} />
            <Action
              label={scanning ? "Scanning..." : "Find silences"}
              disabled={busy}
              onPress={() => void scan()}
            />
          </View>
          {error ? <Text style={styles.danger}>{friendlyError(error)}</Text> : null}
          {stale ? <Text style={styles.muted}>The clip changed. Find silences again.</Text> : null}
          {found && !stale ? (
            found.spans.length === 0 ? (
              <Text style={styles.muted}>
                No silence found at these settings. Raise the level or shorten the minimum.
              </Text>
            ) : (
              <>
                <Text style={styles.muted}>
                  {found.spans.length} found, {totalSilence(found.spans).toFixed(1)}s of{" "}
                  {clip.duration.toFixed(1)}s. Untick any to keep.
                </Text>
                <ScrollView style={{ maxHeight: 150 }} nestedScrollEnabled>
                  {found.spans.map((span, index) => {
                    const on = !found.skipped.has(index);
                    return (
                      <View
                        key={`${span.start}-${span.end}`}
                        style={[styles.row, { paddingVertical: 2 }]}
                      >
                        <Toggle
                          label={`Cut silence ${index + 1}`}
                          text={on ? "Cut" : "Keep"}
                          on={on}
                          onChange={() => toggle(index)}
                        />
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Go to silence ${index + 1}`}
                          onPress={() => api.seek(span.start)}
                          style={{ flex: 1 }}
                        >
                          <Text style={styles.muted}>
                            {seconds(span.start)} to {seconds(span.end)} (
                            {(span.end - span.start).toFixed(1)}s)
                          </Text>
                        </Pressable>
                      </View>
                    );
                  })}
                </ScrollView>
                <Action
                  primary
                  label={
                    chosen.length === 0
                      ? "Nothing selected"
                      : `Remove ${chosen.length} ${chosen.length === 1 ? "silence" : "silences"} (${removable.toFixed(1)}s)`
                  }
                  disabled={busy || chosen.length === 0}
                  onPress={apply}
                />
              </>
            )
          ) : null}
        </>
      )}
    </View>
  );
}
