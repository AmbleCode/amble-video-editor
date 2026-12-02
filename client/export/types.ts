import type { ExportJobView } from "../../shared/editor";

/** What the export dialog asks the server to queue. Every field is optional. */
export interface ExportRequest {
  preset?: string;
  width?: number;
  height?: number;
  fps?: number;
  videoBitrate?: number;
  audioBitrate?: number;
  range?: { in: number; out: number };
}

/** The request that would reproduce a stored job (for "Export again"). */
export function requestFromJob(job: ExportJobView): ExportRequest {
  return {
    ...(job.preset ? { preset: job.preset } : {}),
    ...(job.width !== undefined && job.height !== undefined
      ? { width: job.width, height: job.height }
      : {}),
    fps: job.fps,
    ...(job.videoBitrate !== undefined ? { videoBitrate: job.videoBitrate } : {}),
    ...(job.audioBitrate !== undefined ? { audioBitrate: job.audioBitrate } : {}),
    ...(job.range ? { range: job.range } : {}),
  };
}
