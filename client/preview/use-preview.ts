import { setScopeCanvas } from "../scopes/source";
import { useCallback, useEffect, useRef, useState } from "react";
import { projectDuration, type EditorDocument } from "../../shared/editor";
import { CompositionEngine } from "../composition";
import type { BrowserWindow, DomCanvas } from "../dom";
import type { AssetUrls } from "../media";

export interface PreviewHost {
  appendChild(child: unknown): void;
}

/**
 * Owns the preview canvas and the composition engine: attaches a canvas to the host
 * element, keeps the engine in step with the document, renders a still frame whenever
 * the playhead or revision changes, and runs the playback loop.
 */
export function usePreview(input: {
  browser: BrowserWindow | null;
  assetUrls: AssetUrls | null;
  document: EditorDocument | undefined;
  playhead: number;
  playing: boolean;
  setPlayhead(time: number): void;
  setPlaying(playing: boolean): void;
}) {
  const { browser, assetUrls, document, playhead, playing, setPlayhead, setPlaying } = input;
  // The host element only exists once the full editor is on screen, so it lives in state:
  // attaching the canvas must re-run when it appears or the layout remounts it.
  const [host, setHost] = useState<PreviewHost | null>(null);
  const [engineReady, setEngineReady] = useState(false);
  const canvasRef = useRef<DomCanvas | null>(null);
  const engineRef = useRef<CompositionEngine | null>(null);
  const engineUrlsRef = useRef<unknown>(null);
  const playheadRef = useRef(0);
  const duration = document ? projectDuration(document) : 0;

  useEffect(() => {
    playheadRef.current = playhead;
  }, [playhead]);

  const hostRef = useCallback((node: unknown) => {
    setHost(node as PreviewHost | null);
  }, []);

  useEffect(() => {
    if (!browser || !assetUrls || !host) return;
    const canvas = browser.document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    host.appendChild(canvas);
    canvasRef.current = canvas;
    setScopeCanvas(canvas);
    return () => {
      canvas.remove();
      canvasRef.current = null;
      setScopeCanvas(null);
    };
  }, [assetUrls, browser, host]);

  useEffect(() => {
    if (!browser || !canvasRef.current || !document || !assetUrls) return;
    const canvas = canvasRef.current;
    if (canvas.width !== document.width) canvas.width = document.width;
    if (canvas.height !== document.height) canvas.height = document.height;
    let engine = engineRef.current;
    if (engine && engineUrlsRef.current !== assetUrls) {
      engine.dispose();
      engine = null;
      engineRef.current = null;
    }
    if (!engine) {
      engine = new CompositionEngine({
        document,
        resolveUrl: (asset) => assetUrls.resolve(asset),
        browser,
      });
      engineRef.current = engine;
      engineUrlsRef.current = assetUrls;
      setEngineReady(true);
    } else {
      engine.setDocument(document);
    }
  }, [assetUrls, browser, document, host]);

  useEffect(() => {
    return () => {
      engineRef.current?.dispose();
      engineRef.current = null;
      assetUrls?.dispose();
    };
  }, [assetUrls]);

  const renderAt = useCallback(async (time: number, isPlaying: boolean): Promise<void> => {
    const engine = engineRef.current;
    const canvas = canvasRef.current;
    if (!engine || !canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    await engine.syncPlayback(time, isPlaying);
    await engine.render(context, time, canvas.width, canvas.height, isPlaying);
  }, []);

  useEffect(() => {
    if (!engineReady || playing || !browser) return;
    void renderAt(playhead, false).catch(() => undefined);
  }, [browser, engineReady, host, playhead, playing, renderAt, document?.revision]);

  useEffect(() => {
    if (!playing || !engineReady || !browser || !document) return;
    const startedAt = browser.performance.now();
    const base = playheadRef.current >= duration ? 0 : playheadRef.current;
    let frame = 0;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      const elapsed = (browser.performance.now() - startedAt) / 1000;
      const time = Math.min(duration, base + elapsed);
      setPlayhead(time);
      await renderAt(time, true).catch(() => undefined);
      if (time >= duration) {
        setPlaying(false);
        return;
      }
      frame = browser.requestAnimationFrame(() => void tick());
    };
    frame = browser.requestAnimationFrame(() => void tick());
    return () => {
      cancelled = true;
      browser.cancelAnimationFrame(frame);
      engineRef.current?.pause();
    };
  }, [
    browser,
    document?.revision,
    duration,
    engineReady,
    playing,
    renderAt,
    setPlayhead,
    setPlaying,
  ]);

  return { hostRef, engineReady, duration };
}
