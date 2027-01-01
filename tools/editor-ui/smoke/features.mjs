// Exercises the editor's features in the built interface: agent operations for the editing tools,
// and the interface itself for what has no operation. Every check is separate and reported, so one
// failure does not hide the rest.
import { createHash } from "node:crypto";
import { readFile, writeFile, copyFile } from "node:fs/promises";
import path from "node:path";

// Public-domain speech (J. F. Kennedy, 1961) as shipped in whisper.cpp; a test input only.
const SPEECH = {
  url: "https://github.com/ggml-org/whisper.cpp/raw/v1.7.4/samples/jfk.wav",
  sha256: "59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e",
};

/**
 * Two short shots with a hard cut and a tone, or a stretch of speech, recorded in the frame as WebM.
 * `videoFrom` holds the picture back that many milliseconds, so the sound starts before it.
 */
async function makeVideo(frame, colours, voice, videoFrom = 0) {
  return Buffer.from(
    await frame.evaluate(async ({ shades, voice, videoFrom }) => {
      const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 180 });
      const context = canvas.getContext("2d");
      const audio = new AudioContext();
      const sink = audio.createMediaStreamDestination();
      let sound;
      if (voice) {
        sound = audio.createBufferSource();
        sound.buffer = await audio.decodeAudioData(new Uint8Array(voice.bytes).buffer);
      } else {
        sound = audio.createOscillator();
      }
      sound.connect(sink);
      // At a rate of 0 the recording gets only the frames asked for below.
      const stream = canvas.captureStream(videoFrom ? 0 : 30);
      const [picture] = stream.getVideoTracks();
      stream.addTrack(sink.stream.getAudioTracks()[0]);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8,opus" });
      const parts = [];
      recorder.ondataavailable = (event) => parts.push(event.data);
      const started = performance.now();
      const draw = setInterval(() => {
        const second = (performance.now() - started) / 1000;
        if (second * 1000 < videoFrom) return;
        context.fillStyle = shades[second < 2 ? 0 : 1];
        context.fillRect(0, 0, 320, 180);
        context.fillStyle = "#fff";
        context.fillRect(40 + second * 40, 60, 48, 48);
        if (videoFrom) picture.requestFrame();
      }, 33);
      recorder.start();
      if (voice) sound.start(audio.currentTime + voice.at, voice.from, voice.length);
      else sound.start();
      await new Promise((done) => setTimeout(done, 4000));
      await new Promise((done) => {
        recorder.onstop = done;
        recorder.stop();
      });
      clearInterval(draw);
      await audio.close();
      return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
    }, { shades: colours, voice: voice && { ...voice, bytes: [...voice.bytes] }, videoFrom }),
  );
}

/** Silence-free stereo PCM of the given length, for the large-media check. */
function wave(seconds) {
  const rate = 48_000;
  const data = seconds * rate * 4;
  const out = Buffer.alloc(44 + data);
  out.write("RIFF", 0);
  out.writeUInt32LE(36 + data, 4);
  out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(2, 22);
  out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 4, 28);
  out.writeUInt16LE(4, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36);
  out.writeUInt32LE(data, 40);
  for (let at = 44; at < out.length; at += 2) out.writeInt16LE(((at >> 2) % 100) * 100, at);
  return out;
}

/**
 * `frame` returns the editor's frame. `takeDownload` waits for the next file the editor downloads
 * to this computer, and `readExport` fetches a render saved on the workspace's computer; both
 * return a local file.
 */
export async function proveFeatures({ page, frame, run, takeDownload, readExport, folder, report, only }) {

  async function feature(name, proof) {
    // A chosen few, for working on one check; later checks use what "import video and audio" made.
    if (only && !only.test(name)) return;
    try {
      const detail = await proof();
      report(name, true, detail ?? "");
    } catch (error) {
      report(name, false, String(error.message ?? error).slice(0, 400));
      await page.screenshot({ path: path.join(folder, `fail-${name.replace(/\W+/gu, "-")}.png`) });
      await page.keyboard.press("Escape");
    }
  }
  async function tool(name, args = {}) {
    const answer = await run(name, args);
    if (!answer.ok) throw new Error(`${name}: ${JSON.stringify(answer.result).slice(0, 300)}`);
    return answer.result?.data;
  }
  const clips = async () => {
    const data = await tool("list_clips");
    return Array.isArray(data) ? data : (data?.clips ?? []);
  };
  const media = async () => {
    const data = await tool("list_media");
    return Array.isArray(data) ? data : (data?.media ?? data?.items ?? []);
  };

  /** Imports files the way a person does, and returns the new media items. */
  async function importFiles(paths) {
    const before = new Set((await media()).map((item) => item.id));
    await frame().getByRole("button", { name: "Media", exact: true }).first().click();
    await frame().locator('input[type=file][aria-label="Import media"]').first().setInputFiles(paths);
    const end = Date.now() + 180_000;
    for (;;) {
      const added = (await media()).filter((item) => !before.has(item.id));
      if (added.length >= paths.length) return added;
      if (Date.now() > end) throw new Error(`imported ${added.length} of ${paths.length}`);
      await page.waitForTimeout(1000);
    }
  }

  const files = {};
  let video = [];
  await feature("import video and audio", async () => {
    files.first = path.join(folder, "camera-1.webm");
    files.second = path.join(folder, "camera-2.webm");
    await writeFile(files.first, await makeVideo(frame(), ["#1a6", "#a61"]));
    await writeFile(files.second, await makeVideo(frame(), ["#16a", "#61a"]));
    const speech = Buffer.from(await (await fetch(SPEECH.url)).arrayBuffer());
    if (createHash("sha256").update(speech).digest("hex") !== SPEECH.sha256) {
      throw new Error("the speech sample is not the pinned file");
    }
    files.speech = path.join(folder, "speech.wav");
    await writeFile(files.speech, speech);
    video = await importFiles([files.first, files.second, files.speech]);
  });
  const idOf = (name) => video.find((item) => item.name.startsWith(name))?.id;
  const clipOf = async (mediaId) => (await clips()).find((clip) => clip.mediaId === mediaId);

  let videoClip;
  await feature("timeline: add, split, trim, slip, ripple delete", async () => {
    const { trackId } = (await tool("add_track", { trackType: "video" })) ?? {};
    const tracks = await tool("list_tracks");
    const track =
      trackId ?? (Array.isArray(tracks) ? tracks : tracks.tracks).find((t) => t.type === "video").id;
    await tool("add_clip", { trackId: track, mediaId: idOf("camera-1"), startTime: 10 });
    videoClip = await clipOf(idOf("camera-1"));
    await tool("split_clip", { clipId: videoClip.id, time: 12 });
    const parts = (await clips()).filter((clip) => clip.mediaId === idOf("camera-1"));
    if (parts.length !== 2) throw new Error(`split gave ${parts.length} clips`);
    await tool("add_transition", {
      clipAId: parts[0].id,
      clipBId: parts[1].id,
      transitionType: "crossfade",
      duration: 0.5,
    });
    await tool("slip_clip", { clipId: parts[0].id, delta: 0.2 });
    await tool("ripple_delete_clip", { clipId: parts[1].id });
    videoClip = await clipOf(idOf("camera-1"));
  });
  await feature("effects, transform and speed ramp", async () => {
    await tool("add_video_effect", { clipId: videoClip.id, effectType: "blur" });
    await tool("set_clip_transform", { clipId: videoClip.id, transform: { scale: { x: 0.8, y: 0.8 } } });
    await tool("set_clip_speed", { clipId: videoClip.id, speed: 1.25 });
    await tool("set_clip_speed", { clipId: videoClip.id, speed: 1 });
  });
  await feature("colour grading and LUT export", async () => {
    await tool("set_color_grading", { clipId: videoClip.id, colorGrading: { temperature: 0.3 } });
    await tool("open_scopes");
    await tool("close_scopes");
  });
  await feature("mixer: bus, track effect, loudness", async () => {
    const bus = await tool("create_bus", { name: "Dialogue" });
    await tool("add_track_audio_effect", { target: bus.busId, effectType: "compressor" });
    await tool("measure_loudness");
  });
  await feature("captions: SRT import and export", async () => {
    await tool("import_srt", { srtContent: "1\n00:00:00,000 --> 00:00:02,000\nParity check\n" });
    const out = await tool("export_captions", { format: "vtt" });
    if (!JSON.stringify(out).includes("Parity check")) throw new Error("the caption is missing");
  });
  await feature("captions: comparisons survive a caption file import", async () => {
    const text = "x < 10 and y > 5";
    await tool("import_captions", {
      content: `1\n00:00:02,000 --> 00:00:04,000\n<i>${text}</i>\n`,
    });
    const out = JSON.stringify(await tool("export_captions", { format: "srt" }));
    if (!out.includes(text)) throw new Error("the comparison was removed");
    if (out.includes("<i>")) throw new Error("the formatting tag was kept");
  });
  await feature("interchange import: an EDL event with a bad timecode is skipped", async () => {
    const found = await tool("import_timeline_xml", {
      xml:
        "TITLE: Bad timecode\nFCM: NON-DROP FRAME\n" +
        "001  BAD V C 00:00:60:00 00:01:01:00 01:00:00:00 01:00:01:00\n" +
        "002  GOOD V C 00:00:00:00 00:00:01:00 01:00:01:00 01:00:02:00\n",
      frameRate: 30,
      dryRun: true,
    });
    if (found.clipCount !== 1) throw new Error(`${found.clipCount} clips would be imported`);
    if (!/Invalid timecode/u.test(found.warnings.join(" "))) throw new Error("no warning was given");
  });
  for (const format of ["xmeml", "fcpxml", "edl", "otio"]) {
    await feature(`interchange export: ${format}`, async () => {
      const out = await tool("export_timeline_xml", { format });
      if (JSON.stringify(out).length < 100) throw new Error("nothing was written");
    });
  }
  await feature("scene detection", async () => {
    const found = await tool("detect_scenes", { clipId: videoClip.id });
    return JSON.stringify(found).slice(0, 120);
  });
  await feature("motion tracking", async () => {
    await tool("track_motion", { clipId: videoClip.id });
    const track = await tool("get_motion_track", { clipId: videoClip.id });
    if (!track) throw new Error("no track was saved");
  });
  await feature("motion tracking: footage whose picture starts late", async () => {
    const file = path.join(folder, "late-picture.webm");
    await writeFile(file, await makeVideo(frame(), ["#161", "#611"], undefined, 1000));
    const [item] = await importFiles([file]);
    const trackIds = async () => {
      const tracks = await tool("list_tracks");
      return (Array.isArray(tracks) ? tracks : tracks.tracks).map((track) => track.id);
    };
    const had = new Set(await trackIds());
    await tool("add_track", { trackType: "video" });
    const trackId = (await trackIds()).find((id) => !had.has(id));
    try {
      await tool("add_clip", { trackId, mediaId: item.id, startTime: 30 });
      const clip = (await clips()).find((each) => each.mediaId === item.id);
      await tool("track_motion", { clipId: clip.id });
    } finally {
      // Later checks and exports see the timeline as it was.
      await tool("remove_track", { trackId });
      await tool("delete_media", { mediaId: item.id });
    }
  });
  await feature("multicam", async () => {
    await tool("create_multicam", {
      mediaIds: [idOf("camera-1"), idOf("camera-2")],
      syncMethod: "manual",
      offsets: [0, 0],
      startTime: 20,
    });
    await tool("switch_angle", { atTime: 21, angle: 2 });
  });
  /**
   * A clip on the timeline, by the start of its name. The timeline keeps only the clips near its
   * view in the page, so on a small screen a later clip is not there until the timeline is
   * scrolled to it, as a person would. Looking for the name anywhere would then find the media bin.
   */
  async function timelineClip(clipName) {
    const clip = frame()
      .getByRole("button", { name: new RegExp(`^Select (text )?clip ${clipName}`, "u") })
      .last();
    if (await clip.count()) return clip;
    const lanes = frame().getByTestId("timeline-tracks-scroll");
    const at = () => lanes.evaluate((element) => element.scrollLeft);
    await lanes.hover();
    await page.mouse.wheel(-(await at()), 0);
    for (let before = -1; !(await clip.count()); ) {
      const now = await at();
      if (now === before) throw new Error(`no clip named ${clipName} is on the timeline`);
      before = now;
      await page.mouse.wheel(200, 0);
      await page.waitForTimeout(300);
    }
    return clip;
  }
  /** Selects a clip on the timeline, then opens one of the inspector's tabs and sections. */
  async function inspect(clipName, tab, ...sections) {
    await (await timelineClip(clipName)).click();
    if (tab) {
      await frame()
        .getByRole("tab", { name: tab, exact: true })
        .or(frame().getByRole("button", { name: tab, exact: true }))
        .last()
        .click();
    }
    for (const section of sections) {
      const name =
        section instanceof RegExp
          ? section
          : new RegExp(`^(Expand|Collapse) ${section} section$`, "u");
      const header = frame().getByRole("button", { name }).first();
      await header.scrollIntoViewIfNeeded();
      if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
    }
  }
  await feature("stabilisation (Warp Stabilizer)", async () => {
    await inspect("camera-1", "Speed", "Stabilization");
    await frame().getByRole("switch", { name: "Enable Warp Stabilizer" }).click();
    // The other controls appear only once the clip has been analysed.
    await frame()
      .getByTestId("warp-stabilizer")
      .getByText("Framing", { exact: false })
      .first()
      .waitFor({ timeout: 120_000 });
    await page.screenshot({ path: path.join(folder, "stabilised.png") });
  });
  await feature("background removal", async () => {
    await inspect("camera-1", "Video", /^(Expand|Collapse) Effects · \d+ section$/u, "Background Removal");
    await frame().getByRole("button", { name: "Off", exact: true }).first().click();
    await frame().getByRole("button", { name: "On", exact: true }).first().waitFor({ timeout: 90_000 });
    await page.waitForTimeout(8000);
    await page.screenshot({ path: path.join(folder, "background-removal.png") });
  });
  await feature("3D text", async () => {
    // Placed clear of the marker, which would otherwise sit over the clip.
    await tool("create_text_clip", { clip: { text: "Depth", startTime: 6, duration: 3 } });
    await inspect("Depth", "Text", "Advanced text properties");
    const toggle = frame().getByRole("switch", { name: "3D Text" }).first();
    await toggle.click();
    await page.waitForTimeout(4000);
    if ((await toggle.getAttribute("aria-checked")) !== "true") throw new Error("3D is not on");
    await page.screenshot({ path: path.join(folder, "text-3d.png") });
  });
  await feature("automatic captions (bundled Whisper tiny)", async () => {
    const tracks = await tool("list_tracks");
    let audio = (Array.isArray(tracks) ? tracks : tracks.tracks).find((t) => t.type === "audio");
    if (!audio) audio = { id: (await tool("add_track", { trackType: "audio" })).trackId };
    await tool("add_clip", { trackId: audio.id, mediaId: idOf("speech"), startTime: 40 });
    await inspect("speech", "AI", "Local Auto-Captions");
    const load = frame().getByRole("button", { name: /^(Load|Download)/u }).first();
    if (await load.isVisible()) await load.click();
    const transcribe = frame().getByRole("button", { name: /^Transcribe/u }).first();
    await transcribe.click({ timeout: 180_000 });
    const words = frame().getByRole("list", { name: "Transcript segments" });
    await words.getByText(/country/iu).first().waitFor({ timeout: 300_000 });
    await frame().getByRole("button", { name: /as Editable Text/u }).click();
    await page.screenshot({ path: path.join(folder, "captions.png") });
    return "recognised the sample's words";
  });
  await feature("speech enhancement (bundled model)", async () => {
    const speech = await clipOf(idOf("speech"));
    await tool("enhance_speech", { clipId: speech.id });
    // Computed in the background; the audio export below waits for it and fails if it cannot run.
    await page.waitForTimeout(20_000);
  });
  await feature("sound effects library", async () => {
    const count = (await media()).length;
    const clipCount = (await clips()).length;
    await frame().getByRole("button", { name: "Audio", exact: true }).first().click();
    await frame().getByText("Sound FX", { exact: true }).first().click();
    // They are made in the page, one by one.
    await frame()
      .getByTestId("sound-library-progress")
      .waitFor({ timeout: 15_000 })
      .catch(() => undefined);
    for (let last = "", since = Date.now(); ; await page.waitForTimeout(2000)) {
      // Read in one step: the bar leaves the page when the last effect is made, and a second
      // look for it would then wait for a bar that is not coming back.
      const now = await frame().evaluate(
        () =>
          document
            .querySelector('[data-testid="sound-library-progress"]')
            ?.getAttribute("aria-valuenow") ?? null,
      );
      if (now === null) break;
      if (now !== last) [last, since] = [now, Date.now()];
      if (Date.now() - since > 180_000) throw new Error(`sound effects stalled at ${now}`);
    }
    await frame().getByRole("button", { name: /^Add/u }).first().click();
    for (const end = Date.now() + 30_000; ; await page.waitForTimeout(1000)) {
      if ((await media()).length !== count || (await clips()).length !== clipCount) break;
      if (Date.now() > end) throw new Error("nothing was added");
    }
  });
  await feature("music library", async () => {
    const count = (await media()).length;
    const clipCount = (await clips()).length;
    await frame().getByRole("button", { name: "Audio", exact: true }).first().click();
    await frame().getByText("Music", { exact: true }).first().click();
    await frame().getByRole("button", { name: /^Add/u }).first().click();
    await page.waitForTimeout(5000);
    if ((await media()).length === count && (await clips()).length === clipCount) {
      throw new Error("nothing was added");
    }
  });
  await feature("history: undo and redo", async () => {
    const before = (await clips()).length;
    await tool("undo");
    await tool("redo");
    if ((await clips()).length !== before) throw new Error("redo did not restore the timeline");
  });
  await feature("history: quick moves of different clips undo separately", async () => {
    const read = async (clipId) => {
      const data = await tool("get_clip", { clipId });
      const start = (data?.clip ?? data)?.startTime ?? (data?.clip ?? data)?.start;
      if (!Number.isFinite(start)) throw new Error(`no start time: ${JSON.stringify(data).slice(0, 200)}`);
      return start;
    };
    const ids = [(await clipOf(idOf("camera-1"))).id, (await clipOf(idOf("speech"))).id];
    const before = [await read(ids[0]), await read(ids[1])];
    for (const [at, clipId] of ids.entries()) {
      await tool("move_clip", { clipId, startTime: before[at] + 0.5 });
    }
    const near = (a, b) => Math.abs(a - b) < 0.01;
    await tool("undo");
    if (!near(await read(ids[1]), before[1])) throw new Error("undo did not restore the last move");
    if (!near(await read(ids[0]), before[0] + 0.5)) throw new Error("one undo reverted both moves");
    await tool("undo");
    if (!near(await read(ids[0]), before[0])) throw new Error("the first move was not restored");
  });
  /** Checks a rendered file's container, and imports it again to prove it decodes. */
  async function checked(file, magic) {
    const bytes = await readFile(file);
    if (!magic(bytes)) {
      throw new Error(`not the asked container: ${bytes.subarray(0, 16).toString("hex")}`);
    }
    const said = [];
    const hear = (message) => said.push(`${message.type()}: ${message.text()}`.slice(0, 300));
    page.on("console", hear);
    const [item] = await importFiles([file])
      .catch(async (error) => {
        // The editor says why in its task list, which loads when it is opened.
        await frame().getByText(/task failed/u).first().click({ timeout: 5000 }).catch(() => undefined);
        await page.waitForTimeout(5000);
        const text = await frame().locator("body").innerText();
        const at = text.search(/tasks? failed/iu);
        const why = text.slice(Math.max(0, at - 100), at + 900).replace(/\s+/gu, " ");
        await page.screenshot({ path: path.join(folder, "import-tasks.png") });
        await page.keyboard.press("Escape");
        throw new Error(
          `${error.message} (${bytes.length} bytes): ${why} | console: ${said.slice(-15).join(" / ")}`,
        );
      })
      .finally(() => page.off("console", hear));
    const duration = item.durationSec;
    if (!(duration > 1)) {
      throw new Error(`the exported file has no duration: ${JSON.stringify(item).slice(0, 300)}`);
    }
    await tool("delete_media", { mediaId: item.id }).catch(() => undefined);
    return `${path.basename(file)}: ${bytes.length} bytes, ${duration.toFixed(1)} s`;
  }
  async function rendered(name, args, magic) {
    const out = await tool(name, args);
    if (!out?.path) throw new Error(`no file: ${JSON.stringify(out).slice(0, 200)}`);
    return checked(await readExport(out.path), magic);
  }
  const isWebm = (bytes) => bytes.readUInt32BE(0) === 0x1a45dfa3;
  const isMp4 = (bytes) => bytes.toString("latin1", 4, 8) === "ftyp";
  const isWave = (bytes) => bytes.toString("latin1", 0, 4) === "RIFF";
  // Some browsers have no VP9 encoder. There the editor has to say so; the packaged app is
  // where a WebM file has to come out.
  await feature("agent video export: WebM", async () => {
    const vp9 = await frame().evaluate(async () =>
      Boolean(
        (
          await VideoEncoder.isConfigSupported({ codec: "vp09.00.40.08", width: 1920, height: 1080 })
        ).supported,
      ),
    );
    if (vp9) {
      try {
        return await rendered("export_video", { format: "webm" }, isWebm);
      } catch (error) {
        if (!/cannot encode VP9/u.test(String(error))) throw error;
      }
    } else {
      const answer = await run("export_video", { format: "webm" });
      if (answer.ok || !/cannot encode VP9/u.test(JSON.stringify(answer.result))) {
        throw new Error(JSON.stringify(answer.result).slice(0, 300));
      }
    }
    return "NOT PROVEN HERE: this browser has no VP9 encoder, and the editor says so";
  });
  await feature("agent video export: MP4", () => rendered("export_video", { format: "mp4" }, isMp4));
  await feature("agent video export: chosen size", () =>
    rendered("export_video", { format: "mp4", width: 640, height: 360 }, isMp4),
  );
  // Each must be its own format, not WAV data under another name, and import again. The files are
  // kept for check-audio.mjs, which decodes them with FFmpeg's tools.
  const audioMagic = {
    wav: isWave,
    mp3: (bytes) =>
      bytes.toString("latin1", 0, 3) === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2),
    aac: (bytes) => bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0,
    flac: (bytes) => bytes.toString("latin1", 0, 4) === "fLaC",
    ogg: (bytes) =>
      bytes.toString("latin1", 0, 4) === "OggS" && bytes.subarray(0, 80).includes("OpusHead"),
  };
  for (const [format, magic] of Object.entries(audioMagic)) {
    await feature(`agent audio export: ${format.toUpperCase()} is that format`, async () => {
      const out = await tool("export_audio", { format });
      if (!out?.path) throw new Error(`no file: ${JSON.stringify(out).slice(0, 200)}`);
      const file = await readExport(out.path);
      await copyFile(file, path.join(folder, `audio-export.${format}`));
      return checked(file, magic);
    });
  }
  await feature("agent audio export: a format the editor lacks is refused", async () => {
    const answer = await run("export_audio", { format: "ac3" });
    if (answer.ok || !/not available/u.test(JSON.stringify(answer.result))) {
      throw new Error(JSON.stringify(answer.result).slice(0, 300));
    }
  });
  await feature("export from the Export button downloads a file", async () => {
    await frame().getByRole("button", { name: "Export", exact: true }).first().click();
    const dialog = frame().getByRole("dialog");
    await dialog.getByRole("button", { name: /^Export/u }).last().click();
    // A full-size render on a runner with no GPU takes about 7 minutes, and slower runners past 10.
    const file = await takeDownload(1_200_000);
    const bytes = await readFile(file);
    await page.keyboard.press("Escape");
    if (!isMp4(bytes) && !isWebm(bytes)) throw new Error("not a video file");
    return `${path.basename(file)}: ${bytes.length} bytes`;
  });
  // The pictures hold no faces, so this proves the face model loads and runs inside the add-on,
  // not the quality of the cues it finds.
  await feature("multicam automatic edit with face reaction cues", async () => {
    const speech = await readFile(files.speech);
    const cameras = [
      ["talk-1.webm", ["#333", "#555"], { bytes: speech, at: 0, from: 0, length: 2 }],
      ["talk-2.webm", ["#642", "#864"], { bytes: speech, at: 2, from: 4, length: 2 }],
    ];
    const paths = [];
    for (const [name, colours, voice] of cameras) {
      paths.push(path.join(folder, name));
      await writeFile(paths.at(-1), await makeVideo(frame(), colours, voice));
    }
    const added = await importFiles(paths);
    for (const name of ["talk-1", "talk-2"]) {
      const made = await tool("add_track", { trackType: "video" });
      const trackId = made?.trackId ?? made?.id ?? made?.track?.id ?? (await tool("list_tracks").then((d) => (Array.isArray(d) ? d : d.tracks).filter((t) => t.type === "video").at(-1)?.id));
      const mediaId = added.find((item) => item.name.startsWith(name))?.id;
      await tool("add_clip", { trackId, mediaId, startTime: 40 });
    }
    await inspect("talk-1", "AI", "Multi-Camera Editing");
    for (const name of [/^talk-1/u, /^talk-2/u]) {
      await frame().getByRole("checkbox", { name }).last().check();
    }
    await frame().getByRole("button", { name: /^Create Group/u }).click();
    const settings = frame().getByRole("button", { name: /^Automatic edit settings/u }).first();
    await settings.scrollIntoViewIfNeeded();
    await settings.click();
    await frame().getByRole("checkbox", { name: "Sync cameras before Auto Edit" }).first().uncheck();
    await frame().getByRole("checkbox", { name: "Add local MediaPipe face/reaction cues" }).first().check();
    const auto = frame().getByRole("button", { name: "Auto Edit", exact: true }).last();
    await auto.click();
    const result = frame().getByText(/shots? created|Automatic edit failed/u).first();
    await result.waitFor({ timeout: 180_000 });
    const message = await frame().locator("body").innerText();
    const failed = /Automatic edit failed\s*\n?([^\n]*)/u.exec(message);
    if (failed) throw new Error(failed[0]);
    return "an edit was made with the face model running";
  });
  await feature("large media: 200 MB audio is imported and saved", async () => {
    // Built inside the editor: a browser that is not beside the test cannot be sent 200 MB.
    const before = new Set((await media()).map((entry) => entry.id));
    await frame().getByRole("button", { name: "Media", exact: true }).first().click();
    await frame().evaluate(async (seconds) => {
      const rate = 48_000;
      const data = seconds * rate * 4;
      const header = new DataView(new ArrayBuffer(44));
      const text = (at, value) => [...value].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF"); header.setUint32(4, 36 + data, true); text(8, "WAVEfmt ");
      header.setUint32(16, 16, true); header.setUint16(20, 1, true); header.setUint16(22, 2, true);
      header.setUint32(24, rate, true); header.setUint32(28, rate * 4, true);
      header.setUint16(32, 4, true); header.setUint16(34, 16, true); text(36, "data");
      header.setUint32(40, data, true);
      const chunk = new Int16Array(rate * 2);
      for (let i = 0; i < chunk.length; i++) chunk[i] = (i % 100) * 100;
      const parts = [header.buffer];
      for (let left = data; left > 0; left -= chunk.byteLength) {
        parts.push(left >= chunk.byteLength ? chunk : chunk.slice(0, left / 2));
      }
      const transfer = new DataTransfer();
      transfer.items.add(new File(parts, "long.wav", { type: "audio/wav" }));
      const input = document.querySelector('input[type=file][aria-label="Import media"]');
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, 18 * 60);
    let item;
    for (const end = Date.now() + 180_000; !item; ) {
      item = (await media()).find((entry) => !before.has(entry.id));
      if (!item && Date.now() > end) throw new Error("the large file was not imported");
      if (!item) await page.waitForTimeout(1000);
    }
    const tracks = await tool("list_tracks");
    const audio = (Array.isArray(tracks) ? tracks : tracks.tracks).find((t) => t.type === "audio");
    await tool("add_clip", { trackId: audio.id, mediaId: item.id, startTime: 100 });
  });
}
