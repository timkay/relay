// Return media flow-control credit in batches. Data delivery is never delayed.
// Small packets acknowledge within 50 ms; large bursts return credit sooner,
// well before the native bridge's 1 MiB outstanding-data limit.
(() => {
  class Acknowledgements {
    constructor(socket) {
      this.socket = socket; this.received = 0; this.sent = 0;
    }
    update(received) {
      if (this.closed) return;
      this.received = received;
      if (this.received - this.sent >= 65536) this.flush();
      else if (this.received > this.sent && this.timer === undefined)
        this.timer = setTimeout(() => this.flush(), 50);
    }
    flush() {
      clearTimeout(this.timer); this.timer = undefined;
      if (this.closed || this.socket.readyState !== WebSocket.OPEN || this.received === this.sent) return;
      this.socket.send(String(this.received)); this.sent = this.received;
    }
    close() {
      this.closed = true; clearTimeout(this.timer); this.timer = undefined;
    }
  }
  window.RelayApple.Acknowledgements = Acknowledgements;
})();
