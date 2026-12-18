import {
  type EditorDocument,
  type MediaClip,
  type VideoAsset,
  type VideoClip,
} from "../shared/editor";
import { isTrackAudible, isTrackVisible } from "../shared/features/track-utils";
import {
  clampSourceTime,
  clipPlaybackRate,
  clipSourceTime,
  isReversed,
} from "../shared/features/speed";
import { transitionTailFor, type TransitionTail } from "../shared/features/transition";
import { buildAudioChain } from "./audio/graph";
import { PreviewAudio, type PreviewAudioMode } from "./audio/preview";
import {
  CLIP_STAGES,
  FRAME_STAGES,
  createFrameState,
  runClipStages,
  type RenderStageInput,
} from "./render";
import {
  browserWindow,
  seekVideo,
  waitFor,
  type BrowserWindow,
  type DomAudioContext,
  type DomAudioNode,
  type DomCanvas,
  type DomCanvasContext,
  type DomImage,
  type DomVideo,
} from "./dom";

interface Source {
  asset: VideoAsset;
  url: string;
  video: DomVideo | null;
  image: DomImage | null;
  width: number;
  height: number;
}

interface ActiveClip {
  clip: VideoClip;
  trackOrder: number;
  hidden: boolean;
  trackMuted: boolean;
  /** Set when this is the outgoing clip of a cut, drawn past its end (stream C2). */
  tail?: TransitionTail;
}

/**
 * Active clips plus, for every incoming clip inside a transition, the outgoing clip of the
 * cut placed just before it (it keeps playing past its end; see shared/features/transition.ts).
 */
function activeClips(document: EditorDocument, time: number): ActiveClip[] {
  const base = activeClipsOnly(document, time);
  const result: ActiveClip[] = [];
  const tailIds = new Set<string>();
  for (const entry of base) {
    const tail = transitionTailFor(document, entry.clip, time);
    if (tail) {
      tailIds.add(tail.outgoing.id);
      result.push({ ...entry, clip: tail.outgoing, tail });
    }
    result.push(entry);
  }
  if (tailIds.size === 0) return result;
  return result.filter((entry) => entry.tail !== undefined || !tailIds.has(entry.clip.id));
}

/**
 * The key of the media element a clip draws from. Normally the asset id. A tail whose source
 * time differs from the clip playing the same asset gets its own element (`id#tail`), because
 * one element can only show one moment; a split clip's tail shares the element.
 */
function sourceKeyFor(entry: ActiveClip, all: readonly ActiveClip[], time: number): string {
  const clip = entry.clip;
  if (clip.kind !== "media") return "";
  if (!entry.tail) return clip.assetId;
  const mine = clipSourceTime(clip, time - clip.start);
  for (const other of all) {
    const candidate = other.clip;
    if (
      other === entry ||
      other.tail ||
      candidate.kind !== "media" ||
      candidate.assetId !== clip.assetId
    )
      continue;
    if (
      clipPlaybackRate(candidate) === clipPlaybackRate(clip) &&
      isReversed(candidate) === isReversed(clip) &&
      Math.abs(clipSourceTime(candidate, time - candidate.start) - mine) < 0.05
    )
      return clip.assetId;
  }
  return `${clip.assetId}#tail`;
}

function activeClipsOnly(document: EditorDocument, time: number): ActiveClip[] {
  const tracks = new Map(document.tracks.map((track, index) => [track.id, { track, index }]));
  return document.clips
    .filter((clip) => time >= clip.start - 0.001 && time < clip.start + clip.duration - 0.001)
    .map((clip) => {
      const entry = tracks.get(clip.trackId);
      // Hidden tracks and (while any track is soloed) non-soloed tracks drop out of both
      // the picture and the sound; a muted track only loses its sound. See track-utils.ts.
      return {
        clip,
        trackOrder: entry?.index ?? 0,
        hidden: entry ? !isTrackVisible(document.tracks, entry.track) : false,
        trackMuted: entry ? !isTrackAudible(document.tracks, entry.track) : false,
      };
    })
    .filter((entry) => !entry.hidden)
    .sort((left, right) => left.trackOrder - right.trackOrder);
}

export class CompositionEngine {
  private sources = new Map<string, Promise<Source>>();
  private connected = new Map<string, DomAudioNode>();
  private scratchPool: DomCanvas | null = null;
  private readonly browser: BrowserWindow;
  private document: EditorDocument;
  private readonly resolveUrl: (asset: VideoAsset) => Promise<string>;
  private assetSignature: string;
  private autoplayMuted = false;
  /** Preview audio graph (stream D). Mode "preview" drives it; export switches it off. */
  private readonly previewAudio: PreviewAudio;
  private audioMode: PreviewAudioMode = "preview";

  constructor(input: {
    document: EditorDocument;
    resolveUrl: (asset: VideoAsset) => Promise<string>;
    browser?: BrowserWindow;
  }) {
    const browser = input.browser ?? browserWindow();
    if (!browser) throw new Error("VIDEO_EDITOR_WEB_ONLY");
    this.browser = browser;
    this.document = input.document;
    this.resolveUrl = input.resolveUrl;
    this.assetSignature = this.signature(input.document);
    this.previewAudio = new PreviewAudio(browser);
  }

  /**
   * Who produces sound. "preview" (default): the Web Audio graph in client/audio/preview.ts.
   * "captured": the old real-time capture via connectAudio. "silent": elements stay muted
   * (the export mixes audio offline). Exports must call this before they start playback.
   */
  setAudioMode(mode: PreviewAudioMode): void {
    this.audioMode = mode;
    if (mode !== "preview") this.previewAudio.releaseAll();
  }

  private signature(document: EditorDocument): string {
    return JSON.stringify(
      document.assets.map((asset) => [
        asset.id,
        asset.source.kind === "store" ? asset.source.key : asset.source.path,
        asset.missing,
      ]),
    );
  }

  setDocument(document: EditorDocument): void {
    const next = this.signature(document);
    if (next !== this.assetSignature) {
      this.disposeSources();
      this.assetSignature = next;
    }
    this.document = document;
  }

  private disposeSources(): void {
    for (const source of this.sources.values()) {
      void source.then((entry) => this.release(entry)).catch(() => undefined);
    }
    this.sources.clear();
    this.connected.clear();
    this.previewAudio.releaseAll();
  }

  private release(source: Source): void {
    source.video?.pause();
    source.video?.remove();
  }

  private async createSource(asset: VideoAsset): Promise<Source> {
    const url = await this.resolveUrl(asset);
    if (asset.kind === "image") {
      const image = new this.browser.Image();
      image.src = url;
      await new Promise<void>((resolve, reject) => {
        image.addEventListener("load", () => resolve());
        image.addEventListener("error", () => reject(new Error("VIDEO_EDITOR_MEDIA_FAILED")));
      });
      return {
        asset,
        url,
        video: null,
        image,
        width: image.naturalWidth,
        height: image.naturalHeight,
      };
    }
    const video = this.browser.document.createElement("video");
    video.preload = "auto";
    video.playsInline = true;
    video.muted = asset.kind !== "video";
    video.loop = false;
    video.src = url;
    await waitFor(video, "loadedmetadata", 15_000);
    // Metadata alone has no picture: drawing then leaves the preview black until a later
    // seek. A file with no decodable frame still loads and draws nothing.
    if (video.readyState < 2) await waitFor(video, "loadeddata", 15_000).catch(() => undefined);
    return {
      asset,
      url,
      video,
      image: null,
      width: video.videoWidth || 1920,
      height: video.videoHeight || 1080,
    };
  }

  /** `key` is an asset id, or `<asset id>#tail` for a transition tail's own element. */
  private source(key: string): Promise<Source> {
    let pending = this.sources.get(key);
    if (pending) return pending;
    const assetId = key.split("#")[0]!;
    const asset = this.document.assets.find((candidate) => candidate.id === assetId);
    if (!asset) return Promise.reject(new Error("VIDEO_EDITOR_ASSET_NOT_FOUND"));
    pending = this.createSource(asset);
    this.sources.set(key, pending);
    void pending.catch(() => {
      if (this.sources.get(key) === pending) this.sources.delete(key);
      return undefined;
    });
    return pending;
  }

  async prepare(): Promise<void> {
    const used = new Set(
      this.document.clips
        .filter((clip): clip is MediaClip => clip.kind === "media")
        .map((clip) => clip.assetId),
    );
    await Promise.all([...used].map((assetId) => this.source(assetId)));
  }

  private trackFor(clip: VideoClip): { muted: boolean; hidden: boolean } {
    const track = this.document.tracks.find((candidate) => candidate.id === clip.trackId);
    return { muted: track?.muted ?? false, hidden: track?.hidden ?? false };
  }

  async syncPlayback(time: number, playing: boolean): Promise<void> {
    const active = activeClips(this.document, time);
    const activeVideos = new Map<string, { clip: MediaClip; muted: boolean; time: number }>();
    // Regular clips claim their element first; a transition tail then takes the shared
    // element only when it shows the same moment, else its own (see sourceKeyFor).
    for (const wantTail of [false, true]) {
      for (const entry of active) {
        const clip = entry.clip;
        if (clip.kind !== "media" || (entry.tail !== undefined) !== wantTail) continue;
        const asset = this.document.assets.find((candidate) => candidate.id === clip.assetId);
        if (!asset || (asset.kind !== "video" && asset.kind !== "audio")) continue;
        const key = sourceKeyFor(entry, active, time);
        if (!activeVideos.has(key)) {
          const track = this.trackFor(clip);
          activeVideos.set(key, {
            clip,
            // A tail is the outgoing picture only, and a reversed clip cannot play its
            // sound backwards through a media element, so both are silent.
            muted:
              entry.tail !== undefined ||
              isReversed(clip) ||
              entry.trackMuted ||
              clip.muted ||
              track.muted,
            time: time - clip.start,
          });
        }
      }
    }
    // Elements are created here, not in render, so they are already seeked (and playing) on
    // the first frame: of a reopened panel as much as of a transition tail.
    await Promise.all(
      [...activeVideos.keys()].map((key) => this.source(key).catch(() => undefined)),
    );
    const loaded = await Promise.all(
      [...this.sources.entries()].map(async ([assetId, pending]) => {
        try {
          return [assetId, await pending] as const;
        } catch {
          return null;
        }
      }),
    );
    for (const entry of loaded) {
      if (!entry) continue;
      const [assetId, source] = entry;
      const video = source.video;
      if (!video) continue;
      const activeEntry = activeVideos.get(assetId);
      if (!activeEntry) {
        if (!video.paused) video.pause();
        this.previewAudio.idle(assetId);
        continue;
      }
      video.muted = activeEntry.muted || this.autoplayMuted || this.audioMode === "silent";
      // Volume above 1 cannot be set on the element: the audio graph carries clip gain,
      // fades and effects. Without it (export capture, no AudioContext) the element does it.
      const graphAudio =
        this.audioMode === "preview" &&
        this.previewAudio.activate({
          assetId,
          video,
          clip: activeEntry.clip,
          document: this.document,
          time,
          playing,
        });
      video.volume = graphAudio ? 1 : Math.max(0, Math.min(1, activeEntry.clip.volume));
      // Speed and reverse: one time map (shared/features/speed.ts) for preview and export.
      const desired = clampSourceTime(
        clipSourceTime(activeEntry.clip, activeEntry.time),
        Number.isFinite(video.duration) ? video.duration : null,
      );
      const rate = clipPlaybackRate(activeEntry.clip);
      if (video.playbackRate !== undefined && video.playbackRate !== rate)
        video.playbackRate = rate;
      if (video.preservesPitch === false) video.preservesPitch = true;
      if (!playing || isReversed(activeEntry.clip)) {
        // Paused scrubbing, and reverse playback, which seeks to every frame because a media
        // element cannot play backwards.
        if (!video.paused) video.pause();
        try {
          await seekVideo(video, desired);
        } catch (error) {
          if (!playing) throw error;
        }
        continue;
      }
      if (video.paused || Math.abs(video.currentTime - desired) > 0.45) {
        video.currentTime = Math.max(0, Math.min(video.duration || desired, desired));
        await video.play().catch(() => {
          this.autoplayMuted = true;
          video.muted = true;
          void video.play().catch(() => undefined);
          return undefined;
        });
      }
    }
  }

  async render(
    context: DomCanvasContext,
    time: number,
    width: number,
    height: number,
    playing: boolean,
  ): Promise<void> {
    context.fillStyle = this.document.background;
    context.globalAlpha = 1;
    context.fillRect(0, 0, width, height);
    const entries = activeClips(this.document, time);
    for (const entry of entries) {
      const clip = entry.clip;
      let asset: VideoAsset | null = null;
      let source: Source | null = null;
      if (clip.kind === "media") {
        asset = this.document.assets.find((candidate) => candidate.id === clip.assetId) ?? null;
        if (!asset) continue;
        try {
          source = await this.source(sourceKeyFor(entry, entries, time));
        } catch {
          continue;
        }
        // Audio assets keep their Source (syncPlayback drives it) but draw nothing.
        if (asset.kind === "audio") continue;
      }
      const video = source?.video ?? null;
      const sourceWidth = source?.width ?? 0;
      const sourceHeight = source?.height ?? 0;
      const input: RenderStageInput = {
        ctx: context,
        clip,
        document: this.document,
        frameTime: time,
        element: video ?? source?.image ?? null,
        asset,
        sourceWidth,
        sourceHeight,
        canvasWidth: width,
        canvasHeight: height,
        playing,
        ...(entry.tail ? { tail: { spec: entry.tail.spec, duration: entry.tail.duration } } : {}),
        state: createFrameState({
          clip,
          frameTime: time,
          canvasWidth: width,
          canvasHeight: height,
          sourceWidth,
          sourceHeight,
        }),
        seek: async (sourceTime) => {
          if (!video) return false;
          try {
            await seekVideo(video, sourceTime);
            return true;
          } catch {
            return false;
          }
        },
        scratch: (w, h) => this.scratchCanvas(w, h),
      };
      await runClipStages(CLIP_STAGES, input);
    }
    for (const stage of FRAME_STAGES) {
      await stage.run({
        ctx: context,
        document: this.document,
        frameTime: time,
        canvasWidth: width,
        canvasHeight: height,
      });
    }
  }

  private scratchCanvas(width: number, height: number): DomCanvas {
    let canvas = this.scratchPool;
    if (!canvas) {
      canvas = this.browser.document.createElement("canvas");
      this.scratchPool = canvas;
    }
    if (canvas.width < width) canvas.width = width;
    if (canvas.height < height) canvas.height = height;
    return canvas;
  }

  connectAudio(context: DomAudioContext, destination: DomAudioNode): void {
    for (const [assetId, pending] of this.sources) {
      if (assetId.includes("#") || this.connected.has(assetId)) continue;
      void pending.then((source) => {
        if (!source.video || this.connected.has(assetId)) return undefined;
        const node = context.createMediaElementSource(source.video);
        buildAudioChain({
          context,
          source: node,
          destination,
          document: this.document,
          assetId,
          options: { captured: true },
        });
        this.connected.set(assetId, node);
        return undefined;
      });
    }
  }

  pause(): void {
    for (const pending of this.sources.values()) {
      void pending.then((source) => source.video?.pause()).catch(() => undefined);
    }
  }

  dispose(): void {
    this.disposeSources();
    this.previewAudio.dispose();
    this.scratchPool?.remove();
    this.scratchPool = null;
  }
}
