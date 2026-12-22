// Offline mix of the whole timeline's audio. Owner: stream D.
//
// Every audible media clip is decoded once per asset, placed on an OfflineAudioContext at
// its timeline position (speed through playbackRate, reverse through a reversed copy of the
// clip's slice) and sent through the same stage chain the preview uses, built from the same
// plan (planClipAudio). The result is one stereo AudioBuffer the export plays into its
// recorder, so export audio no longer depends on media-element capture.
//
// Limits: decoded audio is held in memory (48 kHz stereo float is about 22 MB per minute per
// asset), so the whole mix is checked against OFFLINE_MEMORY_BUDGET first and refused with
// VIDEO_EDITOR_AUDIO_MEMORY; speed changes pitch here (the preview keeps pitch). The
// project's master loudness and limiter (master.ts) run on the finished mix, so every export
// path that uses this buffer gets them; the preview only has an approximate limiter.

import {
  projectDuration,
  type EditorDocument,
  type MediaClip,
  type VideoAsset,
} from "../../shared/editor";
import { VIDEO_EDITOR_MAX_EXPORT_SECONDS } from "../../shared/limits";
import { clipPlaybackRate, isReversed } from "../../shared/features/speed";
import type { BrowserWindow, DomAudioBuffer, DomAudioContext } from "../dom";
import { errorCode } from "../format";
import { decodeUrl } from "./decode";
import { isClipAudible } from "./gain";
import { buildAudioChain } from "./graph";
import { applyMasterChain, describeMasterReport, type MasterReport } from "./master";
import { hasMasterProcessing, resolveMasterAudio } from "../../shared/features/master-audio";

export const OFFLINE_SAMPLE_RATE = 48_000;
/** Decoded asset audio plus the rendered mix may not exceed this many bytes. */
export const OFFLINE_MEMORY_BUDGET = 1.5 * 1024 * 1024 * 1024;

export interface MixRange {
  in: number;
  out: number;
}

export interface OfflineMix {
  buffer: DomAudioBuffer;
  sampleRate: number;
  /** Seconds covered by the buffer (range length, capped at the export limit). */
  duration: number;
  clipCount: number;
  /** What the master loudness / limiter did to the mix; absent when none is set. */
  master?: { report: MasterReport; note: string };
}

/** Clips that contribute sound inside `range`. */
export function selectMixClips(document: EditorDocument, range: MixRange): MediaClip[] {
  const assets = new Map(document.assets.map((asset) => [asset.id, asset]));
  return document.clips.filter((clip): clip is MediaClip => {
    if (clip.kind !== "media" || !(clip.volume > 0) || !isClipAudible(document, clip)) return false;
    const asset = assets.get(clip.assetId);
    if (!asset || asset.missing || (asset.kind !== "audio" && asset.kind !== "video")) return false;
    return clip.start + clip.duration > range.in && clip.start < range.out;
  });
}

/** Bytes the mix needs: decoded stereo float for each asset plus the stereo output. */
export function estimateMixBytes(input: {
  outputSeconds: number;
  assetSeconds: readonly number[];
  sampleRate?: number;
}): number {
  const rate = input.sampleRate ?? OFFLINE_SAMPLE_RATE;
  const perSecond = rate * 2 * 4;
  return Math.ceil(
    (input.outputSeconds + input.assetSeconds.reduce((sum, value) => sum + value, 0)) * perSecond,
  );
}

function assetSeconds(asset: VideoAsset, clips: readonly MediaClip[]): number {
  if (asset.duration !== null) return asset.duration;
  return Math.max(0, ...clips.map((clip) => clip.inPoint + clip.duration * clipPlaybackRate(clip)));
}

/** The part of `buffer` a clip plays, as its own buffer. Reversed clips get the slice backwards. */
function reversedSlice(
  context: DomAudioContext,
  buffer: DomAudioBuffer,
  fromSeconds: number,
  toSeconds: number,
): DomAudioBuffer | null {
  const rate = buffer.sampleRate;
  const from = Math.max(0, Math.floor(fromSeconds * rate));
  const to = Math.min(buffer.length, Math.ceil(toSeconds * rate));
  const length = to - from;
  if (length <= 0) return null;
  const out = context.createBuffer(buffer.numberOfChannels, length, rate);
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const source = buffer.getChannelData(channel);
    const target = out.getChannelData(channel);
    for (let index = 0; index < length; index += 1) target[index] = source[to - 1 - index]!;
  }
  return out;
}

export async function renderOfflineMix(input: {
  document: EditorDocument;
  resolveUrl: (asset: VideoAsset) => Promise<string>;
  browser: BrowserWindow;
  /** Timeline window to render; defaults to the whole project. Time 0 of the buffer is range.in. */
  range?: MixRange;
  signal?: AbortSignal;
  sampleRate?: number;
}): Promise<OfflineMix | null> {
  const { document, browser } = input;
  const Offline = browser.OfflineAudioContext;
  if (!Offline || !browser.fetch) throw new Error("VIDEO_EDITOR_AUDIO_UNSUPPORTED");
  const sampleRate = input.sampleRate ?? OFFLINE_SAMPLE_RATE;
  const total = projectDuration(document);
  const range: MixRange = input.range
    ? { in: Math.max(0, input.range.in), out: Math.min(total, input.range.out) }
    : { in: 0, out: total };
  const duration = Math.min(range.out - range.in, VIDEO_EDITOR_MAX_EXPORT_SECONDS);
  if (!(duration > 0)) return null;
  const clips = selectMixClips(document, range);
  if (clips.length === 0) return null;

  const byAsset = new Map<string, MediaClip[]>();
  for (const clip of clips) byAsset.set(clip.assetId, [...(byAsset.get(clip.assetId) ?? []), clip]);
  const assets = new Map(document.assets.map((asset) => [asset.id, asset]));
  const estimate = estimateMixBytes({
    outputSeconds: duration,
    assetSeconds: [...byAsset.entries()].map(([id, list]) => assetSeconds(assets.get(id)!, list)),
    sampleRate,
  });
  if (estimate > OFFLINE_MEMORY_BUDGET) throw new Error("VIDEO_EDITOR_AUDIO_MEMORY");

  const buffers = new Map<string, DomAudioBuffer>();
  for (const [assetId] of byAsset) {
    if (input.signal?.aborted) throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");
    const url = await input.resolveUrl(assets.get(assetId)!);
    try {
      buffers.set(assetId, await decodeUrl(browser, url, sampleRate));
    } catch (error) {
      // A video with no sound stream adds nothing to the mix; the other clips still do.
      if (errorCode(error) !== "VIDEO_EDITOR_AUDIO_NO_TRACK") throw error;
    }
  }
  if (input.signal?.aborted) throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");

  const sounding = clips.filter((clip) => buffers.has(clip.assetId));
  if (sounding.length === 0) return null;

  const frames = Math.max(1, Math.ceil(duration * sampleRate));
  const context = new Offline(2, frames, sampleRate);
  const anchor = { timeline: range.in, context: 0 };
  for (const clip of sounding) {
    const decoded = buffers.get(clip.assetId)!;
    const rate = clipPlaybackRate(clip);
    const sliceFrom = clip.inPoint;
    const sliceTo = clip.inPoint + clip.duration * rate;
    // Time already played before the window opens (a clip that starts before range.in).
    const skip = Math.max(0, range.in - clip.start);
    const when = Math.max(0, clip.start - range.in);
    const until = Math.min(duration, clip.start + clip.duration - range.in);
    if (until <= when) continue;
    const source = context.createBufferSource();
    let offset: number;
    if (isReversed(clip)) {
      const slice = reversedSlice(context, decoded, sliceFrom, sliceTo);
      if (!slice) continue;
      source.buffer = slice;
      offset = skip * rate;
    } else {
      source.buffer = decoded;
      offset = sliceFrom + skip * rate;
    }
    source.playbackRate.value = rate;
    buildAudioChain({
      context,
      source,
      destination: context.destination,
      document,
      clip,
      anchor,
    });
    source.start(when, offset);
    source.stop(until);
  }
  const rendered = await context.startRendering();
  if (input.signal?.aborted) throw new Error("VIDEO_EDITOR_EXPORT_CANCELLED");
  let master: OfflineMix["master"];
  if (hasMasterProcessing(document)) {
    const settings = resolveMasterAudio(document);
    const channels = Array.from({ length: rendered.numberOfChannels }, (_, channel) =>
      rendered.getChannelData(channel),
    );
    const report = applyMasterChain(channels, sampleRate, settings);
    master = { report, note: describeMasterReport(report, settings) };
  }
  return {
    buffer: rendered,
    sampleRate,
    duration,
    clipCount: sounding.length,
    ...(master ? { master } : {}),
  };
}
