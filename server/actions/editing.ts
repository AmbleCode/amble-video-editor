import type { PluginServerContext } from "@amble/plugin/server";
import { applyVideoEdit, getVideoEditor, redoVideoEdit, undoVideoEdit } from "../../shared/actions";
import type { VideoEditorService } from "../editor-service";

export function registerEditingActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(getVideoEditor, (input, context) => service.snapshot(input, context));
  server.handle(applyVideoEdit, (input, context) =>
    service.apply(input, context, input.expectedRevision, "agent", input.operation),
  );
  server.handle(undoVideoEdit, (input, context) =>
    service.undo(input, context, input.expectedRevision),
  );
  server.handle(redoVideoEdit, (input, context) =>
    service.redo(input, context, input.expectedRevision),
  );
}
