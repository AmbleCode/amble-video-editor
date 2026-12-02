import type { PluginServerContext } from "@amble/plugin/server";
import {
  appendExportChunk,
  beginExportUpload,
  cancelVideoExport,
  claimVideoExport,
  failVideoExport,
  finishExportUpload,
  getVideoExport,
  heartbeatVideoExport,
  startVideoExport,
} from "../../shared/actions";
import type { VideoEditorService } from "../editor-service";

export function registerExportActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(startVideoExport, (input, context) => service.startExport(input, context, input));
  server.handle(getVideoExport, (input, context) => service.getExport(input, context, input.jobId));
  server.handle(cancelVideoExport, (input, context) =>
    service.cancelExport(input, context, input.jobId),
  );
  server.handle(claimVideoExport, (input, context) =>
    service.claimExport(input, context, input.jobId, input.rendererId),
  );
  server.handle(heartbeatVideoExport, (input, context) =>
    service.heartbeatExport(input, context, input.jobId, input.rendererId, input.progress),
  );
  server.handle(beginExportUpload, (input, context) =>
    service.beginExportUpload(input, context, input),
  );
  server.handle(appendExportChunk, (input, context) =>
    service.appendExportChunk(input, context, input.uploadId, input.data),
  );
  server.handle(finishExportUpload, (input, context) =>
    service.finishExportUpload(input, context, input.uploadId, input.rendererId),
  );
  server.handle(failVideoExport, (input, context) =>
    service.failExport(input, context, input.jobId, input.rendererId, input.error),
  );
}
