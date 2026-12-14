// Waveform peaks. Owner: stream D.
//
// computePeaks reduces decoded samples to a fixed number of bins per asset; PeaksStore
// keeps a bounded number of them (least recently used goes first), decodes one asset at a
// time and lets a component cancel its interest on unmount. The decode itself is lazy: it
// happens only when a clip with that asset is on screen.

import type { VideoAsset } from "../../shared/editor";
import type { BrowserWindow } from "../dom";
import { decodeUrl } from "./decode";

/** Peak bins stored per asset. 2048 floats is 8 KiB, so the whole cache stays tiny. */
export const PEAK_BINS = 2048;
/** Decoding rate for waveforms. Peaks need no more, and it keeps memory low. */
export const PEAK_SAMPLE_RATE = 8000;
/** Assets above these limits get no waveform (flat line) rather than a long decode. */
export const PEAK_MAX_BYTES = 96 * 1024 * 1024;
export const PEAK_MAX_SECONDS = 1200;

/** Largest absolute sample (across channels) in each of `bins` equal slices, 0 to 1. */
export function computePeaks(channels: readonly Float32Array[], bins = PEAK_BINS): Float32Array {
  const peaks = new Float32Array(bins);
  const length = channels[0]?.length ?? 0;
  if (length === 0) return peaks;
  for (let bin = 0; bin < bins; bin += 1) {
    const from = Math.floor((bin * length) / bins);
    const to = Math.max(from + 1, Math.floor(((bin + 1) * length) / bins));
    let max = 0;
    for (const channel of channels) {
      const end = Math.min(to, channel.length);
      for (let index = from; index < end; index += 1) {
        const value = Math.abs(channel[index]!);
        if (value > max) max = value;
      }
    }
    peaks[bin] = Math.min(1, max);
  }
  return peaks;
}

/**
 * `count` bars for the part of the asset a clip shows: source seconds `from` to
 * `from + span`. Each bar is the maximum of the bins it covers.
 */
export function barsForRange(input: {
  peaks: Float32Array;
  assetDuration: number;
  from: number;
  span: number;
  count: number;
  reverse?: boolean;
}): number[] {
  const { peaks, assetDuration, from, span, count } = input;
  const out: number[] = [];
  if (count <= 0 || !(assetDuration > 0) || peaks.length === 0) return out;
  const perSecond = peaks.length / assetDuration;
  for (let bar = 0; bar < count; bar += 1) {
    const a = from + (bar / count) * span;
    const b = from + ((bar + 1) / count) * span;
    const first = Math.max(0, Math.min(peaks.length - 1, Math.floor(a * perSecond)));
    const last = Math.max(first, Math.min(peaks.length - 1, Math.ceil(b * perSecond) - 1));
    let max = 0;
    for (let index = first; index <= last; index += 1) max = Math.max(max, peaks[index]!);
    out.push(max);
  }
  return input.reverse ? out.toReversed() : out;
}

export interface PeaksRequest {
  /** Resolves with the peaks, or null when cancelled, skipped or failed. */
  promise: Promise<Float32Array | null>;
  cancel(): void;
}

interface Job {
  waiters: number;
  started: boolean;
  promise: Promise<Float32Array | null>;
}

export class PeaksStore {
  private readonly cache = new Map<string, Float32Array>();
  /** Failed keys and when; a failure is retried after `retryAfterMs` (the host may have been busy). */
  private readonly failed = new Map<string, number>();
  private readonly jobs = new Map<string, Job>();
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly maxEntries = 24,
    private readonly retryAfterMs = 1000,
    private readonly now: () => number = () => Date.now(),
  ) {}

  get size(): number {
    return this.cache.size;
  }

  peek(key: string): Float32Array | undefined {
    const value = this.cache.get(key);
    if (value) {
      this.cache.delete(key);
      this.cache.set(key, value);
    }
    return value;
  }

  private remember(key: string, peaks: Float32Array): void {
    this.cache.delete(key);
    this.cache.set(key, peaks);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  /** Loads (once, one at a time) and caches. A job nobody waits for any more is skipped. */
  request(key: string, load: () => Promise<Float32Array>): PeaksRequest {
    const cached = this.peek(key);
    if (cached) return { promise: Promise.resolve(cached), cancel() {} };
    const failedAt = this.failed.get(key);
    if (failedAt !== undefined && this.now() - failedAt < this.retryAfterMs) {
      return { promise: Promise.resolve(null), cancel() {} };
    }
    this.failed.delete(key);
    let job = this.jobs.get(key);
    if (!job) {
      const created: Job = { waiters: 0, started: false, promise: Promise.resolve(null) };
      created.promise = this.chain.then(async () => {
        if (created.waiters === 0) {
          this.jobs.delete(key);
          return null;
        }
        created.started = true;
        try {
          const peaks = await load();
          this.remember(key, peaks);
          return peaks;
        } catch {
          this.failed.set(key, this.now());
          return null;
        } finally {
          this.jobs.delete(key);
        }
      });
      this.chain = created.promise;
      this.jobs.set(key, created);
      job = created;
    }
    job.waiters += 1;
    const active = job;
    let cancelled = false;
    return {
      promise: active.promise.then((value) => (cancelled ? null : value)),
      cancel() {
        if (cancelled) return;
        cancelled = true;
        active.waiters = Math.max(0, active.waiters - 1);
      },
    };
  }

  clear(): void {
    this.cache.clear();
    this.failed.clear();
  }
}

/** Process-wide store: waveforms are cheap, and several clips share one asset. */
export const peaksStore = new PeaksStore();

/** Whether a waveform is worth decoding for this asset. */
export function canDrawWaveform(asset: VideoAsset): boolean {
  if (asset.kind !== "audio" && asset.kind !== "video") return false;
  if (asset.missing || asset.bytes > PEAK_MAX_BYTES) return false;
  return asset.duration === null || asset.duration <= PEAK_MAX_SECONDS;
}

export interface PeaksSource {
  /** Distinguishes two projects that reuse an asset id. */
  id: string;
  browser: BrowserWindow;
  resolve(asset: VideoAsset): Promise<string>;
}

export function peaksKey(source: PeaksSource, asset: VideoAsset): string {
  const origin = asset.source.kind === "store" ? asset.source.key : asset.source.path;
  return `${source.id}|${asset.id}|${origin}`;
}

/** Decodes the asset at a low rate and reduces it to PEAK_BINS peaks. */
export async function decodePeaks(source: PeaksSource, asset: VideoAsset): Promise<Float32Array> {
  const url = await source.resolve(asset);
  const buffer = await decodeUrl(source.browser, url, PEAK_SAMPLE_RATE);
  const channels: Float32Array[] = [];
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    channels.push(buffer.getChannelData(channel));
  }
  return computePeaks(channels, PEAK_BINS);
}
