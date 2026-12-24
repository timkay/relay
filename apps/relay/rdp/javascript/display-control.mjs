// MS-RDPEDISP. Dynamic-channel transport is shared with graphics.
import {DynamicChannels} from './dynamic-channels.mjs';
const DISPLAY_CHANNEL = 'Microsoft::Windows::RDS::DisplayControl';
const words = values => {
  const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer);
  values.forEach((value,index) => view.setUint32(index * 4,value,true));
  return bytes;
};

export class DisplayControl {
  constructor(send, event, channels = null) {
    this.event = event;
    this.channels = channels || new DynamicChannels(send);
    this.channels.register(DISPLAY_CHANNEL, {
      open: write => { this.write = write; },
      receive: bytes => this.capabilities(bytes),
      close: () => {
        this.write = null; this.caps = null; this.sent = null;
        this.event({stage:'display-control',available:false});
      },
    });
  }
  receive(bytes) { this.channels.receive(bytes); }
  capabilities(bytes) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if (bytes.length !== 20 || view.getUint32(0,true) !== 5 || view.getUint32(4,true) !== 20)
      throw Error('Invalid display-control capabilities');
    const monitors = view.getUint32(8,true), a = view.getUint32(12,true), b = view.getUint32(16,true);
    const area = monitors * a * b;
    if (!monitors || !a || !b || !Number.isSafeInteger(area)) throw Error('Invalid display-control monitor limits');
    this.caps = {area};
    this.event({stage:'display-control',available:true});
    this.flush();
  }
  resize(width,height) {
    if (![width,height].every(value => Number.isInteger(value) && value >= 200 && value <= 4096))
      throw Error('Native RDP desktop dimensions must be between 200 and 4096');
    this.requested = {width:width - width % 2,height}; // MS-RDPEDISP requires even width.
    this.flush();
  }
  flush() {
    if (!this.caps || !this.requested || !this.write) return;
    const {width,height} = this.requested;
    if (width * height > this.caps.area) throw Error('Desktop exceeds the RDP server display limit');
    if (this.sent?.width === width && this.sent.height === height) return;
    // Header, one 40-byte monitor, primary at (0,0), 96 DPI / 100% scaling.
    const layout = words([2,56,40,1,1,0,0,width,height,
      Math.round(width * 25.4 / 96),Math.round(height * 25.4 / 96),0,100,100]);
    this.write(layout);
    this.sent = {width,height};
    this.event({stage:'display-request',width,height});
  }
}
