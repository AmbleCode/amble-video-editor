import { useRpc } from "@amble/plugin/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  cancelCaptionModelDownload,
  deleteCaptionModel,
  getCaptionStatus,
  readCaptionAsset,
  startCaptionModelDownload,
  type CaptionStatus,
} from "../../shared/actions";
import { CAPTION_MAX_CLIP_SECONDS, CAPTION_SAMPLE_RATE } from "../../shared/captions";
import { sourceSpan } from "../../shared/features/speed";
import { MAX_SUBTITLE_CUES } from "../../shared/features/subtitles";
import { decodeUrl } from "../audio/decode";
import { getWaveformSource } from "../audio/waveform";
import { browserWindow } from "../dom";
import { errorCode, friendlyError, seconds } from "../format";
import { silenceBlocker } from "../silence/analyze";
import type { EditorApi } from "../state";
import { useEditorTheme, useStyles } from "../theme";
import { Action } from "../ui";
import {
  captionOperation,
  captionRoom,
  chunksToCues,
  clipAudioSlice,
  type CaptionCue,
} from "./cues";
import { captionSupport, createCaptionEngine, type CaptionEngine } from "./engine";

type Run =
  | { kind: "idle" }
  | { kind: "loading"; phase: "runtime" | "model" | "starting"; fraction: number }
  | { kind: "decoding" }
  | { kind: "recognising"; fraction: number }
  | { kind: "done"; cues: CaptionCue[]; clipKey: string }
  | { kind: "error"; code: string };

const mib = (bytes: number) =>
  `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MiB`;

function Bar({ fraction, label }: { fraction: number; label: string }) {
  const theme = useEditorTheme();
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100) }}
      style={{
        height: 6,
        borderRadius: 3,
        backgroundColor: theme.colors.surface2,
        overflow: "hidden",
      }}
    >
      <View
        style={{
          height: 6,
          width: `${Math.max(2, Math.min(100, fraction * 100))}%`,
          backgroundColor: theme.colors.accent,
        }}
      />
    </View>
  );
}

/**
 * Local auto-captions for the selected clip. The speech model is a one-time, consented
 * download; recognition runs in this panel and the audio never leaves the computer. The
 * result is reviewed, then added with `add_subtitle` as one undo step.
 */
export function AutoCaptions({ api }: { api: EditorApi }) {
  const theme = useEditorTheme();
  const styles = useStyles(theme);
  const getStatus = useRpc(getCaptionStatus);
  const startDownload = useRpc(startCaptionModelDownload);
  const cancelDownload = useRpc(cancelCaptionModelDownload);
  const removeModel = useRpc(deleteCaptionModel);
  const readAsset = useRpc(readCaptionAsset);
  const [status, setStatus] = useState<CaptionStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [run, setRun] = useState<Run>({ kind: "idle" });
  const engineRef = useRef<CaptionEngine | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runId = useRef(0);
  const browser = browserWindow();
  const support = captionSupport(browser);
  const scope = api.scope;

  const refresh = useCallback(async () => {
    try {
      setStatus(await getStatus(scope));
      setStatusError(null);
    } catch (failure) {
      setStatusError(errorCode(failure));
    }
  }, [getStatus, scope]);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  const downloading = status?.state.status === "downloading";
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => void refresh(), 600);
    return () => clearInterval(timer);
  }, [downloading, refresh]);
  useEffect(
    () => () => {
      runId.current += 1;
      abortRef.current?.abort();
      engineRef.current?.dispose();
      engineRef.current = null;
    },
    [],
  );

  const clip = api.clip?.kind === "media" ? api.clip : null;
  const asset = clip
    ? api.document.assets.find((candidate) => candidate.id === clip.assetId)
    : undefined;
  const clipKey = clip
    ? `${clip.id}|${clip.start}|${clip.duration}|${clip.inPoint}|${clip.speed ?? 1}|${clip.assetId}`
    : "";
  const blocker = clip
    ? (silenceBlocker(asset, clip) ??
      (sourceSpan({ duration: clip.duration, speed: clip.speed }) > CAPTION_MAX_CLIP_SECONDS
        ? "VIDEO_EDITOR_CAPTION_TOO_LONG"
        : null))
    : null;
  const busy = run.kind === "loading" || run.kind === "decoding" || run.kind === "recognising";
  const stale = run.kind === "done" && run.clipKey !== clipKey;

  const generate = async () => {
    if (!clip || !asset || !browser) return;
    const source = getWaveformSource();
    if (!source) return setRun({ kind: "error", code: "VIDEO_EDITOR_CAPTION_UNSUPPORTED" });
    const mine = ++runId.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const live = () => runId.current === mine;
    try {
      setRun({ kind: "loading", phase: "runtime", fraction: 0 });
      engineRef.current ??= createCaptionEngine({
        browser,
        read: (input) => readAsset({ ...scope, ...input }),
      });
      const engine = engineRef.current;
      await engine.load((progress) => {
        if (live()) setRun({ kind: "loading", ...progress });
      }, controller.signal);
      if (!live()) return;
      setRun({ kind: "decoding" });
      const buffer = await decodeUrl(browser, await source.resolve(asset), CAPTION_SAMPLE_RATE);
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
        buffer.getChannelData(index),
      );
      const audio = clipAudioSlice(channels, buffer.sampleRate, clip);
      if (!live()) return;
      setRun({ kind: "recognising", fraction: 0 });
      const chunks = await engine.transcribe(audio, {
        signal: controller.signal,
        onProgress: (fraction) => {
          if (live()) setRun({ kind: "recognising", fraction });
        },
      });
      if (!live()) return;
      setRun({ kind: "done", cues: chunksToCues(chunks, clip), clipKey });
    } catch (failure) {
      if (!live()) return;
      const code = errorCode(failure);
      setRun(
        code === "VIDEO_EDITOR_CAPTION_CANCELLED" ? { kind: "idle" } : { kind: "error", code },
      );
      // A model deleted elsewhere, or a host that changed, shows up in the status.
      void refresh();
    }
  };
  const cancel = () => {
    abortRef.current?.abort();
    runId.current += 1;
    setRun({ kind: "idle" });
  };

  const state = status?.state;
  const existing = api.document.subtitles?.length ?? 0;
  const room = captionRoom(existing);

  let body;
  if (!support.ok) {
    body = <Text style={styles.muted}>{friendlyError(support.reason)}</Text>;
  } else if (statusError) {
    body = (
      <>
        <Text style={styles.danger}>{friendlyError(statusError)}</Text>
        <Action label="Try again" onPress={() => void refresh()} />
      </>
    );
  } else if (!status) {
    body = <Text style={styles.muted}>Checking for the speech model...</Text>;
  } else if (status.runtime === "unavailable") {
    body = (
      <Text style={styles.muted}>
        {friendlyError(status.runtimeReason ?? "VIDEO_EDITOR_CAPTION_RUNTIME_MISSING")}
      </Text>
    );
  } else if (state?.status === "downloading") {
    body = (
      <>
        <Bar
          fraction={state.bytesTotal ? state.bytesDone / state.bytesTotal : 0}
          label="Model download"
        />
        <Text style={styles.muted}>
          Downloading {mib(state.bytesDone)} of {mib(state.bytesTotal)}
          {state.file ? ` (${state.file.split("/").pop()})` : ""}
        </Text>
        <Action
          label="Cancel download"
          onPress={() => {
            void cancelDownload(scope).then((result) => {
              setStatus(result);
              return result;
            });
          }}
        />
      </>
    );
  } else if (state?.status !== "ready") {
    body = (
      <>
        <Text style={styles.muted}>
          Captions are made on this computer with {status.model.title} ({mib(status.model.bytes)}),
          which is not installed. It downloads once from {status.model.host.replace("https://", "")}{" "}
          ({status.model.repository}, {status.model.licence} licence) and is stored by Amble. Your
          audio is never uploaded.
        </Text>
        {state?.status === "failed" ? (
          <Text style={styles.danger}>
            {friendlyError(state.error ?? "VIDEO_EDITOR_CAPTION_DOWNLOAD")}
          </Text>
        ) : null}
        <Action
          primary
          label={
            state?.status === "failed"
              ? `Retry download (${mib(status.model.bytes)})`
              : `Download model (${mib(status.model.bytes)})`
          }
          onPress={() => {
            void startDownload({ ...scope, consent: true })
              .then((result) => {
                setStatus(result);
                return result;
              })
              .catch((failure: unknown) => setStatusError(errorCode(failure)));
          }}
        />
      </>
    );
  } else {
    body = (
      <>
        {!clip ? (
          <Text style={styles.muted}>
            Select a video or audio clip on the timeline to caption its speech.
          </Text>
        ) : null}
        {blocker ? <Text style={styles.muted}>{friendlyError(blocker)}</Text> : null}
        {clip && !blocker && !busy && run.kind !== "done" ? (
          <Action primary label="Generate captions" onPress={() => void generate()} />
        ) : null}
        {run.kind === "loading" ? (
          <>
            <Bar fraction={run.fraction} label="Loading" />
            <Text style={styles.muted}>
              {run.phase === "runtime"
                ? "Loading the recogniser"
                : run.phase === "model"
                  ? "Loading the model"
                  : "Starting"}
              ...
            </Text>
          </>
        ) : null}
        {run.kind === "decoding" ? (
          <Text style={styles.muted}>Reading the clip&apos;s audio...</Text>
        ) : null}
        {run.kind === "recognising" ? (
          <>
            <Bar fraction={run.fraction} label="Recognising speech" />
            <Text style={styles.muted}>
              Recognising speech ({Math.round(run.fraction * 100)}%)...
            </Text>
          </>
        ) : null}
        {busy ? <Action label="Cancel" onPress={cancel} /> : null}
        {run.kind === "error" ? (
          <>
            <Text style={styles.danger}>{friendlyError(run.code)}</Text>
            {clip && !blocker ? <Action label="Try again" onPress={() => void generate()} /> : null}
          </>
        ) : null}
        {run.kind === "done" && !stale ? (
          run.cues.length === 0 ? (
            <>
              <Text style={styles.muted}>No speech was found in this clip.</Text>
              <Action label="Dismiss" onPress={() => setRun({ kind: "idle" })} />
            </>
          ) : (
            <>
              <Text style={styles.muted}>
                {run.cues.length} caption{run.cues.length === 1 ? "" : "s"} found. Review, then add
                them to the project.
              </Text>
              {run.cues.slice(0, 4).map((cue) => (
                <Text
                  key={`${cue.start}-${cue.text}`}
                  numberOfLines={1}
                  style={[styles.text, { fontSize: 12 }]}
                >
                  {seconds(cue.start)} {cue.text}
                </Text>
              ))}
              {run.cues.length > 4 ? (
                <Text style={styles.muted}>and {run.cues.length - 4} more</Text>
              ) : null}
              {run.cues.length > room ? (
                <Text style={styles.danger}>
                  The project holds at most {MAX_SUBTITLE_CUES} captions and has {existing}. Remove
                  some first.
                </Text>
              ) : null}
              <View style={styles.row}>
                <Action
                  primary
                  label={`Add ${run.cues.length} caption${run.cues.length === 1 ? "" : "s"}`}
                  disabled={run.cues.length > room || !!api.store.get().busy}
                  onPress={() => {
                    api.apply(captionOperation(run.cues));
                    setRun({ kind: "idle" });
                  }}
                />
                <Action label="Discard" onPress={() => setRun({ kind: "idle" })} />
              </View>
            </>
          )
        ) : null}
        {stale ? (
          <Text style={styles.muted}>The clip changed. Generate captions again.</Text>
        ) : null}
        {!busy ? (
          <Action
            label="Remove model"
            onPress={() => {
              engineRef.current?.dispose();
              engineRef.current = null;
              void removeModel(scope).then((result) => {
                setStatus(result);
                return result;
              });
            }}
          />
        ) : null}
      </>
    );
  }

  return (
    <View style={[styles.section, { gap: 6 }]}>
      <Text style={styles.text}>Auto-captions</Text>
      {body}
    </View>
  );
}
