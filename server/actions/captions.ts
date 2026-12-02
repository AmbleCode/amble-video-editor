import type { PluginServerContext } from "@amble/plugin/server";
import {
  cancelCaptionModelDownload,
  deleteCaptionModel,
  getCaptionStatus,
  readCaptionAsset,
  startCaptionModelDownload,
} from "../../shared/actions";
import type { CaptionModelStore } from "../captions-store";
import type { VideoEditorService } from "../editor-service";

export function registerCaptionActions(
  server: Pick<PluginServerContext, "handle">,
  service: VideoEditorService,
  captions: CaptionModelStore,
): void {
  server.handle(getCaptionStatus, async (input, context) => {
    await service.authorize(input, context);
    return captions.status();
  });
  server.handle(startCaptionModelDownload, async (input, context) => {
    await service.authorize(input, context);
    return captions.start();
  });
  server.handle(cancelCaptionModelDownload, async (input, context) => {
    await service.authorize(input, context);
    return captions.cancel();
  });
  server.handle(deleteCaptionModel, async (input, context) => {
    await service.authorize(input, context);
    return captions.delete();
  });
  server.handle(readCaptionAsset, async (input, context) => {
    await service.authorize(input, context);
    return captions.readChunk(input.kind, input.name, input.offset, input.length);
  });
}
