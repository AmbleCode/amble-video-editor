import type { EditorSnapshot } from "../../shared/editor";
import type { VideoProjectSummaryView } from "../../shared/actions/project";

/** Switching, creating and packaging video projects (client/projects/use-project-actions.ts). */
export interface ProjectActions {
  list(): Promise<{ active: string; projects: VideoProjectSummaryView[] }>;
  open(videoProjectId: string): Promise<void>;
  create(input: { title?: string; templateId?: string }): Promise<void>;
  rename(videoProjectId: string, title: string): Promise<void>;
  remove(videoProjectId: string): Promise<void>;
  applyTemplate(templateId: string): Promise<void>;
  exportPackage(): Promise<void>;
  importPackage(): Promise<void>;
  /** The video project this panel is showing, or null before the first snapshot. */
  activeId: string | null;
}

export type ProjectSnapshotUpdate = (snapshot: EditorSnapshot) => void;
