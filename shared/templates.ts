import {
  applyEditorOperation,
  type EditContext,
  type EditResult,
  type EditorDocument,
  type SingleEditorOperation,
} from "./editor";

// Original starter templates. A template is a small canvas setting plus a list of core
// operations, applied as one batch (one history step) through the same dispatcher that
// manual and agent edits use. They use only core operations (set_document, add_title), so
// they keep working as features are added, and they never touch media assets.

type TitlePosition = "top" | "middle" | "bottom";

interface TitleSpec {
  text: string;
  start: number;
  duration: number;
  fontSize: number;
  color: string;
  background: string;
  position: TitlePosition;
}

interface TemplateSpec {
  id: string;
  name: string;
  description: string;
  canvas: { width: number; height: number; fps: number; background: string };
  titles: readonly TitleSpec[];
}

function title(
  text: string,
  start: number,
  duration: number,
  position: TitlePosition,
  fontSize: number,
  background: string,
  color = "#ffffff",
): TitleSpec {
  return { text, start, duration, position, fontSize, background, color };
}

const SLIDE_COLORS = ["#1e3a8a", "#065f46", "#7c2d12", "#581c87", "#164e63"] as const;

const SPECS: readonly TemplateSpec[] = [
  {
    id: "intro-title",
    name: "Intro title",
    description: "Wide opener: a big title, then a subtitle line.",
    canvas: { width: 1920, height: 1080, fps: 30, background: "#0b1220" },
    titles: [
      title("Your title here", 0.5, 2.5, "middle", 124, "#1d4ed8"),
      title("A short subtitle", 3, 2.5, "bottom", 56, "#0f172a"),
    ],
  },
  {
    id: "lower-third",
    name: "Lower third",
    description: "A name and role strip near the bottom. Keeps your canvas size.",
    canvas: { width: 0, height: 0, fps: 0, background: "" },
    titles: [title("Name  |  Role", 1, 5, "bottom", 52, "#0f172a")],
  },
  {
    id: "slideshow",
    name: "Slideshow skeleton",
    description: "Five four-second slide cards to lay photos or clips over.",
    canvas: { width: 1920, height: 1080, fps: 30, background: "#000000" },
    titles: SLIDE_COLORS.map((color, index) =>
      title(`Slide ${index + 1}`, index * 4, 4, "middle", 96, color),
    ),
  },
  {
    id: "vertical-short",
    name: "Vertical short",
    description: "9:16 canvas with a hook up top and four caption beats.",
    canvas: { width: 1080, height: 1920, fps: 30, background: "#000000" },
    titles: [
      title("Hook: say it in one line", 0, 2, "top", 84, "#be123c"),
      title("Caption one", 2, 2.5, "bottom", 64, "#0f172a"),
      title("Caption two", 4.5, 2.5, "bottom", 64, "#0f172a"),
      title("Caption three", 7, 2.5, "bottom", 64, "#0f172a"),
      title("Follow for more", 9.5, 2.5, "bottom", 64, "#15803d"),
    ],
  },
  {
    id: "square-promo",
    name: "Square promo",
    description: "1:1 canvas with a headline and a call to action.",
    canvas: { width: 1080, height: 1080, fps: 30, background: "#111827" },
    titles: [
      title("Big announcement", 0.5, 3, "middle", 132, "#7c3aed"),
      title("Learn more", 3.5, 2.5, "bottom", 60, "#16a34a"),
    ],
  },
  {
    id: "outro-card",
    name: "Outro card",
    description: "Closing card with a thank-you and a follow line.",
    canvas: { width: 1920, height: 1080, fps: 30, background: "#0b0b0f" },
    titles: [
      title("Thanks for watching", 0, 3.5, "middle", 110, "#0e7490"),
      title("Find more at your link", 3.5, 2.5, "bottom", 56, "#0f172a"),
    ],
  },
  {
    id: "countdown",
    name: "Countdown",
    description: "3, 2, 1, go: four one-second cards.",
    canvas: { width: 1920, height: 1080, fps: 30, background: "#000000" },
    titles: [
      title("3", 0, 1, "middle", 320, "#b91c1c"),
      title("2", 1, 1, "middle", 320, "#b45309"),
      title("1", 2, 1, "middle", 320, "#4d7c0f"),
      title("Go!", 3, 1.5, "middle", 240, "#0369a1"),
    ],
  },
];

export interface TemplateSummary {
  id: string;
  name: string;
  description: string;
  /** The canvas the template sets, or null when it keeps the project's own canvas. */
  canvas: { width: number; height: number; fps: number } | null;
  duration: number;
  titles: number;
}

function specDuration(spec: TemplateSpec): number {
  return Math.max(...spec.titles.map((entry) => entry.start + entry.duration));
}

function ownsCanvas(spec: TemplateSpec): boolean {
  return spec.canvas.width > 0;
}

export function listTemplates(): TemplateSummary[] {
  return SPECS.map((spec) => ({
    id: spec.id,
    name: spec.name,
    description: spec.description,
    canvas: ownsCanvas(spec)
      ? { width: spec.canvas.width, height: spec.canvas.height, fps: spec.canvas.fps }
      : null,
    duration: specDuration(spec),
    titles: spec.titles.length,
  }));
}

export function templateById(id: string): TemplateSummary | null {
  return listTemplates().find((template) => template.id === id) ?? null;
}

/** The operation set a template applies, in order. Exposed so tests and agents can inspect it. */
export function templateOperations(
  id: string,
  options: { start?: number; applyCanvas?: boolean } = {},
): SingleEditorOperation[] {
  const spec = SPECS.find((candidate) => candidate.id === id);
  if (!spec) throw new Error("VIDEO_EDITOR_TEMPLATE_NOT_FOUND");
  const offset = options.start ?? 0;
  const operations: SingleEditorOperation[] = [];
  if (ownsCanvas(spec) && options.applyCanvas !== false) {
    operations.push({
      type: "set_document",
      width: spec.canvas.width,
      height: spec.canvas.height,
      fps: spec.canvas.fps,
      background: spec.canvas.background,
    });
  }
  for (const entry of spec.titles) {
    operations.push({
      type: "add_title",
      text: entry.text,
      start: Math.round((entry.start + offset) * 1000) / 1000,
      duration: entry.duration,
      fontSize: entry.fontSize,
      color: entry.color,
      background: entry.background,
      position: entry.position,
    });
  }
  return operations;
}

/** Applies a template to a document as one atomic edit (one history step). */
export function applyTemplate(
  document: EditorDocument,
  id: string,
  context: EditContext,
  options: { start?: number; applyCanvas?: boolean } = {},
): EditResult {
  const summary = templateById(id);
  if (!summary) throw new Error("VIDEO_EDITOR_TEMPLATE_NOT_FOUND");
  const start = options.start ?? 0;
  if (!Number.isFinite(start) || start < 0) throw new Error("VIDEO_EDITOR_TIME");
  const result = applyEditorOperation(
    document,
    { type: "batch", operations: templateOperations(id, options) },
    context,
  );
  return { ...result, label: `Apply template ${summary.name}` };
}
