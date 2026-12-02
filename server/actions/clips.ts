import type { PluginServerContext } from "@amble/plugin/server";
import { listVideoClips } from "../../shared/actions";
import type { EditorDocument, VideoClip } from "../../shared/editor";
import type { VideoEditorService } from "../editor-service";

function clipLabel(assets: EditorDocument["assets"], clip: VideoClip): string {
  if (clip.kind === "title") return clip.title.text;
  if (clip.kind === "shape") return `Shape ${clip.shape.type}`;
  if (clip.kind === "adjustment") return "Adjustment layer";
  return assets.find((asset) => asset.id === clip.assetId)?.name ?? "Media";
}

// Handlers for the contracts declared in shared/actions/clips.ts. server/actions.ts already
// calls this function. Reads only: edits go through apply_video_edit.
export function registerClipsActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(listVideoClips, async (input, context) => {
    const { document } = await service.snapshot(input, context);
    const trackOrder = new Map(document.tracks.map((track, index) => [track.id, index]));
    const matching = document.clips
      .filter((clip) => input.trackId === undefined || clip.trackId === input.trackId)
      .filter((clip) => input.kind === undefined || clip.kind === input.kind)
      .filter(
        (clip) =>
          (input.from === undefined || clip.start + clip.duration > input.from) &&
          (input.to === undefined || clip.start < input.to),
      )
      .sort(
        (left, right) =>
          (trackOrder.get(left.trackId) ?? 0) - (trackOrder.get(right.trackId) ?? 0) ||
          left.start - right.start,
      );
    return {
      revision: document.revision,
      total: matching.length,
      clips: matching.slice(0, input.limit ?? 200).map((clip) => ({
        id: clip.id,
        kind: clip.kind,
        trackId: clip.trackId,
        start: clip.start,
        end: Math.round((clip.start + clip.duration) * 1000) / 1000,
        duration: clip.duration,
        label: clipLabel(document.assets, clip),
      })),
      tracks: document.tracks.map((track) => ({
        id: track.id,
        kind: track.kind,
        name: track.name,
        muted: track.muted,
        hidden: track.hidden,
        locked: track.locked === true,
        solo: track.solo === true,
      })),
    };
  });
}
