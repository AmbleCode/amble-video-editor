import { useEffect, useMemo, useState } from "react";
import type { EditorOperation, SingleEditorOperation, VideoClip } from "../../shared/editor";
import { COLOR, NUMERIC, numberDraft } from "../format";

/** Text the user is typing for the selected clip; applied together by "Apply clip". */
export interface ClipDraftValues {
  start: string;
  length: string;
  inPoint: string;
  opacity: string;
  volume: string;
  title: string;
  fontSize: string;
  titleColor: string;
  titlePosition: "top" | "middle" | "bottom";
}

export interface ClipDraft extends ClipDraftValues {
  set(patch: Partial<ClipDraftValues>): void;
}

export function draftFromClip(clip: VideoClip | null): ClipDraftValues {
  return {
    start: clip ? String(clip.start) : "0",
    length: clip ? String(clip.duration) : "0",
    inPoint: clip ? String(clip.inPoint) : "0",
    opacity: clip ? String(clip.opacity) : "1",
    volume: clip ? String(clip.volume) : "1",
    title: clip?.kind === "title" ? clip.title.text : "",
    fontSize: clip?.kind === "title" ? String(clip.title.fontSize) : "64",
    titleColor: clip?.kind === "title" ? clip.title.color : "#ffffff",
    titlePosition: clip?.kind === "title" ? clip.title.position : "bottom",
  };
}

/** Draft state for the selected clip. It resets only when a different clip is selected. */
export function useClipDraft(clip: VideoClip | null): ClipDraft {
  const [values, setValues] = useState<ClipDraftValues>(() => draftFromClip(clip));
  useEffect(() => {
    setValues(draftFromClip(clip));
  }, [clip?.id]);
  return useMemo(
    () => ({ ...values, set: (patch) => setValues((current) => ({ ...current, ...patch })) }),
    [values],
  );
}

export function draftValidity(clip: VideoClip, draft: ClipDraftValues) {
  const numbersValid = [
    draft.start,
    draft.length,
    draft.inPoint,
    draft.opacity,
    draft.volume,
  ].every((value) => NUMERIC.test(value));
  const titleValid =
    clip.kind !== "title" || (NUMERIC.test(draft.fontSize) && COLOR.test(draft.titleColor));
  return { numbersValid, titleValid };
}

/** The edit "Apply clip" sends: one operation, a batch, or null when nothing changed. */
export function buildClipOperation(
  clip: VideoClip,
  draft: ClipDraftValues,
): EditorOperation | null {
  const nextStart = numberDraft(draft.start, clip.start);
  const nextLength = numberDraft(draft.length, clip.duration);
  const operations: SingleEditorOperation[] = [];
  if (nextStart !== clip.start) {
    operations.push({ type: "move_clip", clipId: clip.id, start: nextStart });
  }
  if (
    nextLength !== clip.duration ||
    (clip.kind === "media" && numberDraft(draft.inPoint, clip.inPoint) !== clip.inPoint)
  ) {
    operations.push({
      type: "trim_clip",
      clipId: clip.id,
      inPoint: clip.kind === "media" ? numberDraft(draft.inPoint, clip.inPoint) : 0,
      duration: nextLength,
    });
  }
  if (
    numberDraft(draft.opacity, clip.opacity) !== clip.opacity ||
    (clip.kind === "media" && numberDraft(draft.volume, clip.volume) !== clip.volume)
  ) {
    operations.push({
      type: "set_clip",
      clipId: clip.id,
      opacity: numberDraft(draft.opacity, clip.opacity),
      ...(clip.kind === "media" ? { volume: numberDraft(draft.volume, clip.volume) } : {}),
    });
  }
  if (clip.kind === "title") {
    operations.push({
      type: "set_title",
      clipId: clip.id,
      text: draft.title.trim() || clip.title.text,
      fontSize: numberDraft(draft.fontSize, clip.title.fontSize),
      color: draft.titleColor,
      position: draft.titlePosition,
    });
  }
  if (operations.length === 1) return operations[0]!;
  if (operations.length > 1) return { type: "batch", operations };
  return null;
}
