import type { PluginServerContext } from "@amble/plugin/server";
import { exportVideoSubtitles } from "../../shared/actions";
import { exportSubtitles } from "../../shared/features/subtitles";
import type { VideoEditorService } from "../editor-service";

// Stream E: caption export. server/actions.ts already calls this function.
export function registerTextActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(exportVideoSubtitles, async (input, context) => {
    const { document } = await service.snapshot(input, context);
    return {
      revision: document.revision,
      format: input.format,
      cueCount: document.subtitles?.length ?? 0,
      text: exportSubtitles(document, input.format),
    };
  });
}
