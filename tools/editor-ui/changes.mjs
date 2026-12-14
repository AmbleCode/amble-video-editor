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
  // No code is ever loaded from a public server: the bundled video reader is the only one.
  "packages/core/src/video/decode-worker.ts": [
    [
      /await import\(\s*"https:\/\/esm\.sh\/mediabunny@[^"]*"(?: as string)?\s*\)/g,
      'await Promise.reject(new Error("The bundled video reader did not load."))',
    ],
  ],
  "apps/web/src/components/editor/EditorActionRail.tsx": [
    [/^\s*\["ai", "AI Generate", Sparkles\],\r?\n/m, ""],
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
  // External pages the frame cannot open, and lessons only the standalone app has.
  "apps/web/src/components/editor/EditorMenuBar.tsx": [
    [/^\s*\{ label: t\("Documentation"\).*\r?\n/m, ""],
    [/^\s*\{ label: t\("Report an issue"\).*\r?\n/m, ""],
    [/^\s*\{ label: t\("About OpenReel"\).*\r?\n/m, ""],
  ],
  "apps/web/src/components/editor/AssetsPanel.tsx": [
    [/,\{value:"stock",label:t\("Stock"\)\}/, ""],
    [/item\.type === "image" && onKieAI && \(/g, "false && onKieAI && ("],
  ],
  // The unlicensed second JetBrains Mono file is not shipped.
  "apps/web/src/components/editor/reference-workspace.css": [
    [/@font-face \{[^}]*jetbrains-mono-latin\.woff2[^}]*\}\r?\n/, ""],
  ],
  // 3D text must never fetch a typeface from the internet.
  "packages/core/src/motion/motion-three-renderer.ts": [
    [
      /"https:\/\/threejs\.org\/examples\/fonts\/helvetiker_bold\.typeface\.json"/,
      '"./fonts/helvetiker_bold.typeface.json"',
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
  families: ["Fredoka One"],
  files: [
    "jetbrains-mono-latin.woff2",
    "helvetiker_regular.typeface.json",
    "helvetiker_bold.typeface.json",
  ],
};

/** Files of the editor's web root that belong to its website, not the editor. */
export const EXCLUDED_FILES = ["_headers", "_redirects", "sw.js", "manifest.json"];
