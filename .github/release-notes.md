# Amble Video Editor 0.2.4

- Agent audio export now writes real MP3, AAC, FLAC and OGG (Opus) files. Before, MP3 failed and the others were WAV data under another name.
- AAC (.aac), M4A (.m4a) and FLAC (.flac) files now import in the desktop app. It refused them before.
- Asking for a format the editor does not have is now an error instead of a WAV file.
- Dolby AC-3 and E-AC-3 are no longer listed; this editor could not write them.
- MP3 uses LAME (LGPL) and FLAC uses libFLAC, each in its own file, with licences and source in the package.
- Motion tracking works on recordings whose picture starts after the sound.
- Needs Amble 0.2.4 or newer.
