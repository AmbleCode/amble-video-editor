import type { PluginServerContext } from "@amble/plugin/server";
import { registerVideoEditorActions } from "./server/actions";
import { CaptionModelStore } from "./server/captions-store";
import { createVideoEditorService } from "./server/editor-service";

export default function contribute(server: PluginServerContext) {
  const dataDirectory = server.host?.dataDirectory;
  if (!dataDirectory) throw new Error("VIDEO_EDITOR_STORAGE_UNAVAILABLE");
  const service = createVideoEditorService({ dataDirectory });
  const captions = new CaptionModelStore({
    dataDirectory,
    pluginDirectory: server.host?.pluginDirectory,
  });
  registerVideoEditorActions(server, service, captions);
  return () => {
    void captions.cancel();
    service.dispose();
  };
}
