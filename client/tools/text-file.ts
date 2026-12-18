import { browserWindow, downloadBlob } from "./../dom";

// Stream E: reading a text file the user picks (SRT, WebVTT, SVG) and saving text out.
// Web only (the editor itself only runs where `browserWindow()` exists).

const MAX_TEXT_FILE_BYTES = 1_000_000;

/** Opens the system file picker. Resolves null when cancelled, unavailable or too large. */
export function pickTextFile(accept: string): Promise<{ name: string; text: string } | null> {
  const browser = browserWindow();
  if (!browser) return Promise.resolve(null);
  return new Promise((resolve) => {
    const input = browser.document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = false;
    input.addEventListener("change", () => {
      const file = input.files?.item(0) ?? null;
      input.remove();
      if (!file || file.size > MAX_TEXT_FILE_BYTES) {
        resolve(null);
        return;
      }
      file
        .arrayBuffer()
        .then((buffer) => {
          const Decoder = (
            globalThis as {
              TextDecoder?: new (label: string) => { decode(b: ArrayBuffer): string };
            }
          ).TextDecoder;
          resolve(Decoder ? { name: file.name, text: new Decoder("utf-8").decode(buffer) } : null);
          return undefined;
        })
        .catch(() => resolve(null));
    });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve(null);
    });
    input.click();
  });
}

/** Saves text as a file download. */
export function saveTextFile(name: string, text: string, mime: string): void {
  const browser = browserWindow();
  const Encoder = (globalThis as { TextEncoder?: new () => { encode(s: string): Uint8Array } })
    .TextEncoder;
  if (!browser || !Encoder) return;
  const bytes = new Encoder().encode(text);
  downloadBlob(browser, new browser.Blob([bytes.buffer as ArrayBuffer], { type: mime }), name);
}

export function canUseFiles(): boolean {
  return browserWindow() !== null;
}
