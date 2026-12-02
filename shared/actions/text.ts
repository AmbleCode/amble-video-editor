import { defineRpc } from "@amble/plugin";
import { z } from "zod";
import { SUBTITLE_FORMATS } from "../features/subtitles";
import { scopeSchema } from "./scope";

// Stream E (text styling, captions, shapes). Captions are edited through apply_video_edit
// (add_subtitle, import_srt, ...); this read-only RPC hands them back as SRT or WebVTT text.
export const exportVideoSubtitles = defineRpc({
  name: "export_video_subtitles",
  input: scopeSchema.extend({ format: z.enum(SUBTITLE_FORMATS).default("srt") }).strict(),
  output: z
    .strictObject({
      revision: z.number().int().min(1),
      format: z.enum(SUBTITLE_FORMATS),
      cueCount: z.number().int().min(0),
      text: z.string(),
    })
    .strict(),
  agent: {
    title: "Export video captions",
    description:
      "Read the project's captions (document.subtitles) as SubRip (srt) or WebVTT (vtt) text, in timeline seconds, so you can save them to a file or review them. Read-only; edit captions with apply_video_edit (add_subtitle, update_subtitle, import_srt and related operations).",
  },
});
