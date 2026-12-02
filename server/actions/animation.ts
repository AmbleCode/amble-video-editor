import type { PluginServerContext } from "@amble/plugin/server";
import type { VideoEditorService } from "../editor-service";

// Owner: see PARALLEL-WORK.md. Register handlers for the contracts declared in
// shared/actions/animation.ts here. server/actions.ts already calls this function.
export function registerAnimationActions(
  _server: Pick<PluginServerContext, "handle">,
  _service: VideoEditorService,
): void {}
