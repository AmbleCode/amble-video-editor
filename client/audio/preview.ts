// The preview's Web Audio graph. Owner: stream D.
//
// One AudioContext per engine, created the first time something plays. Each media element
// is tapped once (createMediaElementSource) and then runs through the stage chain for the
// clip currently playing from it. The chain is plain data first (planClipAudio), so
// rebuilding it is cheap: it is taken apart and rebuilt whenever the plan changes (the
// user moved a slider, muted a track), the active clip changes, playback restarts, or the
// playhead jumps. Fades and ducking are scheduled ahead against the context clock from the
// moment of that rebuild, so they stay sample-accurate without per-frame work.
//
// Limits: the element must play at volume 1 (the gain stage carries volume up to 2);
// audio from a clip that is not playing is silent because its element is paused; and if
// AudioContext is missing or throws, the engine falls back to element volume (clamped to 1).

import type { EditorDocument, MediaClip } from "../../shared/editor";
import type { BrowserWindow, DomAudioContext, DomAudioNode, DomVideo } from "../dom";
import { resolveMasterAudio } from "../../shared/features/master-audio";
import type { DomDynamicsCompressorNode } from "../dom";
import { buildAudioChain, planClipAudio } from "./graph";

/** A playhead further than this from where the audio clock expects it is treated as a seek. */
const DRIFT_SECONDS = 0.25;

/** Who makes the sound: this graph, the legacy export capture, or nobody (offline mix). */
export type PreviewAudioMode = "preview" | "captured" | "silent";

interface Entry {
  source: DomAudioNode;
  created: DomAudioNode[];
  planKey: string | null;
  clipId: string | null;
  anchor: { timeline: number; context: number } | null;
  playing: boolean;
  broken: boolean;
}

export class PreviewAudio {
  private context: DomAudioContext | null = null;
  private unavailable = false;
  /** The shared output stage; a fast hard-knee compressor stands in for the export's limiter. */
  private master: DomDynamicsCompressorNode | null = null;
  private limiterOn = false;
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly browser: BrowserWindow) {}

  /** The context, created on first use. null when this browser cannot (then use element volume). */
  private ensureContext(): DomAudioContext | null {
    if (this.context) return this.context;
    if (this.unavailable || !this.browser.AudioContext) return null;
    try {
      this.context = new this.browser.AudioContext();
      return this.context;
    } catch {
      this.unavailable = true;
      return null;
    }
  }

  /**
   * The node every chain ends at. With the project's limiter on it is a brickwall-style
   * compressor at the ceiling; off, it is the context destination. This approximates the export's
   * look-ahead limiter (a Web Audio compressor cannot look ahead) and does not normalise
   * loudness: the preview has no whole-mix measurement.
   */
  private output(context: DomAudioContext, document: EditorDocument): DomAudioNode {
    const limiter = resolveMasterAudio(document).limiter;
    if ((limiter !== null) !== this.limiterOn) {
      // Chains end at a different node now: rebuild each when it is next used.
      this.limiterOn = limiter !== null;
      for (const entry of this.entries.values()) entry.planKey = null;
    }
    if (!limiter) return context.destination;
    if (!this.master) {
      this.master = context.createDynamicsCompressor();
      this.master.connect(context.destination);
    }
    this.master.threshold.value = limiter.ceilingDb;
    this.master.knee.value = 0;
    this.master.ratio.value = 20;
    this.master.attack.value = 0;
    this.master.release.value = 0.1;
    return this.master;
  }

  /**
   * Routes `video` through the chain for `clip` at timeline `time`. Returns false when the
   * graph is not available, in which case the caller must set element volume and mute itself.
   */
  activate(input: {
    assetId: string;
    video: DomVideo;
    clip: MediaClip;
    document: EditorDocument;
    time: number;
    playing: boolean;
  }): boolean {
    // The context is created by the first real playback (a user gesture) so the browser's
    // autoplay policy lets it run; scrubbing before that uses plain element audio.
    const context = input.playing ? this.ensureContext() : this.context;
    if (!context) return false;
    if (input.playing && context.state !== "running") void context.resume().catch(() => undefined);
    this.output(context, input.document); // keep the limiter in step with the project
    let entry = this.entries.get(input.assetId);
    if (!entry) {
      try {
        entry = {
          source: context.createMediaElementSource(input.video),
          created: [],
          planKey: null,
          clipId: null,
          anchor: null,
          playing: false,
          broken: false,
        };
      } catch {
        return false;
      }
      this.entries.set(input.assetId, entry);
    }
    if (entry.broken) return false;
    const plan = planClipAudio(input.document, input.clip);
    const expected = entry.anchor
      ? entry.anchor.timeline + (context.currentTime - entry.anchor.context)
      : Number.NaN;
    const reanchor =
      input.playing &&
      (!entry.playing ||
        entry.clipId !== input.clip.id ||
        !(Math.abs(input.time - expected) <= DRIFT_SECONDS));
    if (entry.planKey === plan.key && !reanchor && entry.anchor) {
      entry.playing = input.playing;
      return true;
    }
    this.take(entry);
    const anchor = { timeline: input.time, context: context.currentTime };
    try {
      buildAudioChain({
        context,
        source: entry.source,
        destination: this.output(context, input.document),
        document: input.document,
        clip: input.clip,
        plan,
        anchor,
        created: entry.created,
      });
    } catch {
      this.take(entry);
      entry.source.connect(this.output(context, input.document));
      entry.broken = true;
      return false;
    }
    entry.planKey = plan.key;
    entry.clipId = input.clip.id;
    entry.anchor = anchor;
    entry.playing = input.playing;
    return true;
  }

  /** The element stopped contributing (its clip is not under the playhead). */
  idle(assetId: string): void {
    const entry = this.entries.get(assetId);
    if (entry) entry.playing = false;
  }

  /** Whether the graph is carrying audio (an AudioContext exists). */
  get active(): boolean {
    return this.context !== null;
  }

  private take(entry: Entry): void {
    entry.source.disconnect();
    for (const node of entry.created) node.disconnect();
    entry.created = [];
  }

  /** Forget every tapped element (they are about to be discarded); keeps the context. */
  releaseAll(): void {
    for (const entry of this.entries.values()) this.take(entry);
    this.entries.clear();
  }

  dispose(): void {
    this.releaseAll();
    const context = this.context;
    this.context = null;
    this.master = null;
    this.limiterOn = false;
    this.unavailable = true;
    void context?.close().catch(() => undefined);
  }
}
