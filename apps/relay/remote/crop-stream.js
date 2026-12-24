// One packet in flight per crop. Slow consumers never accumulate old frames.
// Type 1: UTF-8 JSON control. Type 2: width, height, RGBA byte offset, pixels.
(() => {
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const control = value => {
    const text = encoder.encode(JSON.stringify(value));
    const bytes = new Uint8Array(text.length + 1);
    bytes[0] = 1; bytes.set(text, 1); return bytes;
  };
  function channel(url, receive) {
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    let accepted = 0;
    socket.onmessage = event => {
      const bytes = new Uint8Array(event.data);
      accepted += bytes.length;
      socket.send(String(accepted));
      receive(bytes);
    };
    return socket;
  }
  class Publisher {
    constructor(url, crop, client, input) {
      this.crop = crop; this.client = client; this.input = input;
      this.socket = channel(url, bytes => {
        if (bytes[0] !== 1 || bytes.length > 4096) return;
        const message = JSON.parse(decoder.decode(bytes.subarray(1)));
        if (message.ack) { this.waiting = false; this.pump(); }
        else this.input(message);
      });
      this.socket.onopen = () => this.pump();
      this.socket.onclose = () => this.close();
    }
    pump() {
      if (this.closed || this.waiting || this.socket.readyState !== WebSocket.OPEN) return;
      const client = this.client();
      if (!client) return;
      if (!this.pixels) {
        const delay = (this.nextFrameAt || 0) - performance.now();
        if (delay > 0) { this.timer = setTimeout(() => this.pump(), delay); return; }
        if (this.crop.x + this.crop.width > client.canvas.width || this.crop.y + this.crop.height > client.canvas.height) {
          this.socket.send(control({unavailable:true}));
          this.timer = setTimeout(() => this.pump(), 250); return;
        }
        const revision = Number.isInteger(client.frames) ? `${client.frames}:${client.canvas.width}:${client.canvas.height}` : null;
        if (revision !== null && revision === this.lastRevision) {
          this.timer = setTimeout(() => this.pump(), 34); return;
        }
        this.lastRevision = revision;
        this.pixels = client.canvas.getContext('2d').getImageData(this.crop.x, this.crop.y, this.crop.width, this.crop.height).data;
        this.offset = 0;
      }
      const end = Math.min(this.offset + 524288, this.pixels.length);
      const bytes = new Uint8Array(13 + end - this.offset);
      const header = new DataView(bytes.buffer);
      bytes[0] = 2;
      header.setUint32(1, this.crop.width); header.setUint32(5, this.crop.height); header.setUint32(9, this.offset);
      bytes.set(this.pixels.subarray(this.offset, end), 13);
      this.offset = end;
      this.waiting = true;
      this.socket.send(bytes);
      if (end === this.pixels.length) {
        this.pixels = null;
        this.nextFrameAt = performance.now() + 34;
      }
    }
    close() {
      if (this.closed) return;
      this.closed = true; clearTimeout(this.timer); this.pixels = null; this.socket.close();
    }
  }
  class Consumer {
    constructor(url, crop, canvas) {
      this.crop = crop; this.canvas = canvas;
      this.context = canvas.getContext('2d', {alpha:false});
      canvas.width = crop.width; canvas.height = crop.height;
      this.socket = channel(url, bytes => {
        if (bytes[0] === 1) {
          this.unavailable = JSON.parse(decoder.decode(bytes.subarray(1))).unavailable === true;
          return;
        }
        if (bytes[0] !== 2 || bytes.length < 17) throw Error('Invalid crop pixel packet');
        const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const width = header.getUint32(1), height = header.getUint32(5), offset = header.getUint32(9);
        const pixels = bytes.subarray(13);
        if (width !== crop.width || height !== crop.height || pixels.length % 4 ||
            offset !== (this.offset || 0) || offset + pixels.length > width * height * 4)
          throw Error('Invalid crop pixel bounds');
        if (!offset) this.image = this.context.createImageData(width, height);
        this.image.data.set(pixels, offset);
        this.offset = offset + pixels.length;
        if (this.offset === this.image.data.length) {
          this.context.putImageData(this.image, 0, 0);
          this.image = null; this.offset = 0; this.unavailable = false;
        }
        this.socket.send(control({ack:true}));
      });
    }
    send(value) {
      if (this.socket.readyState === WebSocket.OPEN) this.socket.send(control(value));
    }
    close() { this.socket.close(); this.image = null; }
  }
  window.RelayCropStream = {control, channel, Publisher, Consumer,
    decode: bytes => JSON.parse(decoder.decode(bytes.subarray(1)))};
})();
