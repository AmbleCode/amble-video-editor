import { createContext, useContext, useMemo } from "react";
import type { PluginTheme } from "@amble/plugin";
import type { EditorDocument, VideoClip } from "../shared/editor";

export const EditorThemeContext = createContext<PluginTheme | null>(null);

export function useEditorTheme(): PluginTheme {
  const theme = useContext(EditorThemeContext);
  if (!theme) throw new Error("VIDEO_EDITOR_THEME");
  return theme;
}

/** Fixed clip colours so a kind reads the same in dark and light themes. */
export const CLIP_COLORS = {
  video: "#6a9bd8",
  text: "#e8a44a",
  audio: "#8cc79a",
  shape: "#b48ae0",
  adjustment: "#d98f8f",
} as const;
/** Ink on top of every clip colour (all of them are light enough for dark text). */
export const CLIP_INK = "#10141a";

export function clipColor(clip: VideoClip, assets: EditorDocument["assets"]): string {
  if (clip.kind === "title") return CLIP_COLORS.text;
  if (clip.kind === "shape") return CLIP_COLORS.shape;
  if (clip.kind === "adjustment") return CLIP_COLORS.adjustment;
  const asset = assets.find((candidate) => candidate.id === clip.assetId);
  return asset?.kind === "audio" ? CLIP_COLORS.audio : CLIP_COLORS.video;
}

/** `#rgb`/`#rrggbb` colour with an alpha; any other colour string is returned unchanged. */
export function withAlpha(color: string, alpha: number): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!hex) return color;
  const digits = hex[1].length === 3 ? hex[1].replace(/./g, "$&$&") : hex[1];
  const channel = (offset: number) => parseInt(digits.slice(offset, offset + 2), 16);
  return `rgba(${channel(0)}, ${channel(2)}, ${channel(4)}, ${Math.min(1, Math.max(0, alpha))})`;
}

/**
 * Semantic tokens in the OpenReel editor's vocabulary (bg / bg-1 / bg-2 / bg-3, accent-soft,
 * track-bg, stage-bg), derived from the host PluginTheme so Amble's palette decides the colours.
 * Window < panel < inset < segmented track, as upstream layers them.
 */
export function editorTokens(theme: PluginTheme) {
  const c = theme.colors;
  return {
    bg: c.surface0,
    bg1: c.surface1,
    bg2: c.surface2,
    /** Segmented-control track and pressed fills: a step beyond bg2. */
    bg3: withAlpha(c.foreground, 0.1),
    hover: withAlpha(c.foreground, 0.06),
    border: c.border,
    borderStrong: withAlpha(c.foreground, 0.22),
    fg: c.foreground,
    fg2: withAlpha(c.foreground, 0.78),
    fg3: c.foregroundMuted,
    accent: c.accent,
    accentSoft: withAlpha(c.accent, 0.2),
    accentFg: c.accentForeground,
    trackBg: withAlpha(c.foreground, 0.035),
    stageBg: c.surface0,
    /** Upstream `--tl-bg` (1.1): the timeline well sits one step below the panels around it. */
    tlBg: c.surface0,
    shadow: "0 1px 2px rgba(0, 0, 0, 0.25)",
    shadowLg: "0 24px 60px rgba(0, 0, 0, 0.45)",
  } as const;
}
export type EditorTokens = ReturnType<typeof editorTokens>;

/** Shared geometry (desktop values follow the upstream editor's CSS variables). */
export const LAYOUT = {
  gap: 8,
  radius: 12,
  /** Upstream `--topbar-h` (44 in OpenReel 1.1). */
  topbarHeight: 44,
  /** Upstream action rail is 48px; ours also carries the tool labels, so it is wider. */
  railWidth: 64,
  toolPanelWidth: 300,
  /** Upstream `--inspector-w` (320 in OpenReel 1.1). */
  inspectorWidth: 320,
  /** Least height of the single column's dock; its panel scrolls inside it. */
  compactDockHeight: 150,
  /** Upstream `--tl-rail` (169 in OpenReel 1.1). */
  trackHeaderWidth: 169,
  /** Upstream `--tl-track` is 56 at default density. */
  trackHeight: 48,
  /** Room for finger-sized track buttons. */
  trackHeightTouch: 56,
  /** Upstream workspace padding and resize-handle thickness. */
  workspacePadding: 10,
  resizeHandle: 10,
} as const;

export function useStyles(theme: PluginTheme) {
  return useMemo(() => {
    const text = { color: theme.colors.foreground };
    const muted = { color: theme.colors.foregroundMuted };
    const tokens = editorTokens(theme);
    const card = {
      backgroundColor: tokens.bg1,
      borderColor: tokens.border,
      borderWidth: 1,
      borderRadius: LAYOUT.radius,
      overflow: "hidden" as const,
      boxShadow: tokens.shadow,
    };
    const button = {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 8,
      backgroundColor: tokens.bg2,
    };
    return {
      text,
      muted,
      tokens,
      screen: { flex: 1, backgroundColor: tokens.bg },
      card,
      cardHeader: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      cardTitle: { ...text, fontSize: 13, fontWeight: "600" as const },
      title: { ...text, fontSize: 16, fontWeight: "600" as const },
      subtitle: { ...muted, fontSize: 11 },
      label: { ...muted, fontSize: 11 },
      button,
      buttonText: { ...text, fontSize: 12 },
      primary: { ...button, backgroundColor: theme.colors.accent },
      primaryText: {
        color: theme.colors.accentForeground,
        fontSize: 12,
        fontWeight: "600" as const,
      },
      danger: { color: theme.colors.statusDanger, fontSize: 12 },
      input: {
        ...text,
        paddingHorizontal: 9,
        paddingVertical: 7,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        fontSize: 12,
        backgroundColor: tokens.bg2,
      },
      row: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 },
      wrap: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 6 },
      section: {
        backgroundColor: theme.colors.surface0,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: 10,
        gap: 8,
      },
      playhead: {
        position: "absolute" as const,
        top: 0,
        bottom: 0,
        width: 2,
        backgroundColor: theme.colors.accent,
      },
    };
  }, [theme]);
}
export type EditorStyles = ReturnType<typeof useStyles>;
