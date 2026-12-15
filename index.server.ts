import type { PluginServerContext } from "@amble/plugin/server";
import { registerVideoEditorActions } from "./server/actions";
import { CaptionModelStore } from "./server/captions-store";
import { createVideoEditorService } from "./server/editor-service";
import { importedProjectId, registerEditorActions } from "./server/actions/editor";
import { EditorCalls } from "./server/editor-calls";
import { EditorProjectStore } from "./server/editor-project-store";

export default function contribute(server: PluginServerContext) {
  const dataDirectory = server.host?.dataDirectory;
  if (!dataDirectory) throw new Error("VIDEO_EDITOR_STORAGE_UNAVAILABLE");
  const editorProjects = new EditorProjectStore({ root: dataDirectory });
  const editorCalls = new EditorCalls();
  const service = createVideoEditorService({
    dataDirectory,
    // Once the framed editor has a video project, the earlier copy of it stays as it was.
    frozen: async (scope, videoId) =>
      editorCalls.isOpen(scope) ||
      Object.hasOwn((await editorProjects.read(scope)).projects, importedProjectId(videoId)),
  });
  const captions = new CaptionModelStore({
    dataDirectory,
    pluginDirectory: server.host?.pluginDirectory,
  });
  registerVideoEditorActions(server, service, captions);
  registerEditorActions(server, {
    service,
    store: editorProjects,
    media: service.mediaStore,
    calls: editorCalls,
  });
  return () => {
    void captions.cancel();
    service.dispose();
  };
}
