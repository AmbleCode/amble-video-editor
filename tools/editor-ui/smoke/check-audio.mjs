// Inspects the audio files the smoke run exported: the codec and container FFmpeg's probe finds,
// that every sample decodes, and that the sound is not silence. Needs ffmpeg and ffprobe.
//
//   node tools/editor-ui/smoke/check-audio.mjs <smoke folder>
import { spawnSync } from "node:child_process";
import path from "node:path";

const EXPECTED = {
  wav: { codec: "pcm_s16le", container: "wav" },
  mp3: { codec: "mp3", container: "mp3" },
  aac: { codec: "aac", container: "aac" },
  flac: { codec: "flac", container: "flac" },
  ogg: { codec: "opus", container: "ogg" },
};

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.error ?? result.stderr}`);
  return result;
}

const failures = [];
for (const [format, expected] of Object.entries(EXPECTED)) {
  const file = path.join(process.argv[2], `audio-export.${format}`);
  try {
    const probe = JSON.parse(
      run("ffprobe", ["-v", "error", "-of", "json", "-show_streams", "-show_format", file]).stdout,
    );
    const [stream] = probe.streams;
    const container = probe.format.format_name;
    const duration = Number(probe.format.duration);
    const decode = run("ffmpeg", ["-hide_banner", "-xerror", "-i", file, "-af", "volumedetect", "-f", "null", "-"]);
    const peak = Number(/max_volume: (-?[\d.]+) dB/u.exec(decode.stderr)?.[1]);
    const found = `${format}: ${stream.codec_name} in ${container}, ${stream.sample_rate} Hz, ${stream.channels} ch, ${duration.toFixed(2)} s, peak ${peak} dB`;
    console.log(found);
    if (stream.codec_name !== expected.codec || container !== expected.container) {
      throw new Error(`expected ${expected.codec} in ${expected.container}`);
    }
    if (!(duration > 1)) throw new Error("no duration");
    if (!(peak > -60)) throw new Error("silent");
  } catch (error) {
    failures.push(`${format}: ${error.message}`);
  }
}
if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
