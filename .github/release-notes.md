# Amble Video Editor 0.2.3

- Updates the desktop editor to OpenReel v2.0.5, with changes to seeking, preview, long timelines, imported MP3 timing, undo grouping and export memory use.
- Fixes browser export losing all sound when one video clip has no audio stream.
- Adds a full test suite, including tests ported from upstream, and the fixes it found.
- Needs Amble 0.2.4 or newer.

Known problem, also in earlier versions: an agent cannot export MP3 audio; the export fails. Asking an agent for AAC, FLAC or OGG audio saves WAV data under that file extension. Use WAV.
