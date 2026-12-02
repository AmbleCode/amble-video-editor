import type { PluginServerContext } from "@amble/plugin/server";
import {
  applyVideoTemplate,
  createVideoProject,
  deleteVideoProject,
  getVideoHistory,
  importVideoDocument,
  jumpVideoHistory,
  listVideoProjects,
  listVideoTemplates,
  openVideoProject,
  renameVideoProject,
} from "../../shared/actions";
import type { VideoEditorService } from "../editor-service";

// Stream F: video projects, templates and history. Handlers stay thin; the rules live in
// the service and the project store.
export function registerProjectActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(listVideoProjects, (input, context) => service.listVideoProjects(input, context));
  server.handle(createVideoProject, (input, context) =>
    service.createVideoProject(input, context, {
      title: input.title,
      templateId: input.templateId,
      activate: input.activate,
    }),
  );
  // The target of open/rename/delete is the named project, not the scope's pin.
  server.handle(openVideoProject, (input, context) =>
    service.openVideoProject(input, context, input.videoProjectId),
  );
  server.handle(renameVideoProject, (input, context) =>
    service.renameVideoProject(input, context, input.videoProjectId, input.title),
  );
  server.handle(deleteVideoProject, (input, context) =>
    service.deleteVideoProject(input, context, input.videoProjectId),
  );
  server.handle(listVideoTemplates, async (input, context) => {
    await service.authorize(input, context);
    return service.listTemplates();
  });
  server.handle(applyVideoTemplate, (input, context) =>
    service.applyTemplate(input, context, input),
  );
  server.handle(getVideoHistory, (input, context) => service.getHistory(input, context));
  server.handle(jumpVideoHistory, (input, context) =>
    service.jumpHistory(input, context, input.expectedRevision, input.steps),
  );
  server.handle(importVideoDocument, (input, context) =>
    service.importVideoDocument(input, context, input),
  );
}
