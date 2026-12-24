// MS-RDPEA over the authenticated RDP stream. Only accept uncompressed
// signed 16-bit PCM. No microphone, UDP transport or external decoder.
const CLOSE = 1, WAVE = 2, WAVE_CONFIRM = 5, TRAINING = 6;
const FORMATS = 7, QUALITY_MODE = 12, WAVE2 = 13;

function packet(type, size) {
  const bytes = new Uint8Array(4 + size);
  bytes[0] = type;
  new DataView(bytes.buffer).setUint16(2, size, true);
  return bytes;
}

export class AudioOutput {
  constructor(event) {
    this.event = event;
  }
  open(send) {
    this.send = send;
    this.failed = false;
    this.formats = [];
    this.pending = null;
  }
  close() {
    this.pending = null;
    this.formats = [];
    this.send = null;
  }
  fail(error) {
    if (this.failed) return;
    this.failed = true;
    this.pending = null;
    this.event({stage:'audio-error', detail:error.message});
  }
  negotiate(bytes, view) {
    if (bytes.length < 24) throw Error('Truncated RDPSND formats');
    const count = view.getUint16(18, true);
    const version = Math.min(view.getUint16(21, true), 8);
    const formats = [];
    let at = 24;
    for (let i = 0; i < count; i++) {
      if (at + 18 > bytes.length) throw Error('Truncated RDPSND format');
      const extra = view.getUint16(at + 16, true);
      const channels = view.getUint16(at + 2, true);
      const rate = view.getUint32(at + 4, true);
      if (view.getUint16(at, true) === 1 && !extra && [1,2].includes(channels) &&
          [22050,24000,44100,48000].includes(rate) && view.getUint16(at + 14, true) === 16 &&
          view.getUint16(at + 12, true) === channels * 2 && view.getUint32(at + 8, true) === rate * channels * 2)
        formats.push({channels, rate, at});
      at += 18 + extra;
    }
    if (at !== bytes.length) throw Error('Invalid RDPSND format list');
    this.formats = formats;
    const reply = packet(FORMATS, 20 + 18 * formats.length);
    const header = new DataView(reply.buffer);
    header.setUint32(4, formats.length ? 1 : 0, true); // TSSNDCAPS_ALIVE
    header.setUint32(8, 0xffffffff, true);
    header.setUint16(18, formats.length, true);
    header.setUint16(21, version, true);
    formats.forEach((format, index) => reply.set(bytes.subarray(format.at, format.at + 18), 24 + index * 18));
    this.send(reply);
    if (!formats.length) throw Error('The RDP server offered no supported PCM audio format');
    if (version >= 6) {
      const quality = packet(QUALITY_MODE, 4);
      quality[4] = 2; // HIGH
      this.send(quality);
    }
  }
  receive(bytes) {
    if (this.failed) return;
    try {
      if (this.pending) {
        // Legacy Wave Info holds the first four bytes omitted from Wave Data.
        const info = this.pending;
        this.pending = null;
        if (bytes.length !== info.length) throw Error('Invalid RDPSND Wave Data length');
        bytes.set(info.first);
        this.wave(info, bytes);
        return;
      }
      if (bytes.length < 4) throw Error('Truncated RDPSND header');
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const type = bytes[0], size = view.getUint16(2, true);
      if (type !== WAVE && size + 4 !== bytes.length) throw Error('Invalid RDPSND length');
      if (type === FORMATS) this.negotiate(bytes, view);
      else if (type === TRAINING) {
        if (size < 4) throw Error('Truncated RDPSND training');
        const reply = packet(TRAINING, 4);
        reply.set(bytes.subarray(4, 8), 4);
        this.send(reply);
      } else if (type === WAVE || type === WAVE2) {
        if (bytes.length < 16) throw Error('Truncated RDPSND wave');
        const format = this.formats[view.getUint16(6, true)];
        if (!format) throw Error('Unnegotiated RDPSND format');
        const info = {format, timestamp:view.getUint16(4, true), block:bytes[8]};
        if (type === WAVE2) this.wave(info, bytes.subarray(16));
        else {
          if (bytes.length !== 16 || size < 12) throw Error('Invalid RDPSND Wave Info');
          this.pending = {...info, length:size - 8, first:bytes.slice(12)};
        }
      } else if (type === CLOSE) this.pending = null;
    } catch (error) {
      // A bad sound packet must not disconnect the desktop.
      this.fail(error);
    }
  }
  wave({format, timestamp, block}, samples) {
    const {rate, channels} = format;
    if (!samples.length || samples.length % (channels * 2)) throw Error('Misaligned RDPSND samples');
    this.event({stage:'audio', rate, channels, samples});
    const reply = packet(WAVE_CONFIRM, 4);
    new DataView(reply.buffer).setUint16(4, timestamp, true);
    reply[6] = block;
    this.send(reply);
  }
}
