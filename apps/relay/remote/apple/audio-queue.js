// Shared by the browser fallback and native audio path. Keep the same bounded
// reorder window and age limits while comparing their transport behavior.
(() => {
  class AudioQueue {
    constructor(clock = () => performance.now()) {
      this.clock = clock; this.packets = new Map(); this.nextSequence = null;
      this.received = this.dropped = this.gaps = 0;
    }
    receive(packet) {
      if (packet.type !== 101 || !packet.payload.length || packet.payload.length > 4096) return;
      if (this.nextSequence === null) this.nextSequence = packet.sequence;
      if (packet.sequence < this.nextSequence || this.packets.has(packet.sequence)) return;
      if (this.packets.size >= 32) { this.packets.delete(Math.min(...this.packets.keys())); this.dropped++; }
      this.received++;
      // The native UDP receive buffer is reused; retain only the AAC payload.
      this.packets.set(packet.sequence, {bytes: packet.payload.slice(), time: this.clock()});
    }
    flush(send, writable) {
      const now = this.clock();
      while (this.packets.size) {
        let packet = this.packets.get(this.nextSequence);
        const first = Math.min(...this.packets.keys());
        if (!packet) {
          const remaining = 40 - (now - this.packets.get(first).time);
          if (remaining > 0) return remaining;
          this.gaps += first - this.nextSequence;
          this.nextSequence = first; packet = this.packets.get(first);
        }
        // Available in-order packets need no jitter hold.
        this.packets.delete(this.nextSequence++);
        if (now - packet.time > 120 || !writable()) { this.dropped++; continue; }
        send(packet.bytes);
      }
    }
    clear() { this.packets.clear(); this.nextSequence = null; }
  }
  globalThis.RelayAudioQueue = AudioQueue;
})();
