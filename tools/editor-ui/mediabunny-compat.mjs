// What the pinned AAC encoder (newer than the editor's mediabunny 1.25.3) needs in between. Only
// the encoder's "mediabunny" import is pointed here; neither package's files are changed.
import { registerEncoder as register } from "mediabunny";

export * from "mediabunny";

// The encoder logs through an export 1.25.3 does not have.
export const Logging = { _error: (...args) => console.error(...args) };

/**
 * The encoder stamps packets with FFmpeg's times, which start before zero by the AAC priming
 * samples; 1.25.3 refuses negative times. This counts from the first sample instead, as the encoder
 * the editor pins (1.35.1) does, so the editor's own priming measurement still applies.
 *
 * The FLAC encoder describes its stream with the first packet only; 1.25.3's FLAC muxer wants the
 * description with every packet, and never unlocks after refusing one, so the export would hang.
 */
export function registerEncoder(Encoder) {
  register(
    class extends Encoder {
      first;
      next;
      meta;

      async init() {
        const emit = this.onPacket;
        this.onPacket = (packet, meta) => {
          if (meta?.decoderConfig) this.meta = meta;
          else if (this.codec === "flac") meta = this.meta;
          const timestamp = this.next ?? this.first;
          this.next = timestamp + packet.duration;
          emit(packet.clone({ timestamp }), meta);
        };
        await super.init();
      }

      encode(sample) {
        this.first ??= sample.timestamp;
        return super.encode(sample);
      }

      async flush() {
        await super.flush();
        this.first = this.next = undefined;
      }
    },
  );
}
