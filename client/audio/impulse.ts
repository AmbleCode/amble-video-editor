// Synthetic reverb impulse response: exponentially decaying noise, no audio assets.
// Deterministic (seeded per channel) so renders are repeatable and testable.

/** Seconds of tail are scaled so the response is about -60 dB at `decay`. */
const DECAY_DB_FACTOR = 6.907755278982137; // ln(1000)

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function impulseLength(sampleRate: number, decay: number): number {
  return Math.max(1, Math.round(sampleRate * decay));
}

/** Fills `target` with decaying noise for one channel. */
export function fillImpulse(target: Float32Array, channel: number): void {
  const length = target.length;
  const random = mulberry32(0x9e3779b9 + channel * 7919);
  for (let index = 0; index < length; index += 1) {
    const envelope = Math.exp((-DECAY_DB_FACTOR * index) / length);
    target[index] = (random() * 2 - 1) * envelope;
  }
}
