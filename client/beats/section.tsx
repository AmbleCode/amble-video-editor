import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import type { MediaClip } from "../../shared/editor";
import { MAX_MARKERS } from "../../shared/features/markers";
import { SectionHeader, Slider } from "../audio/controls";
import { getWaveformSource } from "../audio/waveform";
import { decodeUrl } from "../audio/decode";
import { errorCode, friendlyError } from "../format";
import { silenceBlocker } from "../silence/analyze";
import type { EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import {
  BEAT_DEFAULTS,
  BEAT_RANGES,
  beatOperations,
  detectClipBeats,
  type BeatSettings,
} from "./detect";

const BEAT_ANALYSIS_RATE = 16_000;

const clipKeyOf = (clip: MediaClip) =>
  `${clip.id}|${clip.start}|${clip.duration}|${clip.inPoint}|${clip.speed ?? 1}|${clip.assetId}`;

/** Beat finder for the selected media clip: scan, then drop a marker on each beat found. */
export function BeatsSection({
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
  const [settings, setSettings] = useState<BeatSettings>({ ...BEAT_DEFAULTS });
  const [found, setFound] = useState<{ clipKey: string; times: number[] } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useRef(0);
  const asset = api.document.assets.find((candidate) => candidate.id === clip.assetId);
  const blocker = silenceBlocker(asset, clip); // same limits as the silence finder: audio, not reversed, not too large
  const room = MAX_MARKERS - (api.document.markers?.length ?? 0);
  const stale = found !== null && found.clipKey !== clipKeyOf(clip);
  useEffect(() => {
    run.current += 1;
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
      const url = await source.resolve(asset);
      const buffer = await decodeUrl(source.browser, url, BEAT_ANALYSIS_RATE);
      if (run.current !== mine) return;
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) =>
        buffer.getChannelData(channel),
      );
      if (channels.length === 0 || buffer.length === 0)
        throw new Error("VIDEO_EDITOR_SILENCE_NO_AUDIO");
      setFound({
        clipKey: clipKeyOf(clip),
        times: detectClipBeats(channels, buffer.sampleRate, clip, settings, room),
      });
    } catch (failure) {
      if (run.current !== mine) return;
      setFound(null);
      setError(errorCode(failure));
    } finally {
      if (run.current === mine) setScanning(false);
    }
  };

  const add = () => {
    if (!found || stale) return;
    for (const operation of beatOperations(found.times)) api.apply(operation);
    setFound(null);
  };
  const busy = scanning || editBusy;

  return (
    <View style={[styles.section, { gap: 6 }]}>
      <SectionHeader title="Beats" />
      {blocker ? (
        <Text style={styles.muted}>{friendlyError(blocker)}</Text>
      ) : (
        <>
          <Slider
            label="Sensitivity"
            value={settings.sensitivity}
            min={BEAT_RANGES.sensitivity[0]}
            max={BEAT_RANGES.sensitivity[1]}
            step={0.05}
            digits={2}
            onCommit={(sensitivity) => setSettings((current) => ({ ...current, sensitivity }))}
          />
          <Slider
            label="Least gap"
            value={settings.minGapSeconds}
            min={BEAT_RANGES.minGapSeconds[0]}
            max={BEAT_RANGES.minGapSeconds[1]}
            step={0.05}
            unit=" s"
            digits={2}
            onCommit={(minGapSeconds) => setSettings((current) => ({ ...current, minGapSeconds }))}
          />
          <View style={styles.row}>
            <Text style={[styles.muted, { flex: 1 }]}>Finds loud hits, not a musical tempo.</Text>
            <Action
              label={scanning ? "Scanning..." : "Find beats"}
              disabled={busy || room <= 0}
              onPress={() => void scan()}
            />
          </View>
          {room <= 0 ? (
            <Text style={styles.danger}>{friendlyError("VIDEO_EDITOR_MARKER_LIMIT")}</Text>
          ) : null}
          {error ? <Text style={styles.danger}>{friendlyError(error)}</Text> : null}
          {stale ? <Text style={styles.muted}>The clip changed. Find beats again.</Text> : null}
          {found && !stale ? (
            found.times.length === 0 ? (
              <Text style={styles.muted}>
                No beats found at these settings. Raise the sensitivity.
              </Text>
            ) : (
              <Action
                primary
                label={`Add ${found.times.length} ${found.times.length === 1 ? "marker" : "markers"}`}
                disabled={busy}
                onPress={add}
              />
            )
          ) : null}
        </>
      )}
    </View>
  );
}
