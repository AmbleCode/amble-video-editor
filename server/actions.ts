import type { PluginServerContext } from "@amble/plugin/server";
import type { CaptionModelStore } from "./captions-store";
import type { VideoEditorService } from "./editor-service";
import { registerCaptionActions } from "./actions/captions";
import { registerAnimationActions } from "./actions/animation";
import { registerAudioActions } from "./actions/audio";
import { registerCapabilityActions } from "./actions/capabilities";
import { registerClipsActions } from "./actions/clips";
import { registerEditingActions } from "./actions/editing";
import { registerExportActions } from "./actions/export";
import { registerMediaActions } from "./actions/media";
import { registerProjectActions } from "./actions/project";
import { registerTextActions } from "./actions/text";
import { registerTimelineActions } from "./actions/timeline";
import { registerVisualActions } from "./actions/visual";

// Aggregator: every handler lives in server/actions/<feature>.ts. Streams edit their
// own file and never this one (each register function is already called below).
export function registerVideoEditorActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
  captions?: CaptionModelStore,
): void {
  registerEditingActions(server, service);
  registerMediaActions(server, service);
  registerExportActions(server, service);
  registerCapabilityActions(server, service);
  registerTimelineActions(server, service);
  registerClipsActions(server, service);
  registerVisualActions(server, service);
  registerAnimationActions(server, service);
  registerAudioActions(server, service);
  registerTextActions(server, service);
  registerProjectActions(server, service);
  if (captions) registerCaptionActions(server, service, captions);
}
