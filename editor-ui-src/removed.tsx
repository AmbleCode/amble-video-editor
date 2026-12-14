// Stands in for every module listed in tools/editor-ui/changes.mjs: the built-in agent, provider
// set-up, hosted services and telemetry. Components render nothing and services do nothing.
const Nothing = (): null => null;

export default Nothing;
export const ChatPanel = Nothing;
export const ChangesPanel = Nothing;
export const AIConnectionDialog = Nothing;
export const AISettingsPanel = Nothing;
export const ApiKeysPanel = Nothing;
export const TextToSpeechPanel = Nothing;
export const WorkspaceGeneratePanel = Nothing;
export const KieAIImageDialog = Nothing;
export const StockFootagePanel = Nothing;
export const CollaborationDialog = Nothing;
export const CollaboratorAvatars = Nothing;
export const SharePage = Nothing;

export function useCollabInvite(): void {}

export function useAnalytics() {
  return { track: () => undefined, identify: () => undefined, isEnabled: false };
}
export const AnalyticsEvents = {
  PROJECT_CREATED: "project_created",
  PROJECT_OPENED: "project_opened",
  PROJECT_EXPORTED: "project_exported",
  CLIP_ADDED: "clip_added",
  TEXT_ADDED: "text_added",
  EFFECT_APPLIED: "effect_applied",
  PARTICLE_EFFECT_ADDED: "particle_effect_added",
  TEMPLATE_USED: "template_used",
} as const;

const offline = () => Promise.reject(new Error("Online templates are not part of this editor."));
export class TemplateCloudService {
  listTemplates = () => Promise.resolve([]);
  getTemplate = offline;
  uploadTemplate = offline;
}
export const templateCloudService = new TemplateCloudService();
