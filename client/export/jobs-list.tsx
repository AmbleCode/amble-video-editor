import { Text, View } from "react-native";
import { exportPresetById, formatBytes } from "../../shared/export-options";
import type { ExportJobView } from "../../shared/editor";
import { friendlyError } from "../format";
import { useEditorState, type EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import { requestFromJob } from "./types";

/** One line describing what a job renders: preset or size, format, range. */
export function describeJob(job: ExportJobView): string {
  const preset = job.preset ? (exportPresetById(job.preset)?.label ?? job.preset) : null;
  const size =
    job.width !== undefined && job.height !== undefined ? `${job.width}x${job.height}` : null;
  const parts = [
    preset ?? "Project size",
    size,
    `${job.fps} fps`,
    job.format.toUpperCase(),
    job.range ? `${job.range.in.toFixed(1)}s to ${job.range.out.toFixed(1)}s` : null,
  ];
  return parts.filter(Boolean).join(" · ");
}

/** Export jobs with preset, progress and Check / Save / Cancel / Export again. */
export function ExportJobsCard({ api }: { api: EditorApi }) {
  const styles = useStyles(useEditorTheme());
  const exporting = useEditorState(api.store, (state) => state.exporting);
  const exportProgress = useEditorState(api.store, (state) => state.exportProgress);
  const { jobs } = api.snapshot;
  if (jobs.length === 0) return null;
  const active = jobs.some(
    (job) => job.status === "queued" || job.status === "rendering" || job.status === "unknown",
  );
  return (
    <View style={[styles.card, { padding: 12, gap: 8 }]}>
      <Text style={styles.cardTitle}>Exports</Text>
      {jobs.map((job) => {
        // This panel's own render progress is current; the stored one lags by a heartbeat.
        const progress = job.id === exporting ? (exportProgress ?? job.progress) : job.progress;
        return (
          <View key={job.id} style={{ gap: 6 }} accessibilityLabel={`Export ${job.id}`}>
            <View>
              <Text style={styles.text}>
                {job.status.toUpperCase()} · revision {job.revision}
                {progress !== null ? ` · ${Math.round(progress * 100)}%` : ""}
                {job.output ? ` · ${formatBytes(job.output.bytes)}` : ""}
              </Text>
              <Text style={styles.muted}>{describeJob(job)}</Text>
              {job.error ? <Text style={styles.danger}>{friendlyError(job.error)}</Text> : null}
            </View>
            <View style={styles.wrap}>
              <Action label="Check" onPress={() => api.exports.check(job)} />
              <Action
                label="Save"
                disabled={!job.output || job.status !== "completed"}
                onPress={() => void api.exports.save(job)}
              />
              <Action
                label="Cancel"
                disabled={job.status === "completed" || job.status === "cancelled"}
                onPress={() => api.exports.cancel(job)}
              />
              <Action
                label="Export again"
                disabled={active}
                onPress={() => void api.exports.start(job.format, requestFromJob(job))}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}
