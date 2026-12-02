import type { PluginServerContext } from "@amble/plugin/server";
import { listVideoLooks, videoLooksResult } from "../../shared/actions/visual";
import type { VideoEditorService } from "../editor-service";

// Stream C1 owns this file. server/actions.ts already calls this function.
export function registerVisualActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(listVideoLooks, async (input, context) => {
    await service.authorize(input, context);
    return videoLooksResult();
  });
}
