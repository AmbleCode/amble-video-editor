import {
  bytesToBase64,
  seekVideo,
  waitFor,
  type BrowserWindow,
  type DomBlob,
  type DomImage,
  type DomVideo,
} from "../dom";

// Small preview images for the media bin: a video is sought to an early frame, an image is
// drawn directly, both onto a small canvas and saved as PNG. The result is stored next to
// the asset on the host (set_asset_thumbnail) so it is made once.

export const THUMBNAIL_BOX = { width: 160, height: 90 } as const;
/** The host refuses thumbnails above this many encoded bytes. */
export const THUMBNAIL_MAX_BYTES = 96 * 1024;
/** Assets above this are not downloaded just to draw a preview. */
export const THUMBNAIL_MAX_SOURCE_BYTES = 200 * 1024 * 1024;

/** Largest rectangle with the source's aspect that fits the box, centred. */
export function containRect(
  sourceWidth: number,
  sourceHeight: number,
  boxWidth: number,
  boxHeight: number,
): { x: number; y: number; width: number; height: number } {
  if (sourceWidth <= 0 || sourceHeight <= 0)
    return { x: 0, y: 0, width: boxWidth, height: boxHeight };
  const scale = Math.min(boxWidth / sourceWidth, boxHeight / sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  return {
    x: Math.round((boxWidth - width) / 2),
    y: Math.round((boxHeight - height) / 2),
    width,
    height,
  };
}

/** Where in a clip of `duration` seconds to take the preview frame. */
export function thumbnailTime(duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return Math.min(1, duration * 0.1);
}

export interface ThumbnailSource {
  url: string;
  kind: "video" | "image";
}

/** Returns base64 PNG (no `data:` prefix), or null when the media cannot be drawn. */
export async function makeThumbnail(
  browser: BrowserWindow,
  source: ThumbnailSource,
): Promise<string | null> {
  let video: DomVideo | null = null;
  try {
    let width = 0;
    let height = 0;
    let drawable: DomVideo | DomImage;
    if (source.kind === "image") {
      const image = new browser.Image();
      image.src = source.url;
      await new Promise<void>((resolve, reject) => {
        image.addEventListener("load", () => resolve());
        image.addEventListener("error", () => reject(new Error("VIDEO_EDITOR_MEDIA_FAILED")));
      });
      width = image.naturalWidth;
      height = image.naturalHeight;
      drawable = image;
    } else {
      video = browser.document.createElement("video");
      video.muted = true;
      video.preload = "auto";
      video.playsInline = true;
      video.src = source.url;
      await waitFor(video, "loadeddata", 10_000);
      await seekVideo(video, thumbnailTime(video.duration), 4_000).catch(() => undefined);
      width = video.videoWidth;
      height = video.videoHeight;
      drawable = video;
    }
    if (width <= 0 || height <= 0) return null;
    for (const scale of [1, 0.75, 0.5]) {
      const boxWidth = Math.round(THUMBNAIL_BOX.width * scale);
      const boxHeight = Math.round(THUMBNAIL_BOX.height * scale);
      const canvas = browser.document.createElement("canvas");
      canvas.width = boxWidth;
      canvas.height = boxHeight;
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.fillStyle = "#000000";
      context.fillRect(0, 0, boxWidth, boxHeight);
      const fit = containRect(width, height, boxWidth, boxHeight);
      context.drawImage(drawable, fit.x, fit.y, fit.width, fit.height);
      const blob = await new Promise<DomBlob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      canvas.remove();
      if (!blob) return null;
      if (blob.size <= THUMBNAIL_MAX_BYTES) {
        return bytesToBase64(new Uint8Array(await blob.arrayBuffer()), browser);
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    video?.remove();
  }
}

export function pngDataUrl(base64: string): string {
  return `data:image/png;base64,${base64}`;
}
