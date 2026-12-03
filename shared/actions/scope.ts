import { z } from "zod";

/** Host-owned project scope carried by every video-editor RPC. */
export const scopeSchema = z
  .strictObject({
    projectId: z.string().min(1).max(200),
    workspaceId: z.string().min(1).max(200),
    // Optional: act on this video project instead of the workspace's active one.
    videoProjectId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  })
  .strict();
