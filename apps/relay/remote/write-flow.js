// Large encrypted clipboard records wait for the native upstream socket to
// drain. The browser's bufferedAmount only describes the local WebSocket.
(() => {
  class WriteFlow {
    constructor(send) { this.send = send; }
    write(bytes) {
      if (bytes.length <= 8192) { this.send(bytes); return; }
      if (this.pending) throw Error('Overlapping bulk clipboard writes');
      return new Promise((resolve,reject) => {
        const timer = setTimeout(() => this.close(Error('Clipboard network write timed out')),30000);
        this.pending = {resolve,reject,timer};
        try { this.send(bytes); }
        catch (error) { this.close(error); }
      });
    }
    acknowledge(message) {
      if (message !== '{"writeDrained":true}' || !this.pending) return false;
      const pending = this.pending; this.pending = null;
      clearTimeout(pending.timer); pending.resolve(); return true;
    }
    close(error = Error('Clipboard connection closed')) {
      if (!this.pending) return;
      const pending = this.pending; this.pending = null;
      clearTimeout(pending.timer); pending.reject(error);
    }
  }
  globalThis.RelayWriteFlow = WriteFlow;
})();
