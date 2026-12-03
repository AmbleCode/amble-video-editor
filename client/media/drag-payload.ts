import type { VideoAsset } from "../../shared/editor";

/** MIME type carried by a media bin item while it is dragged. The timeline reads it on drop. */
export const ASSET_DRAG_MIME = "application/x-amble-video-asset";

export interface AssetDragPayload {
  v: 1;
  assetId: string;
  kind: VideoAsset["kind"];
  name: string;
  /** Source length in seconds, null for images and unknown. */
  duration: number | null;
}

/** The string a drag source stores under ASSET_DRAG_MIME. */
export function dragPayload(asset: VideoAsset): string {
  const payload: AssetDragPayload = {
    v: 1,
    assetId: asset.id,
    kind: asset.kind,
    name: asset.name,
    duration: asset.duration,
  };
  return JSON.stringify(payload);
}

/** Parses a dropped payload; null for anything that is not one of ours. */
export function parseDragPayload(text: string | null): AssetDragPayload | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<AssetDragPayload>;
    if (
      value.v !== 1 ||
      typeof value.assetId !== "string" ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(value.assetId) ||
      (value.kind !== "video" && value.kind !== "audio" && value.kind !== "image") ||
      typeof value.name !== "string"
    )
      return null;
    return {
      v: 1,
      assetId: value.assetId,
      kind: value.kind,
      name: value.name.slice(0, 200),
      duration:
        typeof value.duration === "number" && Number.isFinite(value.duration)
          ? value.duration
          : null,
    };
  } catch {
    return null;
  }
}
