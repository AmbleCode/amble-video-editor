import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import type { MediaClip, VideoAsset } from "../../shared/editor";
import { withPositionIds } from "../list-keys";
import { sourceSpan } from "../../shared/features/speed";
import {
  barsForRange,
  canDrawWaveform,
  decodePeaks,
  peaksKey,
  peaksStore,
  type PeaksSource,
} from "./peaks";

// Waveform shown inside a timeline clip block. Owner: stream D. Stream A's clip renderer
// mounts <Waveform clip={clip} ink={...} /> as the first child of the block.
//
// The component never touches the network or the media element: it asks the registered
// source (set once per panel by client/session.ts) for the asset URL, decodes it lazily at
// a low sample rate, and reduces it to a bounded number of bars. The cache lives in
// peaks.ts; cancelling on unmount drops this clip's interest in a decode that has not
// started yet.

export interface WaveformSource extends PeaksSource {
  /** The project's assets, so a clip can find its asset by id. */
  assets: readonly VideoAsset[];
}

let current: WaveformSource | null = null;
const listeners = new Set<() => void>();

export function setWaveformSource(source: WaveformSource | null): void {
  current = source;
  for (const listener of listeners) listener();
}

/** The registered source (browser, URL resolver, assets), for other audio analysis in the panel. */
export function getWaveformSource(): WaveformSource | null {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function useWaveformSource(): WaveformSource | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}

/** Peaks for the asset of a clip, or null while loading / when none can be drawn. */
export function useAssetPeaks(assetId: string): { peaks: Float32Array; asset: VideoAsset } | null {
  const source = useWaveformSource();
  const asset = source?.assets.find((candidate) => candidate.id === assetId);
  const key = source && asset ? peaksKey(source, asset) : null;
  const [loaded, setLoaded] = useState<{ key: string; peaks: Float32Array } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!source || !asset || !key || !canDrawWaveform(asset)) return;
    const cached = peaksStore.peek(key);
    if (cached) {
      setLoaded({ key, peaks: cached });
      return;
    }
    const request = peaksStore.request(key, () => decodePeaks(source, asset));
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void request.promise.then((peaks) => {
      if (!live) return undefined;
      if (peaks) setLoaded({ key, peaks });
      // A failed decode (host busy, media not ready) is tried again a few times, then left.
      else if (attempt < 3) retry = setTimeout(() => setAttempt(attempt + 1), 1200);
      return undefined;
    });
    return () => {
      live = false;
      if (retry) clearTimeout(retry);
      request.cancel();
    };
    // `asset` changes identity with every document revision; the cache key is what matters.
  }, [key, source, attempt]);
  return asset && loaded && loaded.key === key ? { peaks: loaded.peaks, asset } : null;
}

const BAR_PX = 3;
const MAX_BARS = 240;

export function Waveform({ clip, ink }: { clip: MediaClip; ink: string }) {
  const data = useAssetPeaks(clip.assetId);
  const [width, setWidth] = useState(0);
  const count = Math.max(0, Math.min(MAX_BARS, Math.floor(width / BAR_PX)));
  const duration = data?.asset.duration ?? 0;
  const bars =
    data && count > 0
      ? barsForRange({
          peaks: data.peaks,
          assetDuration: duration > 0 ? duration : data.peaks.length,
          from: clip.inPoint,
          span: sourceSpan(clip),
          count,
          reverse: clip.reverse === true,
        })
      : [];
  return (
    <View
      accessibilityLabel="Audio waveform"
      pointerEvents="none"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        flexDirection: "row",
        alignItems: "center",
        opacity: clip.muted ? 0.18 : 0.38,
      }}
    >
      {withPositionIds(bars, "bar").map(({ id, value }) => (
        <View
          key={id}
          style={{
            flex: 1,
            marginHorizontal: 0.5,
            height: `${Math.round(Math.max(0.06, Math.sqrt(value)) * 100)}%` as `${number}%`,
            backgroundColor: ink,
            borderRadius: 1,
          }}
        />
      ))}
    </View>
  );
}
