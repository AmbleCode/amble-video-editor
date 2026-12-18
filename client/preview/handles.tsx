import { useEffect, useMemo, useRef, useState } from "react";
import { PanResponder, View, type LayoutChangeEvent } from "react-native";
import type { ClipTransform } from "../../shared/features/transform";
import { useCommit } from "../inspector/visual-controls";
import type { Point } from "../render/types";
import { useEditorState, type EditorApi } from "../state";
import { useEditorTheme } from "../theme";
import { useTouch } from "../touch";
import {
  centre,
  handleModel,
  moveBy,
  nudge,
  rotateTo,
  scaleTo,
  withTransform,
  type HandleModel,
} from "./handle-math";

// On-canvas handles for the selected clip: drag the body to move, a corner to scale,
// the round handle to rotate, arrow keys to nudge. The box follows the pointer while
// dragging; ONE set_clip_transform is sent on release (one undo step). The picture itself
// updates when the edit lands. Stream C1 owns this file; layout/preview.tsx mounts it.

const SNAP_PIXELS = 6;
const ROTATE_OFFSET = 24;
const HANDLE = 12;
/** Handle size under a finger. */
const TOUCH_HANDLE = 22;
const NUDGE_IDLE_MS = 350;
const CORNERS = [
  { sx: -1, sy: -1 },
  { sx: 1, sy: -1 },
  { sx: 1, sy: 1 },
  { sx: -1, sy: 1 },
] as const;

type Drag =
  | { kind: "move"; model: HandleModel }
  | { kind: "scale"; model: HandleModel; start: Point }
  | { kind: "rotate"; model: HandleModel; start: Point };

function rotatePoint(x: number, y: number, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  return {
    x: x * Math.cos(angle) - y * Math.sin(angle),
    y: x * Math.sin(angle) + y * Math.cos(angle),
  };
}

export function PreviewHandles({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const handle = useTouch() ? TOUCH_HANDLE : HANDLE;
  const commit = useCommit(api);
  const playing = useEditorState(api.store, (state) => state.playing);
  const playhead = useEditorState(api.store, (state) => state.playhead);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [live, setLive] = useState<ClipTransform | null>(null);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({
    x: null,
    y: null,
  });
  const clip = api.clip;
  const base = useMemo(() => (clip ? handleModel(clip, api.document) : null), [clip, api.document]);
  const model = base && live ? withTransform(base, live) : base;
  const active =
    !!clip &&
    !!model &&
    !playing &&
    playhead >= clip.start - 0.001 &&
    playhead < clip.start + clip.duration;
  const scaleFactor = size.width > 0 ? size.width / api.document.width : 0;

  // Latest values for the long-lived responders.
  const latest = useRef({ base, model, scaleFactor, commit, clipId: clip?.id ?? null });
  latest.current = { base, model, scaleFactor, commit, clipId: clip?.id ?? null };
  const drag = useRef<Drag | null>(null);
  const liveRef = useRef<ClipTransform | null>(null);
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const boxRef = useRef<{ focus?: () => void } | null>(null);

  // Leaving the clip or changing the document drops any half-finished state.
  useEffect(() => {
    liveRef.current = null;
    setLive(null);
    setGuides({ x: null, y: null });
  }, [clip?.id, api.document.revision]);
  useEffect(
    () => () => {
      if (nudgeTimer.current) clearTimeout(nudgeTimer.current);
    },
    [],
  );

  const release = () => {
    const finished = liveRef.current;
    const current = latest.current;
    const started = drag.current;
    drag.current = null;
    setGuides({ x: null, y: null });
    if (!finished || !started || !current.clipId) {
      liveRef.current = null;
      setLive(null);
      return;
    }
    const before = started.model.transform;
    const patch: Record<string, number> = {};
    for (const key of ["x", "y", "scale", "rotation"] as const) {
      if (Math.abs(finished[key] - before[key]) > 1e-9) patch[key] = finished[key];
    }
    liveRef.current = null;
    // Keep showing the dropped box until the edit lands (the revision effect clears it).
    if (Object.keys(patch).length > 0) {
      current.commit({ type: "set_clip_transform", clipId: current.clipId, transform: patch });
      // If the edit is refused or changes nothing, the revision never moves: stop showing it.
      setTimeout(() => {
        if (liveRef.current === null) setLive(null);
      }, 2500);
    } else {
      setLive(null);
    }
  };

  const responders = useMemo(() => {
    const toCanvas = (value: number) => value / (latest.current.scaleFactor || 1);
    const update = (transform: ClipTransform) => {
      liveRef.current = transform;
      setLive(transform);
    };
    const start = (next: Drag) => {
      drag.current = next;
      liveRef.current = null;
      boxRef.current?.focus?.();
    };
    const make = (grant: () => Drag | null, move: (state: Drag, dx: number, dy: number) => void) =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !!latest.current.model,
        onMoveShouldSetPanResponder: () => !!latest.current.model,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          const next = grant();
          if (next) start(next);
        },
        onPanResponderMove: (_event, gesture) => {
          if (drag.current) move(drag.current, gesture.dx, gesture.dy);
        },
        onPanResponderRelease: release,
        onPanResponderTerminate: release,
      });
    return {
      body: make(
        () => (latest.current.model ? { kind: "move", model: latest.current.model } : null),
        (state, dx, dy) => {
          const result = moveBy(state.model, toCanvas(dx), toCanvas(dy), toCanvas(SNAP_PIXELS));
          update({ ...state.model.transform, x: result.x, y: result.y });
          setGuides({ x: result.guideX, y: result.guideY });
        },
      ),
      corner: CORNERS.map((corner) =>
        make(
          () => {
            const currentModel = latest.current.model;
            if (!currentModel) return null;
            const middle = centre(currentModel);
            const half = rotatePoint(
              (corner.sx * currentModel.base.w * currentModel.transform.scale) / 2,
              (corner.sy * currentModel.base.h * currentModel.transform.scale) / 2,
              currentModel.transform.rotation,
            );
            return {
              kind: "scale",
              model: currentModel,
              start: { x: middle.x + half.x, y: middle.y + half.y },
            };
          },
          (state, dx, dy) => {
            if (state.kind !== "scale") return;
            const pointer = { x: state.start.x + toCanvas(dx), y: state.start.y + toCanvas(dy) };
            update({ ...state.model.transform, scale: scaleTo(state.model, state.start, pointer) });
          },
        ),
      ),
      rotate: make(
        () => {
          const currentModel = latest.current.model;
          if (!currentModel) return null;
          const middle = centre(currentModel);
          const arm =
            (currentModel.base.h * currentModel.transform.scale) / 2 + toCanvas(ROTATE_OFFSET);
          const offset = rotatePoint(0, -arm, currentModel.transform.rotation);
          return {
            kind: "rotate",
            model: currentModel,
            start: { x: middle.x + offset.x, y: middle.y + offset.y },
          };
        },
        (state, dx, dy) => {
          if (state.kind !== "rotate") return;
          const pointer = { x: state.start.x + toCanvas(dx), y: state.start.y + toCanvas(dy) };
          update({
            ...state.model.transform,
            rotation: rotateTo(state.model, state.start, pointer),
          });
        },
      ),
    };
    // release reads only refs, so the responders can be created once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setSize((current) =>
      current.width === width && current.height === height ? current : { width, height },
    );
  };

  const onKeyDown = (event: {
    key?: string;
    shiftKey?: boolean;
    preventDefault?(): void;
    nativeEvent?: { key?: string };
  }) => {
    const current = latest.current;
    if (!current.model || !current.clipId) return;
    const key = event.key ?? event.nativeEvent?.key ?? "";
    // Rapid keys accumulate on the transform the previous key produced, not the last render.
    const source = liveRef.current ? withTransform(current.model, liveRef.current) : current.model;
    const next = nudge(source, key, !!event.shiftKey);
    if (!next) return;
    event.preventDefault?.();
    const transform = { ...source.transform, ...next };
    liveRef.current = transform;
    drag.current = { kind: "move", model: drag.current?.model ?? current.model };
    setLive(transform);
    if (nudgeTimer.current) clearTimeout(nudgeTimer.current);
    // Arrow auto-repeat is one undo step: commit when the keys go quiet.
    nudgeTimer.current = setTimeout(release, NUDGE_IDLE_MS);
  };

  if (!active || !model || !clip || scaleFactor === 0) {
    return (
      <View
        pointerEvents="none"
        onLayout={onLayout}
        style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
      />
    );
  }
  const middle = centre(model);
  const boxWidth = Math.max(8, model.base.w * model.transform.scale * scaleFactor);
  const boxHeight = Math.max(8, model.base.h * model.transform.scale * scaleFactor);
  const left = middle.x * scaleFactor - boxWidth / 2;
  const top = middle.y * scaleFactor - boxHeight / 2;
  const accent = theme.colors.accent;
  const keyProps = { onKeyDown } as object;

  return (
    <View
      pointerEvents="box-none"
      onLayout={onLayout}
      style={{ position: "absolute", left: 0, top: 0, right: 0, bottom: 0 }}
    >
      {guides.x !== null ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: guides.x * scaleFactor,
            width: 1,
            backgroundColor: accent,
          }}
        />
      ) : null}
      {guides.y !== null ? (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: guides.y * scaleFactor,
            height: 1,
            backgroundColor: accent,
          }}
        />
      ) : null}
      <View
        ref={boxRef as never}
        nativeID="ve-canvas-move"
        accessible
        focusable
        accessibilityLabel={`Move ${clip.kind === "media" ? "clip" : clip.kind} on canvas`}
        accessibilityHint="Drag to move. Arrow keys nudge by one pixel, shift by ten."
        {...keyProps}
        {...responders.body.panHandlers}
        style={{
          position: "absolute",
          left,
          top,
          width: boxWidth,
          height: boxHeight,
          borderWidth: 1.5,
          borderColor: accent,
          transform: [{ rotate: `${model.transform.rotation}deg` }],
          // A finger drag moves the clip; without this the browser scrolls and cancels it.
          ...({ touchAction: "none" } as object),
        }}
      >
        {CORNERS.map((corner, index) => (
          <View
            key={`${corner.sx},${corner.sy}`}
            accessible
            accessibilityLabel={`Scale handle ${index + 1}`}
            {...responders.corner[index]!.panHandlers}
            style={{
              position: "absolute",
              width: handle,
              height: handle,
              left: corner.sx < 0 ? -handle / 2 - 1 : undefined,
              right: corner.sx > 0 ? -handle / 2 - 1 : undefined,
              top: corner.sy < 0 ? -handle / 2 - 1 : undefined,
              bottom: corner.sy > 0 ? -handle / 2 - 1 : undefined,
              backgroundColor: theme.colors.surface0,
              borderWidth: 2,
              borderColor: accent,
              borderRadius: 3,
            }}
          />
        ))}
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: boxWidth / 2 - 0.5,
            top: -ROTATE_OFFSET,
            width: 1,
            height: ROTATE_OFFSET,
            backgroundColor: accent,
          }}
        />
        <View
          accessible
          accessibilityLabel="Rotate handle"
          {...responders.rotate.panHandlers}
          style={{
            position: "absolute",
            left: boxWidth / 2 - handle / 2 - 1,
            top: -ROTATE_OFFSET - handle / 2,
            width: handle,
            height: handle,
            borderRadius: handle / 2,
            backgroundColor: theme.colors.surface0,
            borderWidth: 2,
            borderColor: accent,
          }}
        />
      </View>
    </View>
  );
}
