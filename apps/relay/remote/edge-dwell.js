// The original crossing owns the deadline, including when another strip is
// entered at a corner. Only a leave into the central rectangle cancels it.
globalThis.RelayEdgeDwell = class EdgeDwell {
  static delay = 500;
  constructor(log) { this.log = log; this.cancel(); }
  enter(edge, activate, now = Date.now()) {
    if (this.target != null) {
      if (this.activate && this.leftBandEvent) {
        this.log?.('edge-strip-reentry', {edge, originalEdge:this.target, elapsedMs:now - this.started});
        this.leftBandEvent = false;
      }
      return false;
    }
    this.target = edge;
    this.activate = activate;
    this.started = now;
    this.deadline = now + EdgeDwell.delay;
    return true;
  }
  leave(x, y, width, height, thickness = 6, now = Date.now()) {
    if (this.target == null) return;
    const interior = x >= thickness && x < width - thickness && y >= thickness && y < height - thickness;
    if (this.activate) this.log?.('edge-strip-leave', {edge:this.target, x, y, width, height, interior, elapsedMs:now - this.started});
    if (interior) this.cancel();
    else this.leftBandEvent = true;
  }
  cancel() {
    this.target = null;
    this.activate = null;
    this.leftBandEvent = false;
    this.deadline = 0;
  }
  tick(now = Date.now()) {
    if (!this.activate || now < this.deadline) return;
    const activate = this.activate;
    this.activate = null;
    activate();
  }
};
