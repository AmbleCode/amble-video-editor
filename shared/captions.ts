// Local auto-captions: what is downloaded, what is shipped, and what the states are.
//
// Nothing here runs recognition. Amble downloads the speech model while it installs the
// add-on (`installFiles` in amble-plugin.json); on an older Amble it is a download the person
// starts. The runtime that
// runs it (a browser build of transformers.js with onnxruntime-web's CPU WebAssembly) ships
// inside this package under vendor/ with its licences and provenance (vendor/PROVENANCE.json).
// Recognition happens in the open panel; audio never leaves the computer.

export interface CaptionModelFile {
  /** Path inside the model repository. */
  name: string;
  bytes: number;
  sha256: string;
}

/** The one model offered. Revision and hashes pin the exact bytes that are accepted. */
export const CAPTION_MODEL = {
  id: "whisper-tiny.en",
  title: "Whisper tiny (English)",
  /** Hugging Face repository the files come from (ONNX conversion of openai/whisper-tiny.en). */
  repository: "Xenova/whisper-tiny.en",
  revision: "79fb389fc764e7c395bd330e9531d9d32ada7049",
  host: "https://huggingface.co",
  /** From the model cards of the conversion and of openai/whisper-tiny.en (no licence file in the repository). */
  licence: "Apache-2.0",
  language: "English",
  files: [
    {
      name: "config.json",
      bytes: 2202,
      sha256: "37a1073be00d19118c06557896c7c148598f4d8277edc0f5bc07c9f5554839f1",
    },
    {
      name: "generation_config.json",
      bytes: 1590,
      sha256: "132c95ba9db45f4498f2eab3fea7c1d6a174005010f8f6b7d20cfd5e9795996b",
    },
    {
      name: "preprocessor_config.json",
      bytes: 339,
      sha256: "a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d",
    },
    {
      name: "tokenizer.json",
      bytes: 2128494,
      sha256: "c6ee8f089220a5b1188f6426456772572671c6141ae007eecb83c6a8349f5deb",
    },
    {
      name: "tokenizer_config.json",
      bytes: 835,
      sha256: "e082c1ad251541bf277967a703252cddd4bb37a71a43737e03d050c22ec08238",
    },
    {
      name: "onnx/encoder_model_quantized.onnx",
      bytes: 10124913,
      sha256: "8cc3c6f8563d1b3fbd2c5af9f64c2bed8b020bc593c402d1ef53b9f08fbf1b90",
    },
    {
      name: "onnx/decoder_model_merged_quantized.onnx",
      bytes: 30727382,
      sha256: "dbb2e063b7fbc41d9803b9698f93ecb035c50cbb3fb87b56cb131e4a5eb99059",
    },
  ] as readonly CaptionModelFile[],
} as const;

/** What the model file is called among the add-on's install files and in its release. */
export function captionInstallName(file: string): string {
  const base = file
    .slice(file.lastIndexOf("/") + 1)
    .replaceAll("_", "-")
    .replace(/^(encoder|decoder)-model/u, "$1");
  return `whisper-${base}`;
}

export const CAPTION_MODEL_BYTES = CAPTION_MODEL.files.reduce((sum, file) => sum + file.bytes, 0);

/** Files under the package's vendor/ folder the panel loads to run the model. */
export const CAPTION_RUNTIME_FILES = [
  "transformers-lyre.js",
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
] as const;
export type CaptionRuntimeFile = (typeof CAPTION_RUNTIME_FILES)[number];

export type CaptionModelStatus = "missing" | "downloading" | "ready" | "failed";

export interface CaptionModelState {
  status: CaptionModelStatus;
  /** Bytes of the model already stored (all files while ready). */
  bytesDone: number;
  bytesTotal: number;
  /** The file being fetched while downloading. */
  file: string | null;
  /** A `VIDEO_EDITOR_CAPTION_*` code after a failure. */
  error: string | null;
}

/** Longest stretch of audio recognised in one go; the panel recognises a clip, not a project. */
export const CAPTION_MAX_CLIP_SECONDS = 1800;
/** Whisper models take 16 kHz mono. */
export const CAPTION_SAMPLE_RATE = 16_000;
