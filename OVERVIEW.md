# Video editor

Edit imported footage in Amble's main workspace panel, and let the workspace's
existing Amble agent make the same edits for you. You see every change live in
the panel; manual edits and agent edits share one project and one undo history.

In the current Amble desktop app the panel is a full video editor: timeline, titles, captions,
colour, audio mixing, motion graphics, keyframes, effects, transitions and local export. Your agent
uses the same editor's tools while the panel is open. It has no account, provider key or AI chat of
its own, and no network access, so features that need an online service are not available. The models
for automatic captions, background removal and face tracking come with the download. The desktop app
asks before the editor records the camera, microphone or screen. Projects made with the previous editor are brought over when opened; anything that cannot
be converted is listed, and the original stays unchanged.

In a browser or an older desktop app you get the previous editor:

Import video, audio or images, arrange clips on a multitrack timeline, trim,
split, reorder, add titles and export a WebM or browser-supported MP4. There is no
separate AI editor, model picker or account: the agent you already use calls the
extension's operations.

Requires a desktop or web Amble client for editing (native phone clients show the
project read-only) and an Amble computer that supports native extension tools
(Amble 0.2.0 or later). It is optional: Amble works normally without it. Plugins
are trusted, unsandboxed code. Removing or disabling the extension immediately
removes its agent tools and keeps your project files in the plugin data folder.

The media bin takes several files at once (picker or drag and drop) with previews, and can
record your screen, webcam or voice. A workspace can hold several video projects, started
blank or from a template, and a project can be packed into one ZIP with its media and
unpacked as a new project. The History panel lists every undoable step and jumps to any of
them. Export has presets for common sites and shapes, a range option, and only offers formats
your browser can actually write.
