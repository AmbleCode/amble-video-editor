import type { PluginServerContext } from "@amble/plugin/server";
import {
  appendMediaImport,
  beginMediaImport,
  cancelMediaImport,
  finishMediaImport,
  forgetAsset,
  getAssetThumbnail,
  importWorkspaceMedia,
  readMediaChunk,
  setAssetMetadata,
  setAssetThumbnail,
} from "../../shared/actions";
import type { VideoEditorService } from "../editor-service";

export function registerMediaActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
): void {
  server.handle(importWorkspaceMedia, (input, context) =>
    service.importWorkspaceMedia(input, context, input.expectedRevision, input.path),
  );
  server.handle(beginMediaImport, (input, context) =>
    service.beginMediaImport(input, context, input),
  );
  server.handle(appendMediaImport, (input, context) =>
    service.appendMediaImport(input, context, input.uploadId, input.data),
  );
  server.handle(finishMediaImport, (input, context) =>
    service.finishMediaImport(input, context, {
      uploadId: input.uploadId,
      expectedRevision: input.expectedRevision,
      ...(input.mime !== undefined ? { mime: input.mime } : {}),
      ...(input.duration !== undefined ? { duration: input.duration } : {}),
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
    }),
  );
  server.handle(cancelMediaImport, (input, context) =>
    service.cancelMediaImport(input, context, input.uploadId),
  );
  server.handle(readMediaChunk, (input, context) =>
    service.readMediaChunk(input, context, input.key, input.offset, input.length),
  );
  server.handle(forgetAsset, (input, context) =>
    service.forgetAsset(input, context, input.expectedRevision, input.assetId),
  );
  server.handle(setAssetMetadata, (input, context) =>
    service.setAssetMetadata(input, context, input.expectedRevision, input.assetId, {
      ...(input.duration !== undefined ? { duration: input.duration } : {}),
      ...(input.width !== undefined ? { width: input.width } : {}),
      ...(input.height !== undefined ? { height: input.height } : {}),
    }),
  );
  server.handle(setAssetThumbnail, (input, context) =>
    service.setAssetThumbnail(input, context, input.assetId, input.data),
  );
  server.handle(getAssetThumbnail, (input, context) =>
    service.getAssetThumbnail(input, context, input.assetId),
  );
}
