import { MediaBin } from "../media/bin";
import type { ToolPanelProps } from "../layout/tools";

export function MediaTool({ api }: ToolPanelProps) {
  return <MediaBin api={api} />;
}
