// Explicit, one-shot diagnostic capture of authenticated video payloads.
// No keys, credentials, input events or remote addresses enter this file.
(() => {
  class VideoCapture {
    constructor(save, codec = 'HEVC') {
      this.save = save; this.codec = codec; this.packets = []; this.bytes = 0;
      this.duration = codec === 'H.264' ? 60000 : 3000;
      this.byteLimit = codec === 'H.264' ? 16 * 1024 * 1024 : 4 * 1024 * 1024;
      this.packetLimit = codec === 'H.264' ? 32768 : 4096;
    }
    receive(packet) {
      if (this.finished) return;
      if (this.started === undefined) {
        this.started = performance.now();
        this.timer = setTimeout(() => this.finish(), this.duration);
      }
      if (this.bytes + packet.payload.length > this.byteLimit || this.packets.length >= this.packetLimit) {
        this.finish(); return;
      }
      this.bytes += packet.payload.length;
      let payload = '';
      for (const byte of packet.payload) payload += String.fromCharCode(byte);
      const {source, sequence, timestamp, marker, type} = packet;
      this.packets.push({source, sequence, timestamp, marker, type,
        elapsed: performance.now() - this.started, payload: btoa(payload)});
    }
    finish() {
      if (this.finished) return;
      this.finished = true; clearTimeout(this.timer);
      if (this.packets.length) this.save(JSON.stringify({
        format: this.codec === 'HEVC' ? 'relay-hevc-rtp-1' : 'relay-video-rtp-1',
        codec: this.codec, packets: this.packets,
      }));
      this.packets = [];
    }
  }
  window.RelayApple.VideoCapture = VideoCapture;
})();
