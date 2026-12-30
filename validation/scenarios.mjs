// The scripted model: the Video editor tools that work with no panel open, called through Amble's
// own tool path. Run by the shared plugin suite (AmbleCode/amble-plugins, suite/). The editor's
// other tools only answer while the panel is open and need a panel check.
import { writeFile } from "node:fs/promises";
import path from "node:path";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpQDQAAAABJRU5ErkJggg==",
  "base64",
);

const state = (call) => call("get_video_editor");
const rev = async (call) => (await state(call)).document.revision;
const clips = async (call) => (await call("list_video_clips")).clips;
const edit = async (call, operation) =>
  call("apply_video_edit", { operation, expectedRevision: await rev(call) });
const title = (text, start) => ({ type: "add_title", text, start, duration: 2 });

export default [
  {
    name: "inspect",
    async run({ call, expect }) {
      expect(await rev(call)).toBeGreaterThan(0);
      expect(JSON.stringify(await call("get_video_capabilities"))).toContain("trim_clip");
      await call("get_video_capabilities", { operation: "trim_clip" });
      expect((await call("list_video_looks")).looks.length).toBeGreaterThan(0);
      await call("get_caption_status");
    },
  },
  {
    name: "edit-and-history",
    async run({ call, refused, expect }) {
      await edit(call, title("Suite title", 0));
      const [clip] = await clips(call);
      const one = await call("get_video_clip", { clipId: clip.clipId ?? clip.id });
      expect(JSON.stringify(one)).toContain("Suite title");
      await refused("apply_video_edit", {
        operation: title("Stale", 10),
        expectedRevision: (await rev(call)) + 50,
      });
      await call("undo_video_edit", { expectedRevision: await rev(call) });
      expect(await clips(call)).toHaveLength(0);
      await call("redo_video_edit", { expectedRevision: await rev(call) });
      expect(await clips(call)).toHaveLength(1);
      expect((await call("get_video_history")).entries.length).toBeGreaterThan(0);
      await call("jump_video_history", { steps: -1, expectedRevision: await rev(call) });
      expect(await clips(call)).toHaveLength(0);
      await call("jump_video_history", { steps: 1, expectedRevision: await rev(call) });
      expect((await call("export_video_subtitles", { format: "vtt" })).text).toContain("WEBVTT");
    },
  },
  {
    name: "media",
    async run({ call, expect, workspaceDirectory }) {
      await writeFile(path.join(workspaceDirectory, "dot.png"), PNG);
      const imported = await call("import_workspace_media", {
        path: "dot.png",
        expectedRevision: await rev(call),
      });
      expect((await state(call)).document.assets.map((asset) => asset.id)).toContain(imported.asset.id);
    },
  },
  {
    name: "projects-and-templates",
    async run({ call, expect }) {
      const made = await call("create_video_project", { title: "Second" });
      const { videoProjectId } = made;
      const list = async () => (await call("list_video_projects")).projects;
      expect((await list()).map((project) => project.id)).toContain(videoProjectId);
      await call("open_video_project", { videoProjectId });
      await call("rename_video_project", { videoProjectId, title: "Renamed" });
      expect((await list()).map((project) => project.title)).toContain("Renamed");
      const { templates } = await call("list_video_templates");
      await call("apply_template", {
        templateId: templates[0].id,
        expectedRevision: await rev(call),
      });
      expect((await clips(call)).length).toBeGreaterThan(0);
    },
  },
  {
    // With no panel open an export is queued, not rendered: rendering needs a panel check.
    name: "export-queue",
    async run({ call, expect }) {
      await edit(call, title("Export me", 100));
      const { job } = await call("start_video_export", { expectedRevision: await rev(call) });
      const jobId = job.id ?? job.jobId;
      expect((await call("get_video_export", { jobId })).job.status).toBe("queued");
      await call("cancel_video_export", { jobId });
      expect((await call("get_video_export", { jobId })).job.status).toBe("cancelled");
    },
  },
];
