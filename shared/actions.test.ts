import { describe, expect, test } from "vitest";
import { z } from "zod";
import * as aggregate from "./actions";
import * as capabilities from "./actions/capabilities";
import * as clips from "./actions/clips";
import * as editing from "./actions/editing";
import * as exportActions from "./actions/export";
import * as media from "./actions/media";
import * as projectActions from "./actions/project";
import * as visualActions from "./actions/visual";
import * as textActions from "./actions/text";
import * as captions from "./actions/captions";
import * as animation from "./actions/animation";
import * as audio from "./actions/audio";
import * as timeline from "./actions/timeline";
import * as scope from "./actions/scope";
import { APPLY_VIDEO_EDIT_BASE_DESCRIPTION, applyVideoEditDescription } from "./actions/editing";
import { EDITOR_FEATURES } from "./features";
import { buildVideoCapabilities, operationJsonSchema } from "./capabilities";
import {
  applyVideoEdit,
  beginMediaImport,
  cancelVideoExport,
  claimVideoExport,
  getVideoCapabilities,
  getVideoClip,
  getVideoEditor,
  getVideoExport,
  importWorkspaceMedia,
  redoVideoEdit,
  startVideoExport,
  undoVideoEdit,
} from "./actions";

const advertised = [
  getVideoEditor,
  applyVideoEdit,
  undoVideoEdit,
  redoVideoEdit,
  importWorkspaceMedia,
  startVideoExport,
  getVideoExport,
  cancelVideoExport,
  getVideoCapabilities,
  getVideoClip,
];

// Every RPC name that existed before the aggregation. Renaming one breaks agents and the panel.
const LEGACY_RPC_NAMES = [
  "get_video_editor",
  "apply_video_edit",
  "undo_video_edit",
  "redo_video_edit",
  "import_workspace_media",
  "start_video_export",
  "get_video_export",
  "cancel_video_export",
  "begin_media_import",
  "append_media_import",
  "finish_media_import",
  "cancel_media_import",
  "read_media_chunk",
  "forget_asset",
  "claim_video_export",
  "heartbeat_video_export",
  "begin_export_upload",
  "append_export_chunk",
  "finish_export_upload",
  "fail_video_export",
];

function rpcNames(module: Record<string, unknown>): string[] {
  return Object.values(module)
    .filter(
      (value): value is { name: string } =>
        typeof value === "object" && value !== null && "name" in value && "input" in value,
    )
    .map((value) => value.name);
}

describe("native agent extension metadata", () => {
  test("advertises only the named video operations and keeps project scope host-owned", () => {
    for (const action of advertised) {
      expect(action.agent?.description.length).toBeGreaterThan(20);
      const schema = z.toJSONSchema(action.input, { io: "input" }) as {
        properties?: Record<string, unknown>;
      };
      expect(schema.properties).toHaveProperty("projectId");
      expect(schema.properties).toHaveProperty("workspaceId");
    }
    expect(importWorkspaceMedia.name).toBe("import_workspace_media");
    expect(applyVideoEdit.name).toBe("apply_video_edit");
    expect(getVideoCapabilities.name).toBe("get_video_capabilities");
    expect(getVideoClip.name).toBe("get_video_clip");
  });

  test("private chunk, claim and storage RPCs remain undiscoverable", () => {
    for (const action of [beginMediaImport, claimVideoExport]) {
      expect(action.agent).toBeUndefined();
    }
  });
});

describe("action aggregation", () => {
  test("the aggregator re-exports every per-feature contract and keeps all legacy names", () => {
    const names = rpcNames(aggregate as unknown as Record<string, unknown>);
    for (const legacy of LEGACY_RPC_NAMES) expect(names).toContain(legacy);
    expect(names).toContain("get_video_capabilities");
    expect(names).toContain("get_video_clip");
    expect(names).toContain("list_video_looks");
    expect(names).toContain("list_video_clips");
    expect(new Set(names).size).toBe(names.length);
    const parts = [
      editing,
      media,
      exportActions,
      capabilities,
      clips,
      projectActions,
      visualActions,
      textActions,
      captions,
      animation,
      audio,
      timeline,
      scope,
    ].flatMap((module) => rpcNames(module as unknown as Record<string, unknown>));
    expect([...parts].sort()).toEqual([...names].sort());
  });

  test("get_video_clip needs a clip id and get_video_capabilities only the scope", () => {
    expect(getVideoClip.input.safeParse({ projectId: "p", workspaceId: "w" }).success).toBe(false);
    expect(
      getVideoClip.input.safeParse({ projectId: "p", workspaceId: "w", clipId: "c" }).success,
    ).toBe(true);
    expect(getVideoCapabilities.input.safeParse({ projectId: "p", workspaceId: "w" }).success).toBe(
      true,
    );
  });

  test("apply_video_edit stays within the host discovery bounds and still validates in full", () => {
    const description = applyVideoEdit.agent?.description ?? "";
    expect(description.length).toBeLessThanOrEqual(2000);
    const advertisedSchema = JSON.stringify(
      z.toJSONSchema(applyVideoEdit.agent!.inputSchema!, { io: "input" }),
    );
    expect(advertisedSchema.length).toBeLessThanOrEqual(32_768);
    const requestScope = { projectId: "p", workspaceId: "w", expectedRevision: 1 };
    // The compact discovery schema admits every operation type; the contract still rejects bad fields.
    expect(
      applyVideoEdit.agent!.inputSchema!.safeParse({
        ...requestScope,
        operation: { type: "batch" },
      }).success,
    ).toBe(true);
    expect(
      applyVideoEdit.input.safeParse({ ...requestScope, operation: { type: "batch" } }).success,
    ).toBe(false);
    expect(
      applyVideoEdit.agent!.inputSchema!.safeParse({ ...scope, operation: { type: "nope" } })
        .success,
    ).toBe(false);
    const expected = [
      APPLY_VIDEO_EDIT_BASE_DESCRIPTION,
      ...EDITOR_FEATURES.flatMap((feature) => feature.agentNotes),
    ].join(" ");
    expect(applyVideoEditDescription()).toBe(expected);
    expect(buildVideoCapabilities().notes).toEqual(
      EDITOR_FEATURES.flatMap((feature) => feature.agentNotes),
    );
    expect(operationJsonSchema("trim_clip")).not.toBeNull();
    expect(operationJsonSchema("batch")).not.toBeNull();
    expect(operationJsonSchema("nope")).toBeNull();
  });
});
