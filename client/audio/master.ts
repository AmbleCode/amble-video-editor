// Master loudness and limiter, on plain sample arrays. Pure: no Web Audio, so it runs
// the same in the export and in tests.
//
// Loudness is integrated loudness per ITU-R BS.1770 (K-weighting, 400 ms blocks with 75%
// overlap, -70 LUFS absolute gate, -10 LU relative gate), written from the public filter
// definition. The limiter is a look-ahead sample-peak limiter: it never lets a sample pass
// the ceiling, but it is not a true-peak limiter (inter-sample peaks can exceed the ceiling
// by a fraction of a dB, which is why the default ceiling is -1 dBFS).

import type { MasterSettings } from "../../shared/features/master-audio";

/** Normalisation never boosts by more than this, so a near-silent source is not turned into noise. */
export const MAX_BOOST_DB = 24;
/** Quieter than this integrated loudness counts as silence and is left alone. */
export const SILENCE_LUFS = -70;
const LIMITER_LOOKAHEAD_SECONDS = 0.005;
const LIMITER_RELEASE_SECONDS = 0.1;

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** The two K-weighting stages for any sample rate (shelf, then high-pass). */
export function kWeightingFilters(sampleRate: number): [Biquad, Biquad] {
  const shelfK = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
  const shelfQ = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK;
  const shelf: Biquad = {
    b0: (vh + (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    b1: (2 * (shelfK * shelfK - vh)) / shelfA0,
    b2: (vh - (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    a1: (2 * (shelfK * shelfK - 1)) / shelfA0,
    a2: (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
  };
  const highK = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
  const highQ = 0.5003270373238773;
  const highA0 = 1 + highK / highQ + highK * highK;
  const high: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (highK * highK - 1)) / highA0,
    a2: (1 - highK / highQ + highK * highK) / highA0,
  };
  return [shelf, high];
}

function filter(input: Float32Array, stage: Biquad): Float64Array {
  const out = new Float64Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let index = 0; index < input.length; index += 1) {
    const x = input[index]!;
    const y = stage.b0 * x + stage.b1 * x1 + stage.b2 * x2 - stage.a1 * y1 - stage.a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[index] = y;
  }
  return out;
}

/** Linear mean-square energy of each 400 ms block (100 ms hop), summed over channels. */
function blockEnergies(channels: readonly Float32Array[], sampleRate: number): number[] {
  const length = channels[0]?.length ?? 0;
  if (length === 0) return [];
  const [shelf, high] = kWeightingFilters(sampleRate);
  // Prefix sums of squared K-weighted samples make every block an O(1) lookup.
  const prefixes = channels.slice(0, 2).map((channel) => {
    const weighted = filter(channel, shelf);
    const output = new Float64Array(length);
    // Second stage in place over the first stage's output.
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let index = 0; index < length; index += 1) {
      const x = weighted[index]!;
      const y = high.b0 * x + high.b1 * x1 + high.b2 * x2 - high.a1 * y1 - high.a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      output[index] = y;
    }
    const prefix = new Float64Array(length + 1);
    let running = 0;
    for (let index = 0; index < length; index += 1) {
      running += output[index]! * output[index]!;
      prefix[index + 1] = running;
    }
    return prefix;
  });
  const block = Math.round(0.4 * sampleRate);
  const hop = Math.round(0.1 * sampleRate);
  const energy = (from: number, to: number) => {
    let sum = 0;
    for (const prefix of prefixes) sum += (prefix[to]! - prefix[from]!) / (to - from);
    return sum;
  };
  // Clips shorter than one block are measured as a single block of whatever there is.
  if (length < block) return [energy(0, length)];
  const energies: number[] = [];
  for (let from = 0; from + block <= length; from += hop) energies.push(energy(from, from + block));
  return energies;
}

const toLufs = (energy: number) => -0.691 + 10 * Math.log10(energy);

/** Integrated loudness in LUFS, or `null` for silence (nothing above the -70 LUFS gate). */
export function integratedLoudness(
  channels: readonly Float32Array[],
  sampleRate: number,
): number | null {
  const energies = blockEnergies(channels, sampleRate);
  const absolute = energies.filter((energy) => energy > 0 && toLufs(energy) > SILENCE_LUFS);
  if (absolute.length === 0) return null;
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const relativeThreshold = toLufs(mean(absolute)) - 10;
  const gated = absolute.filter((energy) => toLufs(energy) > relativeThreshold);
  return toLufs(mean(gated.length > 0 ? gated : absolute));
}

/** Highest absolute sample over all channels, in dBFS (-Infinity for digital silence). */
export function samplePeakDb(channels: readonly Float32Array[]): number {
  let peak = 0;
  for (const channel of channels) {
    for (let index = 0; index < channel.length; index += 1) {
      const value = Math.abs(channel[index]!);
      if (value > peak) peak = value;
    }
  }
  return peak > 0 ? 20 * Math.log10(peak) : Number.NEGATIVE_INFINITY;
}

/**
 * Brickwall look-ahead limiter, in place. Returns the largest gain reduction applied, in dB
 * (0 when nothing needed limiting). Every output sample's magnitude is at most the ceiling.
 */
export function applyLimiter(
  channels: readonly Float32Array[],
  sampleRate: number,
  ceilingDb: number,
): number {
  const length = channels[0]?.length ?? 0;
  if (length === 0) return 0;
  const ceiling = 10 ** (ceilingDb / 20);
  // Gain each sample needs on its own.
  const needed = new Float32Array(length);
  let any = false;
  for (let index = 0; index < length; index += 1) {
    let peak = 0;
    for (const channel of channels) {
      const value = Math.abs(channel[index]!);
      if (value > peak) peak = value;
    }
    if (peak > ceiling) {
      needed[index] = ceiling / peak;
      any = true;
    } else needed[index] = 1;
  }
  if (!any) return 0;
  const look = Math.max(1, Math.round(LIMITER_LOOKAHEAD_SECONDS * sampleRate));
  // Minimum over the window [n - look, n + look] (monotonic deque), so the gain is already
  // down before the peak arrives and stays down until the peak has passed.
  const floor = new Float32Array(length);
  const deque = new Int32Array(length);
  let head = 0;
  let tail = 0;
  let next = 0;
  for (let index = 0; index < length; index += 1) {
    const reach = Math.min(length - 1, index + look);
    for (; next <= reach; next += 1) {
      while (tail > head && needed[deque[tail - 1]!]! >= needed[next]!) tail -= 1;
      deque[tail++] = next;
    }
    while (deque[head]! < index - look) head += 1;
    floor[index] = needed[deque[head]!]!;
  }
  // A moving average of that floor over the same window ramps the gain smoothly. Every
  // value in a sample's window is at or below that sample's own need, so the average is too;
  // past either end of the signal the nearest edge value stands in, which keeps that true.
  const window = 2 * look + 1;
  const at = (position: number) => floor[Math.min(length - 1, Math.max(0, position))]!;
  let sum = 0;
  for (let position = -look; position <= look; position += 1) sum += at(position);
  const smooth = needed; // reuse the buffer: `needed` is no longer read
  for (let index = 0; index < length; index += 1) {
    smooth[index] = sum / window;
    sum += at(index + look + 1) - at(index - look);
  }
  // Release: the gain may not recover faster than the release time constant.
  const recover = 1 - Math.exp(-1 / (LIMITER_RELEASE_SECONDS * sampleRate));
  let gain = 1;
  let worst = 1;
  for (let index = 0; index < length; index += 1) {
    gain = Math.min(smooth[index]!, gain + (1 - gain) * recover);
    smooth[index] = gain;
    if (gain < worst) worst = gain;
  }
  for (const channel of channels) {
    for (let index = 0; index < length; index += 1)
      channel[index] = channel[index]! * smooth[index]!;
  }
  return -20 * Math.log10(worst);
}

export interface MasterReport {
  /** Integrated loudness before processing, `null` when the mix is silent. */
  inputLufs: number | null;
  /** Integrated loudness after processing, `null` when silent. */
  outputLufs: number | null;
  /** The normalisation gain that was applied, in dB (0 when none). */
  gainDb: number;
  /** The gain was held back so the peak would not pass 0 dBFS (limiter off). */
  heldBackByPeak: boolean;
  /** Largest limiter gain reduction in dB (0 when the limiter was off or idle). */
  limiterReductionDb: number;
  peakBeforeDb: number;
  peakAfterDb: number;
}

/**
 * Normalises and/or limits `channels` in place and reports what happened. Normalisation
 * comes first: one gain moves the integrated loudness to the target; with the limiter off
 * the gain is capped so no sample passes full scale.
 */
export function applyMasterChain(
  channels: readonly Float32Array[],
  sampleRate: number,
  settings: MasterSettings,
): MasterReport {
  const peakBeforeDb = samplePeakDb(channels);
  const inputLufs = settings.normalize ? integratedLoudness(channels, sampleRate) : null;
  let gainDb = 0;
  let heldBackByPeak = false;
  if (settings.normalize && inputLufs !== null) {
    gainDb = Math.min(MAX_BOOST_DB, settings.normalize.targetLufs - inputLufs);
    if (!settings.limiter && Number.isFinite(peakBeforeDb) && peakBeforeDb + gainDb > 0) {
      gainDb = -peakBeforeDb;
      heldBackByPeak = true;
    }
    if (gainDb !== 0) {
      const factor = 10 ** (gainDb / 20);
      for (const channel of channels) {
        for (let index = 0; index < channel.length; index += 1)
          channel[index] = channel[index]! * factor;
      }
    }
  }
  const limiterReductionDb = settings.limiter
    ? applyLimiter(channels, sampleRate, settings.limiter.ceilingDb)
    : 0;
  return {
    inputLufs,
    outputLufs: settings.normalize ? integratedLoudness(channels, sampleRate) : null,
    gainDb,
    heldBackByPeak,
    limiterReductionDb,
    peakBeforeDb,
    peakAfterDb: samplePeakDb(channels),
  };
}

const lufs = (value: number | null) => (value === null ? "silent" : `${value.toFixed(1)} LUFS`);

/** One sentence for the export notice. */
export function describeMasterReport(report: MasterReport, settings: MasterSettings): string {
  const parts: string[] = [];
  if (settings.normalize) {
    if (report.inputLufs === null) parts.push("the audio is silent, so loudness was left alone");
    else {
      const sign = report.gainDb >= 0 ? "+" : "";
      parts.push(
        `${lufs(report.inputLufs)} to ${lufs(report.outputLufs)} (${sign}${report.gainDb.toFixed(1)} dB, target ${settings.normalize.targetLufs} LUFS)`,
      );
      if (report.heldBackByPeak) parts.push("held back at full scale because the limiter is off");
    }
  }
  if (settings.limiter) {
    parts.push(
      report.limiterReductionDb > 0.05
        ? `limiter reduced peaks by up to ${report.limiterReductionDb.toFixed(1)} dB`
        : "limiter did not need to act",
    );
  }
  return `Master audio: ${parts.join("; ")}.`;
}
