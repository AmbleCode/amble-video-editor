import type { PluginClientContext } from "@amble/plugin/client";
import { VideoEditorPanel } from "./client/panel";

export default function contribute(client: PluginClientContext) {
  client.addWorkspacePanel({
    id: "video-editor",
    title: "Video editor",
    icon: "Clapperboard",
    context: "workspace",
    locations: ["workspace", "explorer"],
    Component: VideoEditorPanel,
  });
  client.addCommandCenterItem({
    id: "open-video-editor",
    title: "Open video editor",
    keywords: ["video", "timeline", "export", "media"],
    icon: "Clapperboard",
    context: "workspace",
    onSelect({ openPanel }) {
      openPanel("video-editor");
    },
  });
  return () => {};
}
