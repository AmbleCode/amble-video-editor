// What the Amble build changes in the editor's source. Every entry must still match, so a new
// release of the editor cannot silently bring a removed feature back.

/** Whole modules answered by editor-ui-src/removed.tsx. Paths are relative to apps/web/src. */
export const REMOVED_MODULES = [
  // The built-in agent and its provider set-up: Amble's agents drive the editor instead.
  "components/editor/chat/ChatPanel",
  "components/editor/chat/ChangesPanel",
  "components/editor/chat/AIConnectionDialog",
  "components/editor/settings/AISettingsPanel",
  "components/editor/settings/ApiKeysPanel",
  "components/editor/inspector/TextToSpeechPanel",
  // Paid or hosted services.
  "components/editor/WorkspaceGeneratePanel",
  "components/editor/kieai/KieAIImageDialog",
  "components/editor/StockFootagePanel",
  "components/editor/CollaborationDialog",
  "components/editor/CollaboratorAvatars",
  "hooks/KieAIPollerHost",
  "hooks/useCollabInvite",
  "pages/SharePage",
  "services/template-cloud-service",
  // Telemetry.
  "hooks/useAnalytics",
];

/** Text edits: file (relative to the checkout) -> [pattern, replacement][]. */
export const REWRITES = {
  // Agent renders: the runner saves through the panel to the workspace's computer, takes size and
  // codec options without the desktop shell, and leaves the browser encoder in place afterwards.
  "apps/web/src/services/agent/export-job-runner.ts": [
    [
      /const bridge = window\.openreel\?\.fs;\r?\n\s*if \(!bridge\) return \{ ok: false, error: "Local export storage is unavailable" \};\r?\n\s*const filename = `[^`]*`;/,
      'const filename = `${sanitizeName(projectName)}-${Date.now()}.${ext}`;\n' +
        "  const amble = (globalThis as { ambleSaveExport?: (name: string, data: Blob) => Promise<string> }).ambleSaveExport;\n" +
        '  if (!amble) return { ok: false, error: "Export storage is unavailable" };\n' +
        '  return { ok: true, data: { path: await amble(filename, blob), filename, bytes: blob.size, format: ext, contentType, storage: "workspace" } };\n' +
        "  const bridge = window.openreel!.fs;",
    ],
    [/params\.extended === true\) \{/, 'params.extended === true && window.openreel?.platform === "desktop") {'],
    [
      /const videoCodec = settings\.codec === "h265" \? "hevc" : "avc";/,
      "if (params.extended === true) {\n" +
        "          Object.assign(settings, buildVideoExportSettings(params as VideoExportRequest, project.settings, project.timeline.duration).settings);\n" +
        "        }\n        $&",
    ],
    [/setEncoderBackendFactory\(\(\) => nativeBackendFactory\(\)\);/, "setEncoderBackendFactory(null);"],
    // An unknown audio format was rendered as WAV. Refuse it instead.
    [
      /const format = typeof params\.format === "string" \? params\.format : "wav";(?=\r?\n\s*const loudness)/,
      'const format = typeof params.format === "string" ? params.format.toLowerCase() : "wav";\n' +
        '        if (!AUDIO_FORMATS.has(format as AudioExportSettings["format"])) {\n' +
        "          return { ok: false, error: `Audio export to ${format} is not available. Use mp3, wav, aac, flac or ogg.` };\n" +
        "        }",
    ],
  ],
  // Upstream writes WAV data for AAC, FLAC and OGG audio, and ships no MP3 encoder. Amble's
  // editor-ui-src/audio writes each format. Dolby audio needs FFmpeg, so it is not offered.
  "packages/core/src/export/export-engine.ts": [
    [
      /private async encodeAudioWithMediaBunny\([\s\S]*?(?=\r?\n\s*\/\*\*\r?\n\s*\* AC-3)/,
      "private async encodeAudioWithMediaBunny(buffer: AudioBuffer, settings: AudioExportSettings): Promise<Blob> {\n" +
        "    return encodeAudioFile(this.mediabunny!, browserAudioCodec, buffer, settings);\n" +
        "  }\n",
    ],
    [/\{\r?\n\s*id: "audio-ac3",[\s\S]*?id: "audio-eac3",[\s\S]*?bitrate: 256 \},\r?\n\s*\},/, ""],
    [
      /^/,
      'import { encodeAudioFile } from "amble:audio-export";\nimport { browserAudioCodec } from "./browser-audio-codec";\n',
    ],
  ],
  "apps/web/src/services/export-presets.ts": [
    [/AUDIO_PRESETS\.push\(\r?\n\s*dolbyAudioPreset\([\s\S]*?\r?\n\);/, ""],
  ],
  "apps/web/src/components/editor/ExportDialog.tsx": [
    [/DOLBY_VIDEO_CONTAINERS\.includes\(customSettings\.format\)/, "false"],
  ],
  // The speech model is part of the add-on, so nothing is downloaded on first use.
  "apps/web/src/components/editor/inspector/EnhanceSpeechSection.tsx": [
    [/the first use downloads a 9 MB model\./, "the model is included."],
  ],
  // No code is ever loaded from a public server: the bundled video reader is the only one.
  "packages/core/src/video/decode-worker.ts": [
    [
      /await import\(\s*"https:\/\/esm\.sh\/mediabunny@[^"]*"(?: as string)?\s*\)/g,
      'await Promise.reject(new Error("The bundled video reader did not load."))',
    ],
  ],
  "apps/web/src/components/editor/EditorActionRail.tsx": [
    [/^\s*\["ai", "AI Generate", Sparkles\],\r?\n/m, ""],
    [/\{railButton\(\s*"AI Editor chat",[\s\S]*?<MessageSquare \/>,\s*\)\}/, ""],
  ],
  "apps/web/src/components/editor/Toolbar.tsx": [
    [
      /<div role="group" aria-label=\{t\("Editing mode"\)\} className="workspace-mode">[\s\S]*?<\/div>\r?\n/,
      "",
    ],
    [/<ShadcnButton variant="ghost" className="workspace-collab"[\s\S]*?<\/ShadcnButton>\r?\n/, ""],
    [/alt="" \/>OpenReel/, 'alt="" />Video editor'],
  ],
  "apps/web/src/components/editor/settings/SettingsDialog.tsx": [
    [/^\s*\{ id: "ai-editor", label: "AI Editor", icon: Bot \},\r?\n/m, ""],
    [/^\s*\{ id: "api-keys", label: "API Keys", icon: Key \},\r?\n/m, ""],
    [
      /Configure preferences and manage API keys for external services\./,
      "Configure editor preferences.",
    ],
  ],
  // The computer's saved project is the only source. Local copies in the frame are shared by every
  // workspace and could replace it with a stale one, so none are offered.
  "apps/web/src/services/auto-save.ts": [
    [
      /async checkForRecovery\(projectId\?: string\): Promise<AutoSaveMetadata\[\]> \{/,
      "$&\n    return [];",
    ],
  ],
  // Every way into the removed chat panel. The store refuses to show it, whatever asks.
  "apps/web/src/stores/ui-store.ts": [
    [
      /setPanelVisible: \(panelId: PanelId, visible: boolean\) => \{/,
      '$&\n          if (panelId === "agentChat") visible = false;',
    ],
  ],
  "apps/web/src/components/editor/EditorInterface.tsx": [[/, \["chat", "AI"\]/, ""]],
  "apps/web/src/components/editor/mobile/MobileEditorHeader.tsx": [
    [/<Button className="mobile-editor-ai"[\s\S]*?<\/Button>/, ""],
  ],
  "apps/web/src/components/editor/mobile/mobile-tools.ts": [
    [/^\s*\{ id: "chat", label: "AI assist".*\r?\n/m, ""],
  ],
  "apps/web/src/components/editor/panels/WorkspaceRecipesPanel.tsx": [
    [/\{\s*id: "shorts",[\s\S]*?steps: "6 steps · AI",\s*\},/, ""],
  ],
  // No provider or API-key set-up anywhere else either.
  "apps/web/src/components/editor/settings/GeneralPanel.tsx": [
    [
      /<hr className="border-border" \/>\s*<section className="space-y-3" aria-labelledby="connection-settings-heading">[\s\S]*?<\/section>/,
      "",
    ],
  ],
  "apps/web/src/components/editor/WorkspaceSettingsPanel.tsx": [
    [/^\s*\{ value: "account", label: "Account" \},\r?\n/m, ""],
  ],
  // External pages the frame cannot open, and lessons only the standalone app has.
  "apps/web/src/components/editor/EditorMenuBar.tsx": [
    [/^\s*\{ label: t\("Documentation"\).*\r?\n/m, ""],
    [/^\s*\{ label: t\("Report an issue"\).*\r?\n/m, ""],
    [/^\s*\{ label: t\("About OpenReel"\).*\r?\n/m, ""],
    [/\{\s*label: t\("AI assist"\),\s*action: [^\n]*\s*\},/, ""],
    [/Settings & API keys…/, "Settings…"],
  ],
  "apps/web/src/components/editor/AssetsPanel.tsx": [
    [/,\{value:"stock",label:t\("Stock"\)\}/, ""],
    [/item\.type === "image" && onKieAI && \(/g, "false && onKieAI && ("],
    [
      /<ShadcnButton variant="secondary" className="flex-1 h-8 text-xs" onClick=\{\(\) => setAudioSource\("tts"\)\}>[\s\S]*?<\/ShadcnButton>/,
      "",
    ],
  ],
  // The unlicensed second JetBrains Mono file is not shipped.
  "apps/web/src/components/editor/reference-workspace.css": [
    [/@font-face \{[^}]*jetbrains-mono-latin\.woff2[^}]*\}\r?\n/, ""],
  ],
  // 3D text uses the bundled Droid Sans typefaces (Apache-2.0).
  "packages/core/src/motion/motion-three-renderer.ts": [
    [
      /"https:\/\/threejs\.org\/examples\/fonts\/helvetiker_bold\.typeface\.json"/,
      '"/fonts/droid_sans_bold.typeface.json"',
    ],
  ],
  "packages/core/src/video/overlay-three-renderer.ts": [
    [/\/fonts\/helvetiker_regular\.typeface\.json/, "/fonts/droid_sans_regular.typeface.json"],
    [/\/fonts\/helvetiker_bold\.typeface\.json/, "/fonts/droid_sans_bold.typeface.json"],
  ],
  // Speech recognition, person segmentation, face landmarks and voice detection load the models
  // listed in models.json from the add-on itself.
  "apps/web/src/workers/whisper-worker.ts": [
    [/env\.allowLocalModels = false;/, "env.allowLocalModels = true;"],
    [/env\.allowRemoteModels = true;/, "env.allowRemoteModels = false;"],
    [/env\.useBrowserCache = true;/, 'env.useBrowserCache = false;\nenv.localModelPath = "/models/whisper/";'],
    [/dtype: "q4"/g, 'dtype: "q8"'],
  ],
  // Only the model small enough to ship is offered.
  "apps/web/src/workers/whisper-models.ts": [
    [/  accurate: \{[\s\S]*?\r?\n  \},\r?\n/, ""],
    [/"onnx-community\/whisper-tiny"/, '"whisper-tiny"'],
    [/downloadSize: "About 100 MB"/, 'downloadSize: "Included"'],
    [/WhisperModelKey = "accurate";/, 'WhisperModelKey = "fast";'],
    [/value === "accurate" \|\| /, ""],
  ],
  "apps/web/src/components/editor/inspector/AutoCaptionPanel.tsx": [
    [/t\("Download \{shortLabel\}"/, 't("Load {shortLabel}"'],
    [/Stored in this browser after the first download\./, "Included with the editor."],
    [/t\("Not downloaded yet"\)/, 't("Not loaded yet")'],
    [/`Download \$\{/, "`Load ${"],
  ],
  "packages/core/src/ai/person-segmentation-worker.ts": [
    [
      /"https:\/\/storage\.googleapis\.com\/[^"]*selfie_multiclass_256x256\.tflite"/,
      '"/models/mediapipe/selfie_multiclass_256x256.tflite"',
    ],
    [
      /"https:\/\/storage\.googleapis\.com\/[^"]*selfie_segmenter\.tflite"/,
      '"/models/mediapipe/selfie_segmenter.tflite"',
    ],
    [/"https:\/\/unpkg\.com\/[^"]*vision_bundle\.cjs"/, '"/vendor/mediapipe/vision_bundle.js"'],
    [/"https:\/\/cdn\.jsdelivr\.net\/[^"]*\/wasm"/, '"/vendor/mediapipe/wasm"'],
  ],
  "apps/web/src/services/multicam-face-reactions.ts": [
    [
      /"https:\/\/storage\.googleapis\.com\/[^"]*face_landmarker\.task"/,
      '"/models/mediapipe/face_landmarker.task"',
    ],
    [/"https:\/\/cdn\.jsdelivr\.net\/[^"]*\/wasm"/, '"/vendor/mediapipe/wasm"'],
  ],
  "packages/core/src/multicam/silero-vad.ts": [
    [/"https:\/\/cdn\.jsdelivr\.net\/[^"]*silero_vad\.onnx"/, '"/models/silero/silero_vad.onnx"'],
  ],
  // A recording's picture can start after its sound (screen and browser recordings often do). The
  // decoder has no frame for the time before it, which failed motion tracking; tracking reads the
  // first frame there instead. Export and preview keep asking as before.
  "packages/core/src/media/mediabunny-engine.ts": [
    // The picker's MIME type comes from the computer: Windows calls an .aac file audio/vnd.dlna.adts,
    // and .m4a is audio/x-m4a; the desktop app calls .flac audio/x-flac. The editor refused them,
  // including its own AAC and FLAC exports.
    [
      /"audio\/aac",(?=\r?\n\s*"audio\/flac")/,
      '$& "audio/vnd.dlna.adts", "audio/x-aac", "audio/x-hx-aac-adts", "audio/x-m4a", "audio/x-flac", "audio/x-wav",',
    ],
    [
      /async getFrame\(timestamp: number\): Promise<OffscreenCanvas \| null> (\{[\s\S]*?)const framePromise = this\.decodeTail\.then\(\(\) => this\.getSequentialFrame\(timestamp\)\);/,
      "async getFrame(timestamp: number, holdFirstFrame = false): Promise<OffscreenCanvas | null> $1" +
        "const framePromise = this.decodeTail.then(async () => {\n" +
        "      const track = this.videoTrack as { getFirstTimestamp(): Promise<number> } | null;\n" +
        "      const first = holdFirstFrame && track ? await track.getFirstTimestamp() : timestamp;\n" +
        "      return this.getSequentialFrame(Math.max(timestamp, first));\n" +
        "    });",
    ],
  ],
  "apps/web/src/services/motion-tracking-source.ts": [
    [/decoder\.getFrame\(sourceTime\(\(frame \+ frameOffset\) \/ frameRate\)/, "$&, true"],
  ],
  // FFmpeg's WebAssembly core is built with GPL encoders, so it is not shipped. Say so at once.
  "packages/core/src/media/ffmpeg-fallback.ts": [
    [
      /async load\(signal\?: AbortSignal\): Promise<void> \{/,
      '$&\n    throw new Error("This needs FFmpeg, which is not part of this editor.");',
    ],
  ],
};

/** The editor's product name in interface text. Identifiers such as OpenReelProject are left alone. */
export const rename = (code) =>
  code
    .replace(/\ban OpenReel\b/g, "a video editor")
    .replace(/OpenReel(?![A-Za-z0-9_])/g, "Video editor");

/** Font files that are not shipped, with their @font-face families when they have one. */
export const EXCLUDED_FONTS = {
  families: [],
  files: [
    "jetbrains-mono-latin.woff2",
    "helvetiker_regular.typeface.json",
    "helvetiker_bold.typeface.json",
  ],
};

/** Files of the editor's web root that belong to its website, not the editor. */
export const EXCLUDED_FILES = ["_headers", "_redirects", "sw.js", "manifest.json"];
