// FreeRDP 3 DisplayControl channel, public LP64 client context and monitor layout.
// Changing a desktop uses the existing authenticated session, not a reconnect.
export class RdpDisplay {
  constructor(native) { this.native = native; }
  attach(context) {
    this.context = context;
    this.ready = false;
    this.sendLayout = Native.function(this.native.pointer(context, 24));
    this.native.callback(context, 16, Native.callback.i32(null, 0, 0, 0,
      (_context, monitors, factorA, factorB) => {
        this.maximumArea = monitors * factorA * factorB;
        this.ready = monitors > 0;
        this.native.status({action:'rdp-display-status',stage:'ready'});
        this.flush();
        return 0;
      }));
  }
  detach() { this.context = null; this.ready = false; this.sendLayout = null; }
  request(width, height) {
    if (![width,height].every(value => Number.isInteger(value) && value >= 200 && value <= 8192))
      throw Error('RDP desktop dimensions must be between 200 and 8192 pixels');
    // RDPEDISP requires an even width.
    this.pending = {width:width - width % 2,height};
    this.flush();
  }
  flush() {
    if (!this.ready || !this.pending) return;
    const {width,height} = this.pending;
    if (width * height > this.maximumArea) {
      this.pending = null;
      this.native.status({action:'rdp-display-status',stage:'rejected',detail:'Requested desktop exceeds the server display limit'});
      return;
    }
    const current = this.native.geometry();
    if (current.width === width && current.height === height) { this.pending = null; return; }
    // Primary monitor at (0,0), physical size in mm, normal orientation, 100% DPI.
    const layout = new Uint32Array([1,0,0,width,height,
      Math.round(width * 25.4 / 96),Math.round(height * 25.4 / 96),0,100,100]);
    const result = this.sendLayout(this.context, 1, layout.buffer);
    this.pending = null;
    this.native.status({action:'rdp-display-status',stage:result ? 'failed' : 'requested',width,height,
      ...(result ? {detail:'RDP display request failed: ' + result} : {})});
  }
}
