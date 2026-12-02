import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ScrollView, View, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { ExportJobsCard } from "../export/jobs-list";
import { useEditorShortcuts } from "../shortcuts";
import type { EditorApi } from "../state";
import { LAYOUT, useEditorTheme, useStyles } from "../theme";
import { TabStrip } from "../ui";
import { ActionRail } from "./action-rail";
import { InspectorCard } from "./inspector";
import { isShort, resolveLayoutMode, sideDockWidth, timelineHeight, type LayoutMode } from "./mode";
import { PreviewCard } from "./preview";
import { ToolCard } from "./rail";
import { RotateGate } from "./rotate-gate";
import { TimelineCard } from "./timeline-container";
import { Notices, TopBar } from "./topbar";

type DockSection = "tools" | "inspector" | "exports";

/** Room for the export jobs under the inspector in the three-column arrangement. */
const JOBS_HEIGHT = 190;

function web(style: Record<string, string | number>): ViewStyle {
  return style as unknown as ViewStyle;
}

function gridStyle(
  mode: LayoutMode,
  size: { width: number; height: number },
  dock: boolean,
  jobs: boolean,
): ViewStyle {
  const { width, height } = size;
  const timeline = timelineHeight(mode, height);
  if (mode === "wide") {
    return web({
      display: "grid",
      gap: LAYOUT.workspacePadding,
      padding: LAYOUT.workspacePadding,
      gridTemplateColumns: "minmax(254px, 364px) minmax(320px, 1fr) minmax(250px, 320px)",
      // Fixed rows: a content-sized row would re-measure the panels on every playback frame.
      gridTemplateRows: `minmax(0, 1fr) ${jobs ? JOBS_HEIGHT : 0}px ${timeline}px`,
      gridTemplateAreas:
        '"tools preview inspector" "tools preview jobs" "timeline timeline timeline"',
    });
  }
  if (mode === "side") {
    return web({
      display: "grid",
      columnGap: dock ? 4 : 0,
      rowGap: 4,
      padding: 4,
      gridTemplateColumns: `minmax(0, 1fr) ${dock ? sideDockWidth(width) : 0}px`,
      gridTemplateRows: `auto minmax(0, 1fr) ${timeline}px`,
      gridTemplateAreas: '"preview tabs" "preview body" "timeline body"',
    });
  }
  return web({
    display: "grid",
    gap: 6,
    padding: 6,
    gridTemplateColumns: "minmax(0, 1fr)",
    // A short column scrolls instead of squeezing the dock to nothing.
    gridTemplateRows: `max-content max-content minmax(${LAYOUT.compactDockHeight}px, 1fr) ${timeline}px`,
    gridTemplateAreas: '"preview" "tabs" "body" "timeline"',
    overflowY: "auto",
  });
}

function Area({ name, hidden, children }: { name: string; hidden?: boolean; children: ReactNode }) {
  return (
    <View
      style={[
        web({ gridArea: name }),
        { minWidth: 0, minHeight: 0 },
        hidden ? { display: "none" } : null,
      ]}
    >
      {children}
    </View>
  );
}

/**
 * The editor shell: top bar, then one grid holding the tool panel, player, inspector and
 * timeline. Only the grid's tracks change with the panel size (layout/mode.ts), so a resize
 * or rotation never remounts a panel, and its search text, form drafts and scroll stay.
 */
export function EditorShell({
  api,
  previewHostRef,
  refreshFailed,
}: {
  api: EditorApi;
  previewHostRef: (node: unknown) => void;
  refreshFailed: boolean;
}) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const shortcutScope = useEditorShortcuts(api);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [section, setSection] = useState<DockSection>("tools");
  const [dockOpen, setDockOpen] = useState(true);
  const jobs = api.snapshot.jobs.length;

  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width <= 0 || height <= 0) return;
    setSize((current) =>
      current && current.width === width && current.height === height ? current : { width, height },
    );
  }, []);

  // A new export shows its progress in the dock.
  const [seenJobs, setSeenJobs] = useState(jobs);
  useEffect(() => {
    if (jobs > seenJobs) {
      setSection("exports");
      setDockOpen(true);
    } else if (jobs === 0) {
      setSection((current) => (current === "exports" ? "tools" : current));
    }
    setSeenJobs(jobs);
  }, [jobs, seenJobs]);

  const width = size?.width ?? (api.compact ? 390 : 1280);
  const height = size?.height ?? 800;
  const mode = resolveLayoutMode(width, height);
  const wide = mode === "wide";
  const shaped: EditorApi = {
    ...api,
    compact: !wide,
    layoutMode: mode,
    short: isShort(height),
  };
  const dock = mode !== "side" || dockOpen;
  const tabs = [
    { id: "tools", label: "Tools" },
    { id: "inspector", label: "Inspector" },
    ...(jobs > 0 ? [{ id: "exports", label: "Exports" }] : []),
  ];

  return (
    <View ref={shortcutScope} onLayout={onLayout} style={[styles.screen, { minHeight: 0 }]}>
      <TopBar
        api={shaped}
        height={height}
        dockOpen={dockOpen}
        onToggleDock={mode === "side" ? () => setDockOpen((open) => !open) : undefined}
      />
      <Notices api={shaped} refreshFailed={refreshFailed} />
      <View style={{ flex: 1, flexDirection: "row", minHeight: 0 }}>
        {wide ? <ActionRail key="rail" api={shaped} /> : null}
        <View
          key="grid"
          style={[
            { flex: 1, minWidth: 0, minHeight: 0 },
            gridStyle(mode, { width, height }, dock, jobs > 0),
          ]}
        >
          <Area name="preview">
            <PreviewCard api={shaped} hostRef={previewHostRef} />
          </Area>
          <Area name="tabs" hidden={wide || !dock}>
            <View style={styles.card}>
              <TabStrip
                tabs={tabs}
                active={section}
                onSelect={(id) => setSection(id as DockSection)}
              />
            </View>
          </Area>
          <Area name={wide ? "tools" : "body"} hidden={!wide && (!dock || section !== "tools")}>
            <ToolCard api={shaped} />
          </Area>
          <Area
            name={wide ? "inspector" : "body"}
            hidden={!wide && (!dock || section !== "inspector")}
          >
            <InspectorCard api={shaped} />
          </Area>
          <Area
            name={wide ? "jobs" : "body"}
            hidden={wide ? jobs === 0 : !dock || section !== "exports"}
          >
            <ScrollView style={wide ? { maxHeight: JOBS_HEIGHT } : { flex: 1 }}>
              <ExportJobsCard api={shaped} />
            </ScrollView>
          </Area>
          <Area name="timeline">
            <TimelineCard api={shaped} />
          </Area>
        </View>
      </View>
      <RotateGate />
    </View>
  );
}
