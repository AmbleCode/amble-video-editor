import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { editorDocumentSchema, exportJobSchema, exportJobStatusSchema } from "../editor";
import { exportOptionFields } from "../export-options";
import { scopeSchema } from "./scope";

export const startVideoExport = defineRpc({
  name: "start_video_export",
  input: scopeSchema
    .extend({
      expectedRevision: z.number().int().min(1),
      fps: z.number().int().min(1).max(60).optional(),
      format: z.enum(["webm", "mp4"]).default("webm"),
      // Stream F: optional presets and options. Absent means the original behaviour (the
      // project's size, 30 fps, default bitrates, the whole project).
      ...exportOptionFields,
    })
    .strict(),
  output: z
    .strictObject({
      job: exportJobSchema,
      message: z.string().max(300),
    })
    .strict(),
  agent: {
    title: "Start a video export",
    description:
      "Queue a render of the current video revision. Optional: preset (project, youtube-1080p, youtube-4k, vertical-9x16, square-1x1, web-720p, draft-360p), width and height together, fps, videoBitrate and audioBitrate in bits per second, and range {in, out} in seconds to export only part of the project. Without options it renders the whole project at its own size and 30 fps. Rendering runs in the open main-panel editor; without an open panel the job stays queued. Poll get_video_export before retrying.",
  },
});

export const getVideoExport = defineRpc({
  name: "get_video_export",
  input: scopeSchema
    .extend({
      jobId: z.string().min(1).max(64),
    })
    .strict(),
  output: z
    .strictObject({
      job: exportJobSchema.extend({ status: exportJobStatusSchema }).strict(),
    })
    .strict(),
  agent: {
    title: "Check a video export",
    description:
      "Read one export job. queued means no editor has claimed it, rendering means the panel is working, unknown means the renderer stopped reporting. Inspect before retrying an uncertain export.",
  },
});

export const cancelVideoExport = defineRpc({
  name: "cancel_video_export",
  input: scopeSchema
    .extend({
      jobId: z.string().min(1).max(64),
    })
    .strict(),
  output: z
    .strictObject({
      job: exportJobSchema.extend({ status: exportJobStatusSchema }).strict(),
    })
    .strict(),
  agent: {
    title: "Cancel a video export",
    description:
      "Cancel a queued, rendering or unknown export job in this workspace. Completed output is retained. Inspect the job afterwards.",
  },
});

export const claimVideoExport = defineRpc({
  name: "claim_video_export",
  input: scopeSchema
    .extend({
      jobId: z.string().min(1).max(64),
      rendererId: z.string().min(8).max(64),
    })
    .strict(),
  output: z
    .strictObject({
      job: exportJobSchema.extend({ status: exportJobStatusSchema }).strict(),
      document: editorDocumentSchema,
    })
    .strict(),
});

export const heartbeatVideoExport = defineRpc({
  name: "heartbeat_video_export",
  input: scopeSchema
    .extend({
      jobId: z.string().min(1).max(64),
      rendererId: z.string().min(8).max(64),
      progress: z.number().min(0).max(1),
    })
    .strict(),
  output: z
    .strictObject({
      job: exportJobSchema.extend({ status: exportJobStatusSchema }).strict(),
    })
    .strict(),
});

export const beginExportUpload = defineRpc({
  name: "begin_export_upload",
  input: scopeSchema
    .extend({
      jobId: z.string().min(1).max(64),
      rendererId: z.string().min(8).max(64),
      name: z.string().min(1).max(200),
      mime: z.string().min(3).max(100),
      bytes: z
        .number()
        .int()
        .min(1)
        .max(1024 * 1024 * 1024),
      duration: z.number().min(0.02).max(3_600),
    })
    .strict(),
  output: z
    .strictObject({
      uploadId: z.string().min(1).max(64),
    })
    .strict(),
});

export const appendExportChunk = defineRpc({
  name: "append_export_chunk",
  input: scopeSchema
    .extend({
      uploadId: z.string().min(1).max(64),
      data: z.string().min(1).max(1_500_000),
    })
    .strict(),
  output: z
    .strictObject({
      received: z.number().int().min(0),
    })
    .strict(),
});

export const finishExportUpload = defineRpc({
  name: "finish_export_upload",
  input: scopeSchema
    .extend({
      uploadId: z.string().min(1).max(64),
      rendererId: z.string().min(8).max(64),
    })
    .strict(),
  output: z
    .strictObject({
      job: exportJobSchema.extend({ status: exportJobStatusSchema }).strict(),
    })
    .strict(),
});

export const failVideoExport = defineRpc({
  name: "fail_video_export",
  input: scopeSchema
    .extend({
      jobId: z.string().min(1).max(64),
      rendererId: z.string().min(8).max(64),
      error: z.string().min(1).max(200),
    })
    .strict(),
  output: z
    .strictObject({
      job: exportJobSchema.extend({ status: exportJobStatusSchema }).strict(),
    })
    .strict(),
});
