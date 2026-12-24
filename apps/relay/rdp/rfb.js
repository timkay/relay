import { encodeText } from '../../../js/nicotine/encode-text.js';
import { utf8 } from '../../../js/nicotine/text.js';
import { clipboardBytes, MAX_CLIPBOARD_BYTES } from './clipboard.js';
import '../../../js/nicotine/clipboard/image.js';
import '../remote/clipboard-packets.js';
// A private RFB facade lets Relay reuse its canvas, crop, and input windows.
// This is local IPC; FreeRDP handles the compressed protocol on the network.
export class RdpViewerStream {
  constructor(native, send, writable = () => true) {
    this.native = native; this.send = send; this.writable = writable;
    this.pending = new Uint8Array(); this.stage = 'version';
    this.buttonMask = 0; this.dirty = []; this.requested = false;
    this.send(new Uint8Array(encodeText('RFB 003.008\n')));
  }
  changed(rectangle) {
    const size = this.native.geometry();
    const x = Math.max(0, rectangle.x), y = Math.max(0, rectangle.y);
    const right = Math.min(size.width, rectangle.x + rectangle.width);
    const bottom = Math.min(size.height, rectangle.y + rectangle.height);
    if (right <= x || bottom <= y) return;
    const next = {x,y,right,bottom};
    const covers = (outer,inner) => outer.x<=inner.x && outer.y<=inner.y &&
      outer.right>=inner.right && outer.bottom>=inner.bottom;
    if (this.dirty.some(item=>covers(item,next))) return;
    this.dirty = this.dirty.filter(item=>!covers(next,item));
    this.dirty.push(next);
    // Bound metadata during prolonged backpressure. The bounding rectangle
    // preserves all dirty pixels; pixels themselves stay in FreeRDP's buffer.
    if (this.dirty.length>64) this.dirty=[this.dirty.reduce((area,item)=>({
      x:Math.min(area.x,item.x),y:Math.min(area.y,item.y),
      right:Math.max(area.right,item.right),bottom:Math.max(area.bottom,item.bottom)}))];
  }

  receive(bytes) {
    const joined = new Uint8Array(this.pending.length + bytes.length);
    joined.set(this.pending); joined.set(bytes, this.pending.length); this.pending = joined;
    while (this.consume()) {}
    if (this.pending.length > globalThis.NicotineClipboardImage.MAX_BYTES + 16) throw Error('Invalid RDP viewer input');
  }
  consume() {
    const bytes = this.pending, data = new DataView(bytes.buffer);
    let length = 0;
    if (this.stage === 'version') {
      if (bytes.length < 12) return false;
      if (utf8(bytes.slice(0,12).buffer) !== 'RFB 003.008\n') throw Error('Invalid internal viewer greeting');
      length = 12; this.send(new Uint8Array([1,1])); this.stage = 'security';
    } else if (this.stage === 'security') {
      if (!bytes.length) return false;
      if (bytes[0] !== 1) throw Error('Invalid internal viewer authentication');
      length = 1; this.send(new Uint8Array(4)); this.stage = 'init';
    } else if (this.stage === 'init') {
      if (!bytes.length) return false;
      length = 1;
      const size = this.native.geometry(), name = new Uint8Array(encodeText('Relay RDP'));
      const init = new Uint8Array(24 + name.length), view = new DataView(init.buffer);
      view.setUint16(0, size.width); view.setUint16(2, size.height);
      init.set([32,24,0,1,0,255,0,255,0,255,0,8,16,0,0,0], 4);
      view.setUint32(20, name.length); init.set(name,24);
      this.size = size; this.send(init); this.stage = 'messages';
    } else {
      if (!bytes.length) return false;
      switch (bytes[0]) {
        case 0: // SetPixelFormat
          length = 20;
          if (bytes.length < length) return false;
          if (bytes[4] !== 32 || bytes[6] !== 0 || bytes[7] !== 1 || bytes[14] !== 0 || bytes[15] !== 8 || bytes[16] !== 16) throw Error('Unsupported internal RDP pixel format');
          break;
        case 2: // SetEncodings; the facade always sends Raw.
          if (bytes.length < 4) return false;
          length = 4 + data.getUint16(2) * 4;
          break;
        case 3:
          length = 10;
          if (bytes.length < length) return false;
          this.requested = true;
          if (!bytes[1]) this.fullRequested = true;
          break;
        case 4:
          length = 8;
          if (bytes.length < length) return false;
          this.key(data.getUint32(4), bytes[1] === 1);
          break;
        case 5:
          length = 6;
          if (bytes.length < length) return false;
          this.pointer(bytes[1], data.getUint16(2), data.getUint16(4));
          break;
        case 249: { // Private local facade only; never advertised to VNC servers.
          if (bytes.length < 24) return false;
          const count = data.getUint32(20);
          if (!count || count > 65536) throw Error('Invalid clipboard image chunk');
          length = 24 + count;
          if (bytes.length < length) return false;
          this.imageReceiver ||= new globalThis.RelayClipboardPackets.Receiver();
          const image = this.imageReceiver.receive(bytes.subarray(0, length));
          if (image) this.native.clipboard?.setImage(image);
          this.clipboardAck = data.getUint32(16) + count;
          break;
        }
        case 6:
          if (bytes.length < 8) return false;
          length = 8 + data.getUint32(4);
          if (length > MAX_CLIPBOARD_BYTES + 8) throw Error('Clipboard message too large');
          if (bytes.length < length) return false;
          this.native.clipboard?.setText(utf8(bytes.slice(8, length).buffer));
          break;
        default: throw Error('Unsupported internal viewer input: ' + bytes[0]);
      }
      if (bytes.length < length) return false;
    }
    this.pending = bytes.slice(length); return true;
  }
  clipboard(text) {
    if (globalThis.NicotineClipboardImage.valid(text)) this.clipboardPending = text;
    else { const bytes = clipboardBytes(text); if (bytes) this.clipboardPending = bytes; }
  }
  paint() {
    if (this.stage !== 'messages' || !this.writable()) return;
    if (!this.paintJob && this.clipboardAck !== undefined) {
      const ack = new Uint8Array(8); ack[0] = 250;
      new DataView(ack.buffer).setUint32(4, this.clipboardAck); this.clipboardAck = undefined;
      this.send(ack);
      if (!this.writable()) return;
    }
    // A framebuffer update spans multiple writes. Cut text is a separate RFB
    // message and must wait for the entire update, not just its current packet.
    if (!this.paintJob && this.clipboardPending) {
      const image = globalThis.NicotineClipboardImage.valid(this.clipboardPending);
      const bytes = image ? globalThis.NicotineClipboardImage.decode(this.clipboardPending) : this.clipboardPending;
      if (image) this.clipboardImageJob = {image:this.clipboardPending, bytes, offset:0};
      else {
        this.clipboardImageJob = null;
        const packet = new Uint8Array(8 + bytes.length); packet[0] = 3;
        new DataView(packet.buffer).setUint32(4, bytes.length); packet.set(bytes, 8); this.send(packet);
      }
      this.clipboardPending = null;
      if (!this.writable()) return;
    }
    if (!this.paintJob && this.clipboardImageJob) {
      const job = this.clipboardImageJob;
      const packet = globalThis.RelayClipboardPackets.packet(job.image, job.bytes, job.offset);
      job.offset += packet.length - 24;
      if (job.offset === job.bytes.length) this.clipboardImageJob = null;
      this.send(packet);
      if (!this.writable()) return;
    }
    if (!this.paintJob) {
      if (!this.requested || !this.dirty.length) return;
      const size=this.native.geometry();
      const resized=size.width!==this.size.width || size.height!==this.size.height;
      const areas=resized || this.fullRequested ? [{x:0,y:0,right:size.width,bottom:size.height}] : this.dirty;
      const rectangles=[];
      for (const area of areas) {
        const width=area.right-area.x, rows=Math.max(1,Math.floor(262128/(width*4)));
        for (let y=area.y;y<area.bottom;y+=rows)
          rectangles.push({x:area.x,y,width,height:Math.min(rows,area.bottom-y)});
      }
      const header=new Uint8Array(4);new DataView(header.buffer).setUint16(2,rectangles.length+(resized?1:0));
      this.paintJob={header,resize:resized?size:null,rectangles,index:0};
      this.dirty=[];this.requested=false;this.fullRequested=false;
    }
    // Once a wire update begins, its declared rectangles must finish in order.
    // Unsent pixels are copied from the latest decoded desktop, not a snapshot.
    while (this.paintJob && this.writable()) {
      const job=this.paintJob;
      if (job.header) { const header=job.header;job.header=null;this.send(header);continue; }
      if (job.resize) {
        const size=job.resize, rectangle=new Uint8Array(12),view=new DataView(rectangle.buffer);
        view.setUint16(4,size.width);view.setUint16(6,size.height);view.setInt32(8,-223);
        this.size=size;job.resize=null;this.send(rectangle);continue;
      }
      const area=job.rectangles[job.index++];
      if (!area) { this.paintJob=null;break; }
      const {x,y,width,height}=area, packet=new Uint8Array(12+width*height*4),view=new DataView(packet.buffer);
      view.setUint16(0,x);view.setUint16(2,y);view.setUint16(4,width);view.setUint16(6,height);
      const current=this.native.geometry(), columns=Math.max(0,Math.min(width,current.width-x));
      // A desktop resize can arrive while the previous wire update drains.
      // Finish its old dimensions safely, then send the pending resize update.
      const rows=Math.max(0,Math.min(height,current.height-y));
      if (columns && rows) this.native.copyRectangle(packet,12,x,y,columns,rows,width*4);
      this.send(packet);
    }
  }
  pointer(mask,x,y) {
    const input = this.native.pointer(this.native.context,304), rdp = this.native.rdp;
    rdp.freerdp_input_send_mouse_event(input,0x0800,x,y);
    for (const [bit,flag] of [[1,0x1000],[2,0x4000],[4,0x2000]]) if ((mask^this.buttonMask)&bit) {
      rdp.freerdp_input_send_mouse_event(input,flag | (mask&bit ? 0x8000 : 0),x,y);
    }
    for (const [bit,flag] of [[8,0x0278],[16,0x0388],[32,0x0588],[64,0x0478]]) if (mask&bit) rdp.freerdp_input_send_mouse_event(input,flag,x,y);
    this.buttonMask=mask;
  }
  key(key,down) {
    const input = this.native.pointer(this.native.context,304), rdp = this.native.rdp;
    const special = {0xff08:8,0xff09:9,0xff0d:13,0xff1b:27,0xffff:46,0xff50:36,0xff51:37,0xff52:38,0xff53:39,0xff54:40,0xff55:33,0xff56:34,0xff57:35,0xff63:45,0xffe1:160,0xffe2:161,0xffe3:162,0xffe4:163,0xffe9:164,0xffea:165,0xffeb:91,0xffec:92,0xffe5:20,0xff7f:144,0xff14:145,0xff13:19,0xff61:44,0xff67:93};
    const punctuation = {'-':189,'_':189,'=':187,'+':187,'[':219,'{':219,']':221,'}':221,
      '\\':220,'|':220,';':186,':':186,"'":222,'"':222,',':188,'<':188,'.':190,'>':190,'/':191,'?':191,'`':192,'~':192,
      '!':49,'@':50,'#':51,'$':52,'%':53,'^':54,'&':55,'*':56,'(':57,')':48};
    let virtual = special[key] ?? (key < 128 ? punctuation[String.fromCharCode(key)] : undefined);
    if (key >= 0xffbe && key <= 0xffd5) virtual = 112+key-0xffbe;
    if (key >= 97 && key <= 122) virtual = key-32;
    if (key >= 65 && key <= 90 || key >= 48 && key <= 57 || key === 32) virtual = key;
    if (virtual !== undefined) {
      // VK_SNAPSHOT has both SysRq (54) and Print Screen (E0 37) mappings.
      // Select the extended key explicitly; the normal mapping is nonzero.
      if (virtual === 44) virtual |= 0x100;
      const scan = this.native.winpr.u32.GetVirtualScanCodeFromVirtualKeyCode(virtual,4) ||
        this.native.winpr.u32.GetVirtualScanCodeFromVirtualKeyCode(virtual | 0x100,4);
      if (!scan) return;
      rdp.freerdp_input_send_keyboard_event_ex(input,down?1:0,0,scan);
    } else {
      const unicode = key >= 0x01000000 ? key-0x01000000 : key;
      if (unicode <= 0x10ffff) for (const character of String.fromCodePoint(unicode).split('')) {
        rdp.freerdp_input_send_unicode_keyboard_event(input,down?0:0x8000,character.charCodeAt(0));
      }
    }
  }
}
