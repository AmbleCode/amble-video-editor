import type { PluginServerContext } from "@amble/plugin/server";
import { buildVideoCapabilities, operationJsonSchema } from "../../shared/capabilities";
import { getVideoCapabilities, getVideoClip } from "../../shared/actions";
import { resolveVisualState } from "../../shared/features/visual-state";
import type { VideoEditorService } from "../editor-service";

export function registerCapabilityActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(getVideoCapabilities, async (input, context) => {
    await service.authorize(input, context);
    const capabilities = buildVideoCapabilities();
    if (input.operation === undefined) return capabilities;
    const operationSchema = operationJsonSchema(input.operation);
    if (!operationSchema) throw new Error("VIDEO_EDITOR_OPERATION_UNKNOWN");
    return { ...capabilities, operationSchema };
  });
  server.handle(getVideoClip, async (input, context) => {
    const snapshot = await service.snapshot(input, context);
    const { document } = snapshot;
    const clip = document.clips.find((candidate) => candidate.id === input.clipId);
    if (!clip) throw new Error("VIDEO_EDITOR_CLIP_NOT_FOUND");
    const track = document.tracks.find((candidate) => candidate.id === clip.trackId);
    if (!track) throw new Error("VIDEO_EDITOR_TRACK_NOT_FOUND");
    const asset =
      clip.kind === "media"
        ? (document.assets.find((candidate) => candidate.id === clip.assetId) ?? null)
        : null;
    return { revision: document.revision, clip, track, asset, visual: resolveVisualState(clip) };
  });
}
