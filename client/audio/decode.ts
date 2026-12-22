// Reads a media blob URL into an AudioBuffer. Shared by waveforms (low sample rate, mono
// is enough) and the offline mix (full rate). Decoding happens on a throw-away
// OfflineAudioContext, which resamples to its own rate.
//
// A URL from createAssetUrls is read from the Blob behind it, never fetched: the desktop app's
// content policy refuses fetching a blob: address (connect-src has no blob:).

import type { BrowserWindow, DomAudioBuffer } from "../dom";
import { assetBlob } from "../media";
import { hasAudioTrack } from "./audio-track";

async function readUrl(browser: BrowserWindow, url: string): Promise<ArrayBuffer> {
  const blob = assetBlob(url);
  if (blob) return await blob.arrayBuffer();
  // Another object URL has no stored media here, and fetching it would be refused.
  if (url.startsWith("blob:")) throw new Error("VIDEO_EDITOR_AUDIO_SOURCE_UNAVAILABLE");
  if (!browser.fetch) throw new Error("VIDEO_EDITOR_AUDIO_UNSUPPORTED");
  const response = await browser.fetch(url);
  if (!response.ok) throw new Error("VIDEO_EDITOR_AUDIO_DECODE");
  return await response.arrayBuffer();
}

export async function decodeUrl(
  browser: BrowserWindow,
  url: string,
  sampleRate: number,
): Promise<DomAudioBuffer> {
  const Offline = browser.OfflineAudioContext;
  if (!Offline) throw new Error("VIDEO_EDITOR_AUDIO_UNSUPPORTED");
  const data = await readUrl(browser, url);
  const context = new Offline(1, 1, sampleRate);
  try {
    return await context.decodeAudioData(data);
  } catch {
    // Decoding detached `data`, so the track list is read from a second copy.
    const silent = hasAudioTrack(await readUrl(browser, url)) === false;
    throw new Error(silent ? "VIDEO_EDITOR_AUDIO_NO_TRACK" : "VIDEO_EDITOR_AUDIO_DECODE");
  }
}
