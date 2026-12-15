export interface DomStyle {
  [key: string]: string | number;
}

export interface DomVideo {
  src: string;
  crossOrigin: string | null;
  playsInline: boolean;
  muted: boolean;
  volume: number;
  /** Optional so test doubles need not provide them; every real media element does. */
  playbackRate?: number;
  preservesPitch?: boolean;
  loop: boolean;
  preload: string;
  currentTime: number;
  readonly duration: number;
  readonly videoWidth: number;
  readonly videoHeight: number;
  readonly readyState: number;
  readonly paused: boolean;
  style: DomStyle;
  play(): Promise<void>;
  pause(): void;
  load(): void;
  remove(): void;
  addEventListener(type: string, listener: (event?: unknown) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event?: unknown) => void): void;
}

export interface DomImage {
  src: string;
  readonly naturalWidth: number;
  readonly naturalHeight: number;
  readonly complete: boolean;
  onload: (() => void) | null;
  onerror: (() => void) | null;
  addEventListener(type: "load" | "error", listener: () => void, options?: unknown): void;
  removeEventListener(type: "load" | "error", listener: () => void): void;
}

export interface DomImageData {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface DomCanvasGradient {
  addColorStop(offset: number, color: string): void;
}

/** Anything `drawImage` accepts as a pixel source. */
export type DomDrawSource = DomVideo | DomImage | DomCanvas;

export interface DomCanvasContext {
  fillStyle: string | DomCanvasGradient;
  strokeStyle: string | DomCanvasGradient;
  lineWidth: number;
  lineJoin: string;
  lineCap: string;
  globalAlpha: number;
  /** CSS filter list, for example `blur(4px) brightness(1.2)`. "none" resets it. */
  filter: string;
  globalCompositeOperation: string;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  /** Not available in every engine, so always feature-test before writing it. */
  letterSpacing?: string;
  fillRect(x: number, y: number, width: number, height: number): void;
  strokeRect(x: number, y: number, width: number, height: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  drawImage(source: DomDrawSource, dx: number, dy: number): void;
  drawImage(source: DomDrawSource, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(
    source: DomDrawSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(radians: number): void;
  scale(x: number, y: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  transform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  rect(x: number, y: number, width: number, height: number): void;
  /** Not available in every engine, so always feature-test before calling it. */
  roundRect?(x: number, y: number, width: number, height: number, radii?: number | number[]): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  fill(): void;
  stroke(): void;
  clip(): void;
  measureText(text: string): { width: number };
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  strokeText(text: string, x: number, y: number, maxWidth?: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): DomCanvasGradient;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): DomCanvasGradient;
  getImageData(x: number, y: number, width: number, height: number): DomImageData;
  putImageData(image: DomImageData, x: number, y: number): void;
  createImageData(width: number, height: number): DomImageData;
}

export interface DomCanvas {
  width: number;
  height: number;
  style: DomStyle;
  getContext(type: "2d"): DomCanvasContext | null;
  captureStream(frameRate?: number): DomMediaStream;
  toBlob(callback: (blob: DomBlob | null) => void, type?: string, quality?: number): void;
  remove(): void;
}

export interface DomBlob {
  readonly size: number;
  readonly type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  slice(start: number, end: number): DomBlob;
}

export interface DomFile {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  slice(start: number, end: number): DomFile;
}

export interface DomFileList {
  readonly length: number;
  item(index: number): DomFile | null;
}

export interface DomInput {
  type: string;
  accept: string;
  multiple: boolean;
  files: DomFileList | null;
  onchange: (() => void) | null;
  oncancel: (() => void) | null;
  addEventListener(type: "change" | "cancel", listener: () => void, options?: unknown): void;
  removeEventListener(type: "change" | "cancel", listener: () => void): void;
  click(): void;
  remove(): void;
}

export interface DomAnchor {
  href: string;
  download: string;
  click(): void;
  remove(): void;
}

export interface DomTrack {
  readonly kind: string;
  stop(): void;
  /** Stream F: capture size, when the track reports it. */
  getSettings?(): { width?: number; height?: number };
  /** Stream F: fires when the user ends a screen share from the browser UI. */
  addEventListener?(type: string, listener: () => void): void;
}

export interface DomMediaStream {
  getTracks(): DomTrack[];
  getVideoTracks(): DomTrack[];
  getAudioTracks(): DomTrack[];
  addTrack(track: DomTrack): void;
}

export interface DomAudioParam {
  value: number;
  setValueAtTime(value: number, startTime: number): DomAudioParam;
  linearRampToValueAtTime(value: number, endTime: number): DomAudioParam;
  cancelScheduledValues(startTime: number): DomAudioParam;
  setTargetAtTime(target: number, startTime: number, timeConstant: number): DomAudioParam;
}

export interface DomAudioNode {
  connect(node: DomAudioNode): void;
  disconnect(): void;
}

export interface DomGainNode extends DomAudioNode {
  readonly gain: DomAudioParam;
}

export interface DomBiquadFilterNode extends DomAudioNode {
  type: string;
  readonly frequency: DomAudioParam;
  readonly Q: DomAudioParam;
  readonly gain: DomAudioParam;
}

export interface DomDynamicsCompressorNode extends DomAudioNode {
  readonly threshold: DomAudioParam;
  readonly knee: DomAudioParam;
  readonly ratio: DomAudioParam;
  readonly attack: DomAudioParam;
  readonly release: DomAudioParam;
}

export interface DomStereoPannerNode extends DomAudioNode {
  readonly pan: DomAudioParam;
}

export interface DomAudioBuffer {
  readonly length: number;
  readonly duration: number;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface DomConvolverNode extends DomAudioNode {
  buffer: DomAudioBuffer | null;
  normalize: boolean;
}

export interface DomDelayNode extends DomAudioNode {
  readonly delayTime: DomAudioParam;
}

export interface DomAnalyserNode extends DomAudioNode {
  fftSize: number;
  readonly frequencyBinCount: number;
  getFloatTimeDomainData(array: Float32Array): void;
  getByteTimeDomainData(array: Uint8Array): void;
  getByteFrequencyData(array: Uint8Array): void;
}

export interface DomAudioBufferSourceNode extends DomAudioNode {
  buffer: DomAudioBuffer | null;
  loop: boolean;
  readonly playbackRate: DomAudioParam;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}

export interface DomMediaStreamDestination extends DomAudioNode {
  readonly stream: DomMediaStream;
}

export interface DomAudioContext {
  readonly state: string;
  readonly destination: DomAudioNode;
  readonly currentTime: number;
  readonly sampleRate: number;
  createMediaElementSource(element: DomVideo): DomAudioNode;
  createMediaStreamDestination(): DomMediaStreamDestination;
  /** Stream F: optional so test doubles need not provide it. Used by the recording level meter. */
  createMediaStreamSource?(stream: DomMediaStream): DomAudioNode;
  createGain(): DomGainNode;
  createBiquadFilter(): DomBiquadFilterNode;
  createDynamicsCompressor(): DomDynamicsCompressorNode;
  createStereoPanner(): DomStereoPannerNode;
  createConvolver(): DomConvolverNode;
  createDelay(maxDelayTime?: number): DomDelayNode;
  createAnalyser(): DomAnalyserNode;
  createBuffer(channels: number, length: number, sampleRate: number): DomAudioBuffer;
  createBufferSource(): DomAudioBufferSourceNode;
  decodeAudioData(data: ArrayBuffer): Promise<DomAudioBuffer>;
  resume(): Promise<void>;
  close(): Promise<void>;
}

/** An offline context renders audio faster than real time and resolves to the mixed buffer. */
export interface DomOfflineAudioContext extends DomAudioContext {
  startRendering(): Promise<DomAudioBuffer>;
}

export interface DomOfflineAudioContextConstructor {
  new (channels: number, length: number, sampleRate: number): DomOfflineAudioContext;
}

export interface DomMediaRecorder {
  readonly state: string;
  ondataavailable: ((event: { data: DomBlob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  addEventListener(
    type: "dataavailable",
    listener: (event: { data: DomBlob }) => void,
    options?: unknown,
  ): void;
  addEventListener(type: "stop" | "error", listener: () => void, options?: unknown): void;
  removeEventListener(type: "dataavailable", listener: (event: { data: DomBlob }) => void): void;
  removeEventListener(type: "stop" | "error", listener: () => void): void;
  start(timeslice?: number): void;
  stop(): void;
}

export interface DomMediaRecorderConstructor {
  new (
    stream: DomMediaStream,
    options?: { mimeType?: string; videoBitsPerSecond?: number; audioBitsPerSecond?: number },
  ): DomMediaRecorder;
  isTypeSupported(type: string): boolean;
}

export interface DomDocument {
  createElement(tag: "video"): DomVideo;
  createElement(tag: "canvas"): DomCanvas;
  createElement(tag: "input"): DomInput;
  createElement(tag: "a"): DomAnchor;
  body: { appendChild(element: unknown): void };
}

export interface BrowserWindow {
  document: DomDocument;
  URL: {
    createObjectURL(blob: DomBlob): string;
    revokeObjectURL(url: string): void;
  };
  Blob: new (parts: Array<ArrayBuffer | DomBlob>, options?: { type?: string }) => DomBlob;
  Image: new () => DomImage;
  MediaRecorder?: DomMediaRecorderConstructor;
  AudioContext?: new () => DomAudioContext;
  OfflineAudioContext?: DomOfflineAudioContextConstructor;
  /** Stream F: WebCodecs, used only by the optional faster-than-real-time WebM export. */
  VideoEncoder?: DomVideoEncoderConstructor;
  AudioEncoder?: DomAudioEncoderConstructor;
  VideoFrame?: new (
    source: DomCanvas,
    init: { timestamp: number; duration?: number },
  ) => DomVideoFrame;
  AudioData?: new (init: {
    format: "f32-planar";
    sampleRate: number;
    numberOfFrames: number;
    numberOfChannels: number;
    timestamp: number;
    data: Float32Array;
  }) => DomAudioData;
  /** Stream F: capture devices. Absent on insecure origins and some embedded browsers. */
  navigator?: {
    mediaDevices?: {
      getUserMedia?(constraints: unknown): Promise<DomMediaStream>;
      getDisplayMedia?(constraints?: unknown): Promise<DomMediaStream>;
    };
  };
  /**
   * Reads non-blob media addresses for audio decoding, and checks whether the app serves the
   * caption runtime from its own origin. Never used for blob: addresses: the desktop app's
   * content policy refuses that fetch.
   */
  fetch?(
    url: string,
    init?: { method?: string },
  ): Promise<{
    ok: boolean;
    headers?: { get(name: string): string | null };
    arrayBuffer(): Promise<ArrayBuffer>;
  }>;
  /** The page address, to find files the app serves from its own origin. */
  location?: { href: string };
  requestAnimationFrame(callback: (time: number) => void): number;
  cancelAnimationFrame(id: number): void;
  performance: { now(): number };
  setTimeout(callback: () => void, delay: number): number;
  clearTimeout(id: number): void;
  atob(value: string): string;
  btoa(value: string): string;
}

export function browserWindow(): BrowserWindow | null {
  const candidate = (globalThis as { window?: unknown }).window;
  if (!candidate || typeof candidate !== "object") return null;
  const window = candidate as Partial<BrowserWindow>;
  return window.document && window.URL && window.Blob ? (candidate as BrowserWindow) : null;
}

/** The window's size and whether it is driven by a finger. All false and zero off the web. */
export interface ViewportInfo {
  width: number;
  height: number;
  touch: boolean;
}

/** Scrolls the nearest scrollers just far enough to show `node`. */
export function scrollIntoView(node: unknown): void {
  (
    node as { scrollIntoView?(options: { block: string; inline: string }): void } | null
  )?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}

let coarseQuery: { matches: boolean } | null = null;
let coarseOwner: unknown = null;

/** The primary pointer is a finger. Cheap enough to call from every control. */
export function coarsePointer(): boolean {
  const window = (globalThis as { window?: { matchMedia?(query: string): { matches: boolean } } })
    .window;
  if (!window?.matchMedia) return false;
  if (coarseOwner !== window.matchMedia) {
    coarseOwner = window.matchMedia;
    coarseQuery = window.matchMedia("(pointer: coarse)");
  }
  return Boolean(coarseQuery?.matches);
}

export function viewportInfo(): ViewportInfo {
  const window = (globalThis as { window?: { innerWidth?: number; innerHeight?: number } }).window;
  return {
    width: window?.innerWidth ?? 0,
    height: window?.innerHeight ?? 0,
    touch: coarsePointer(),
  };
}

export function watchViewport(listener: () => void): () => void {
  const window = (
    globalThis as {
      window?: {
        addEventListener?(type: string, listener: () => void): void;
        removeEventListener?(type: string, listener: () => void): void;
      };
    }
  ).window;
  window?.addEventListener?.("resize", listener);
  return () => window?.removeEventListener?.("resize", listener);
}

export function bytesToBase64(bytes: Uint8Array, browser: BrowserWindow): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return browser.btoa(binary);
}

export function base64ToBytes(value: string, browser: BrowserWindow): Uint8Array {
  const binary = browser.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

export function waitFor(
  target: {
    addEventListener(type: string, listener: (event?: unknown) => void): void;
    removeEventListener(type: string, listener: (event?: unknown) => void): void;
  },
  event: string,
  timeoutMs: number,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      target.removeEventListener(event, done);
      reject(new Error("VIDEO_EDITOR_MEDIA_TIMEOUT"));
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      target.removeEventListener(event, done);
      resolve();
    };
    target.addEventListener(event, done);
    target.addEventListener("error", fail);
    function fail() {
      clearTimeout(timer);
      target.removeEventListener(event, done);
      target.removeEventListener("error", fail);
      reject(new Error("VIDEO_EDITOR_MEDIA_FAILED"));
    }
  });
}

export function seekVideo(video: DomVideo, time: number, timeoutMs = 750): Promise<void> {
  if (!Number.isFinite(video.duration) || video.duration <= 0) return Promise.resolve();
  const clamped = Math.max(0, Math.min(video.duration, time));
  if (Math.abs(video.currentTime - clamped) < 0.02) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      video.removeEventListener("seeked", done);
      reject(new Error("VIDEO_EDITOR_SEEK_TIMEOUT"));
    }, timeoutMs);
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener("seeked", done);
      resolve();
    };
    video.addEventListener("seeked", done);
    video.currentTime = clamped;
  });
}

export function downloadBlob(browser: BrowserWindow, blob: DomBlob, name: string): void {
  const anchor = browser.document.createElement("a");
  anchor.href = browser.URL.createObjectURL(blob);
  anchor.download = name;
  anchor.click();
  anchor.remove();
  setTimeout(() => browser.URL.revokeObjectURL(anchor.href), 30_000);
}

// ---------------------------------------------------------------------------------
// Pointer, keyboard and element events (stream A: timeline interaction, shortcuts).
// The editor only runs where `browserWindow()` is non-null, so these are web-only. React
// Native Web forwards `onPointerDown` and friends to the DOM element; the move/up half of
// a drag listens on `window` so it keeps working when the pointer leaves the element.
// ---------------------------------------------------------------------------------

export interface DomRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface DomPointer {
  clientX: number;
  clientY: number;
  pointerId: number;
  /** 0 is the primary button (mouse), touch and pen report 0 too. */
  button: number;
  pointerType: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface DomKeyEvent {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
  target: unknown;
  preventDefault(): void;
  stopPropagation(): void;
}

export interface DomWheelEvent {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  clientX: number;
  clientY: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  preventDefault(): void;
}

/** What the shortcut guard needs to know about an event target. */
export interface DomTargetInfo {
  tag: string;
  editable: boolean;
  role: string | null;
  id: string | null;
}

interface EventSource {
  addEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
  removeEventListener(type: string, listener: (event: never) => void, options?: unknown): void;
}

function eventSource(node: unknown): EventSource | null {
  const candidate = node as Partial<EventSource> | null | undefined;
  return candidate && typeof candidate.addEventListener === "function"
    ? (candidate as EventSource)
    : null;
}

/** Adds a listener to any DOM node (or window) and returns the function that removes it. */
export function listenTo(
  node: unknown,
  type: string,
  listener: (event: never) => void,
  options?: { capture?: boolean; passive?: boolean },
): () => void {
  const source = eventSource(node);
  if (!source) return () => undefined;
  source.addEventListener(type, listener, options);
  return () => source.removeEventListener(type, listener, options);
}

export function listenWindow(
  browser: BrowserWindow,
  type: string,
  listener: (event: never) => void,
  options?: { capture?: boolean; passive?: boolean },
): () => void {
  return listenTo(browser, type, listener, options);
}

/** A React (or DOM) pointer event as plain data. React Native Web's events wrap the DOM one. */
export function readPointer(event: unknown): DomPointer | null {
  const wrapped = event as { nativeEvent?: unknown } | null | undefined;
  const raw = (wrapped?.nativeEvent ?? event) as Partial<DomPointer> | null | undefined;
  if (!raw || typeof raw.clientX !== "number" || typeof raw.clientY !== "number") return null;
  return {
    clientX: raw.clientX,
    clientY: raw.clientY,
    pointerId: typeof raw.pointerId === "number" ? raw.pointerId : 1,
    button: typeof raw.button === "number" ? raw.button : 0,
    pointerType: typeof raw.pointerType === "string" ? raw.pointerType : "mouse",
    shiftKey: !!raw.shiftKey,
    altKey: !!raw.altKey,
    ctrlKey: !!raw.ctrlKey,
    metaKey: !!raw.metaKey,
  };
}

/** The element a React Native Web ref or event currentTarget points at, as a DOM node. */
export function elementRect(node: unknown): DomRect | null {
  const candidate = node as { getBoundingClientRect?: () => DomRect } | null | undefined;
  return candidate && typeof candidate.getBoundingClientRect === "function"
    ? candidate.getBoundingClientRect()
    : null;
}

/** True when `node` is, or is inside, `container`. */
export function containsNode(container: unknown, node: unknown): boolean {
  const candidate = container as { contains?: (other: unknown) => boolean } | null | undefined;
  // `window` and `document` are event targets too but not Nodes (`contains` would throw).
  const isNode = typeof (node as { nodeType?: unknown } | null | undefined)?.nodeType === "number";
  return (
    !!candidate && typeof candidate.contains === "function" && isNode && candidate.contains(node)
  );
}

export function readTarget(node: unknown): DomTargetInfo | null {
  const element = node as
    | {
        tagName?: string;
        isContentEditable?: boolean;
        id?: string;
        getAttribute?: (name: string) => string | null;
      }
    | null
    | undefined;
  if (!element || typeof element.tagName !== "string") return null;
  return {
    tag: element.tagName.toLowerCase(),
    editable: element.isContentEditable === true,
    role: element.getAttribute?.("role") ?? null,
    id: element.id || null,
  };
}

/** The element that currently has keyboard focus, if any. */
export function activeElement(browser: BrowserWindow): unknown {
  return (browser.document as unknown as { activeElement?: unknown }).activeElement ?? null;
}

export interface PointerDragHandlers {
  onMove(pointer: DomPointer): void;
  /** `cancelled` is true for Escape, a pointercancel or the window losing focus. */
  onEnd(pointer: DomPointer | null, cancelled: boolean): void;
}

/**
 * Follows one pointer from its pointerdown until pointerup/cancel/Escape on `window`.
 * Returns a function that stops following without calling `onEnd`.
 */
export function trackPointerDrag(
  browser: BrowserWindow,
  start: Pick<DomPointer, "pointerId">,
  handlers: PointerDragHandlers,
): () => void {
  const offs: Array<() => void> = [];
  let finished = false;
  const stop = () => {
    for (const off of offs.splice(0)) off();
  };
  const finish = (pointer: DomPointer | null, cancelled: boolean) => {
    if (finished) return;
    finished = true;
    stop();
    handlers.onEnd(pointer, cancelled);
  };
  const mine = (event: unknown): DomPointer | null => {
    const pointer = readPointer(event);
    return pointer && pointer.pointerId === start.pointerId ? pointer : null;
  };
  offs.push(
    listenWindow(browser, "pointermove", (event) => {
      const pointer = mine(event);
      if (pointer) handlers.onMove(pointer);
    }),
    listenWindow(browser, "pointerup", (event) => {
      const pointer = mine(event);
      if (pointer) finish(pointer, false);
    }),
    listenWindow(browser, "pointercancel", (event) => {
      const pointer = mine(event);
      if (pointer) finish(pointer, true);
    }),
    listenWindow(browser, "blur", () => finish(null, true)),
    listenWindow(
      browser,
      "keydown",
      (event: never) => {
        if ((event as { key?: string }).key === "Escape") finish(null, true);
      },
      { capture: true },
    ),
  );
  return () => {
    finished = true;
    stop();
  };
}

/** Bounding rectangles of an element's direct children, in document order (the timeline's track rows). */
export function childRects(node: unknown): DomRect[] {
  const candidate = node as { children?: ArrayLike<unknown> } | null | undefined;
  if (!candidate?.children) return [];
  const rects: DomRect[] = [];
  for (let index = 0; index < candidate.children.length; index += 1) {
    const rect = elementRect(candidate.children[index]);
    if (rect) rects.push(rect);
  }
  return rects;
}

// ---------------------------------------------------------------------------------
// Drag and drop (stream F: media bin). Files dragged in from the desktop, and the bin's
// own items dragged out. `listenTo` (above) does the subscription.
// ---------------------------------------------------------------------------------

interface DomDataTransfer {
  types?: readonly string[] | { length: number; [index: number]: string };
  files?: DomFileList | null;
  dropEffect: string;
  effectAllowed: string;
  getData(format: string): string;
  setData(format: string, data: string): void;
}

interface DomDragEvent {
  dataTransfer: DomDataTransfer | null;
  preventDefault(): void;
  stopPropagation(): void;
}

function transferTypes(transfer: DomDataTransfer | null): string[] {
  const types = transfer?.types;
  if (!types) return [];
  return Array.from(types as ArrayLike<string>);
}

/** True when the drag carries files from outside the page. */
export function dragHasFiles(event: unknown): boolean {
  return transferTypes((event as DomDragEvent).dataTransfer).includes("Files");
}

/**
 * Makes `node` accept files dropped from the desktop. `onActive` reports whether a file
 * drag is hovering (for a highlight); `onFiles` receives the dropped files. Returns the
 * function that removes the listeners.
 */
export function attachFileDrop(
  node: unknown,
  handlers: { onActive(active: boolean): void; onFiles(files: DomFile[]): void },
): () => void {
  let depth = 0;
  const offs = [
    listenTo(node, "dragenter", (event: never) => {
      const drag = event as DomDragEvent;
      if (!dragHasFiles(drag)) return;
      drag.preventDefault();
      depth += 1;
      handlers.onActive(true);
    }),
    listenTo(node, "dragover", (event: never) => {
      const drag = event as DomDragEvent;
      if (!dragHasFiles(drag)) return;
      drag.preventDefault();
      if (drag.dataTransfer) drag.dataTransfer.dropEffect = "copy";
    }),
    listenTo(node, "dragleave", (event: never) => {
      if (!dragHasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) handlers.onActive(false);
    }),
    listenTo(node, "drop", (event: never) => {
      const drag = event as DomDragEvent;
      depth = 0;
      handlers.onActive(false);
      if (!dragHasFiles(drag)) return;
      drag.preventDefault();
      const list = drag.dataTransfer?.files;
      const files: DomFile[] = [];
      if (list) {
        for (let index = 0; index < list.length; index += 1) {
          const file = list.item(index);
          if (file) files.push(file);
        }
      }
      if (files.length > 0) handlers.onFiles(files);
    }),
  ];
  return () => offs.forEach((off) => off());
}

/**
 * Marks `node` as a drag source that carries `payload` under `mime` (and as plain text).
 * Returns the function that removes the listener.
 */
export function attachDragSource(node: unknown, mime: string, payload: () => string): () => void {
  const element = node as { setAttribute?(name: string, value: string): void } | null;
  element?.setAttribute?.("draggable", "true");
  return listenTo(node, "dragstart", (event: never) => {
    const transfer = (event as DomDragEvent).dataTransfer;
    if (!transfer) return;
    const data = payload();
    transfer.effectAllowed = "copy";
    transfer.setData(mime, data);
    transfer.setData("text/plain", data);
  });
}

/** Reads a payload dropped from `attachDragSource`; null when the drag carries none. */
export function readDragPayload(event: unknown, mime: string): string | null {
  const transfer = (event as DomDragEvent).dataTransfer;
  if (!transfer || !transferTypes(transfer).includes(mime)) return null;
  return transfer.getData(mime) || null;
}

// ---------------------------------------------------------------------------------
// WebCodecs (stream F). Only the members the fast WebM export uses.
// ---------------------------------------------------------------------------------

export interface DomEncodedChunk {
  readonly type: "key" | "delta";
  /** Microseconds. */
  readonly timestamp: number;
  readonly byteLength: number;
  /** Microseconds; audio encoders report it, video encoders usually do not. */
  readonly duration?: number | null;
  copyTo(destination: Uint8Array): void;
}

export interface DomEncoderMetadata {
  decoderConfig?: { description?: ArrayBuffer | ArrayBufferView };
}

export interface DomVideoFrame {
  close(): void;
}

export interface DomAudioData {
  close(): void;
}

export interface DomVideoEncoderConfig {
  codec: string;
  width: number;
  height: number;
  bitrate: number;
  framerate: number;
  /** H.264 only: `avc` gives length-prefixed samples plus an avcC description (what MP4 needs). */
  avc?: { format: "avc" | "annexb" };
}

export interface DomAudioEncoderConfig {
  codec: string;
  sampleRate: number;
  numberOfChannels: number;
  bitrate: number;
  /** AAC only: `aac` gives raw frames plus an AudioSpecificConfig description (what MP4 needs). */
  aac?: { format: "aac" | "adts" };
}

interface DomEncoderBase<Config, Input> {
  readonly encodeQueueSize: number;
  configure(config: Config): void;
  flush(): Promise<void>;
  close(): void;
  encode(input: Input, options?: { keyFrame?: boolean }): void;
}

export type DomVideoEncoder = DomEncoderBase<DomVideoEncoderConfig, DomVideoFrame>;
export type DomAudioEncoder = DomEncoderBase<DomAudioEncoderConfig, DomAudioData>;

export interface DomVideoEncoderConstructor {
  new (init: {
    output(chunk: DomEncodedChunk, metadata?: DomEncoderMetadata): void;
    error(error: unknown): void;
  }): DomVideoEncoder;
  isConfigSupported(config: DomVideoEncoderConfig): Promise<{ supported?: boolean }>;
}

export interface DomAudioEncoderConstructor {
  new (init: {
    output(chunk: DomEncodedChunk, metadata?: DomEncoderMetadata): void;
    error(error: unknown): void;
  }): DomAudioEncoder;
  isConfigSupported(config: DomAudioEncoderConfig): Promise<{ supported?: boolean }>;
}
