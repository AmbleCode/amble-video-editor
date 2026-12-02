import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { editorSnapshotSchema, videoAssetSchema } from "../editor";
import { scopeSchema } from "./scope";

export const importWorkspaceMedia = defineRpc({
  name: "import_workspace_media",
  input: scopeSchema
    .extend({
      path: z.string().min(1).max(4096),
      expectedRevision: z.number().int().min(1),
    })
    .strict(),
  output: z
    .strictObject({
      snapshot: editorSnapshotSchema,
      asset: videoAssetSchema,
    })
    .strict(),
  agent: {
    title: "Import media from the workspace",
    description:
      "Copy an existing workspace video, audio or image file into the shared video-editor media bin. The file must be inside this workspace and no larger than the host's bounded read limit. Import does not change the original file.",
  },
});

export const beginMediaImport = defineRpc({
  name: "begin_media_import",
  input: scopeSchema
    .extend({
      name: z.string().min(1).max(200),
      mime: z.string().min(3).max(100),
      bytes: z
        .number()
        .int()
        .min(1)
        .max(512 * 1024 * 1024),
      assetId: z.string().min(1).max(64).optional(),
    })
    .strict(),
  output: z
    .strictObject({
      uploadId: z.string().min(1).max(64),
      offset: z.number().int().min(0),
    })
    .strict(),
});

export const appendMediaImport = defineRpc({
  name: "append_media_import",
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

export const finishMediaImport = defineRpc({
  name: "finish_media_import",
  input: scopeSchema
    .extend({
      uploadId: z.string().min(1).max(64),
      mime: z.string().min(3).max(100).optional(),
      duration: z.number().min(0).max(3_600).nullable().optional(),
      width: z.number().int().min(1).max(16_384).nullable().optional(),
      height: z.number().int().min(1).max(16_384).nullable().optional(),
      expectedRevision: z.number().int().min(1),
    })
    .strict(),
  output: z
    .strictObject({
      snapshot: editorSnapshotSchema,
      asset: videoAssetSchema,
    })
    .strict(),
});

export const cancelMediaImport = defineRpc({
  name: "cancel_media_import",
  input: scopeSchema
    .extend({
      uploadId: z.string().min(1).max(64),
    })
    .strict(),
  output: z.strictObject({ cancelled: z.boolean() }).strict(),
});

export const readMediaChunk = defineRpc({
  name: "read_media_chunk",
  input: scopeSchema
    .extend({
      key: z.string().min(1).max(300),
      offset: z
        .number()
        .int()
        .min(0)
        .max(1024 * 1024 * 1024),
      length: z
        .number()
        .int()
        .min(1)
        .max(1024 * 1024),
    })
    .strict(),
  output: z
    .strictObject({
      data: z.string(),
      offset: z.number().int().min(0),
      length: z.number().int().min(0),
      eof: z.boolean(),
    })
    .strict(),
});

export const forgetAsset = defineRpc({
  name: "forget_asset",
  input: scopeSchema
    .extend({
      assetId: z.string().min(1).max(64),
      expectedRevision: z.number().int().min(1),
    })
    .strict(),
  output: editorSnapshotSchema,
});

// Stream F: small PNG thumbnails kept beside an asset (not part of the document, so they
// add no revision or history entry). The panel makes them from the file it just imported.
export const THUMBNAIL_MAX_BYTES = 96 * 1024;

export const setAssetThumbnail = defineRpc({
  name: "set_asset_thumbnail",
  input: scopeSchema
    .extend({
      assetId: z.string().min(1).max(64),
      data: z
        .string()
        .min(8)
        .max(Math.ceil((THUMBNAIL_MAX_BYTES * 4) / 3) + 8),
    })
    .strict(),
  output: z.strictObject({ stored: z.boolean() }).strict(),
});

export const getAssetThumbnail = defineRpc({
  name: "get_asset_thumbnail",
  input: scopeSchema.extend({ assetId: z.string().min(1).max(64) }).strict(),
  output: z.strictObject({ data: z.string().nullable() }).strict(),
});

// A browser probe measured a stored asset whose length the server could not read (workspace
// import). Fills only metadata that is still null; never overwrites a recorded value.
export const setAssetMetadata = defineRpc({
  name: "set_asset_metadata",
  input: scopeSchema
    .extend({
      assetId: z.string().min(1).max(64),
      expectedRevision: z.number().int().min(1),
      duration: z.number().finite().positive().optional(),
      width: z.number().int().min(1).max(16_384).optional(),
      height: z.number().int().min(1).max(16_384).optional(),
    })
    .strict(),
  output: editorSnapshotSchema,
});
