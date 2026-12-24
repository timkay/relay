import {RdpViewerStream} from '../rfb.js';
import {graphicsMessage} from './avc420.mjs';

// Reuse Relay's local RFB canvas bridge. These bytes never reach the RDP server.
export class JavascriptRdpViewer extends RdpViewerStream {
  constructor(session,send,writable,encoded = false,now = Date.now) {
    const desktop = {
      clipboard: session.clipboard,
      width:session.width,height:session.height,pixels:encoded ? null : new Uint8Array(session.width * session.height * 4),
      geometry() { return {width:this.width,height:this.height}; },
      copyRectangle(target,offset,x,y,width,height,stride) {
        for (let row = 0; row < height; row++) {
          const start = ((y + row) * this.width + x) * 4;
          target.set(this.pixels.subarray(start,start + width * 4),offset + row * stride);
        }
      },
    };
    super(desktop,send,writable);
    this.session = session;
    this.now = now;
    this.encoded = encoded;
    this.updates = [];
    this.queuedBytes = 0;
  }
  // Private RFB encoding 0x524450 carries an unchanged RDP bitmap update.
  // Preserve every update in order; dropping a delta would corrupt the desktop.
  encodedUpdate(payload) {
    if (this.queuedBytes + payload.length > 8 * 1024 * 1024)
      throw Error('RDP graphics queue exceeded 8 MiB');
    this.updates.push({payload:payload.slice(),width:this.session.width,height:this.session.height});
    this.queuedBytes += payload.length;
    this.paint();
  }
  progressiveUpdate({payload,left,top,width,height}) {
    if (this.queuedBytes + payload.length > 8 * 1024 * 1024)
      throw Error('RDP graphics queue exceeded 8 MiB');
    this.updates.push({payload,encoding:0x524447,left,top,width,height});
    this.queuedBytes += payload.length;
    this.paint();
  }
  graphicsUpdate(message) {
    const payload = graphicsMessage(message);
    if (this.queuedBytes + payload.length > 64 * 1024 * 1024)
      throw Error('RDP graphics queue exceeded 64 MiB');
    this.updates.push({payload,encoding:0x524448,width:this.session.width,height:this.session.height});
    this.queuedBytes += payload.length;
    this.paint();
  }
  consume() {
    // Acknowledge a GFX frame only after the WebView decoded and painted all
    // preceding operations. This local message is never sent to an RDP server.
    if (this.stage === 'messages' && this.pending[0] === 248) {
      if (this.pending.length < 8) return false;
      if (this.pending[1] || this.pending[2] || this.pending[3])
        throw Error('Invalid RDP graphics presentation acknowledgement');
      const frameId = new DataView(this.pending.buffer,this.pending.byteOffset,8).getUint32(4);
      this.pending = this.pending.slice(8);
      this.session.acknowledgeGraphics(frameId);
      return true;
    }
    return super.consume();
  }
  resize(width,height) {
    this.pendingDrag = null;
    this.lastDragAt = undefined;
    this.native.width = width; this.native.height = height;
    if (!this.encoded) { this.native.pixels = new Uint8Array(width * height * 4); return; }
    // Queue DesktopSize behind old rectangles, even if one is partly written.
    this.updates.push({width,height});
    this.paint();
  }
  paint() {
    // The desktop adapter polls even when no further input or video arrives.
    if (this.pendingDrag && this.now() >= this.pendingDrag.due) this.flushDrag();
    if (!this.encoded) return super.paint();
    // Clipboard messages can precede graphics, but cannot interrupt a frame
    // already split across writes to the local viewer socket.
    if (!this.output) super.paint();
    if (this.stage !== 'messages' || !this.requested) return;
    while (this.writable() && (this.output || this.updates.length)) {
      if (!this.output) {
        const {payload,width,height,raw,encoding = 0x524450,left = 0,top = 0} = this.updates.shift();
        this.queuedBytes -= payload?.length || 0;
        const packet = new Uint8Array(payload ? (raw ? 16 : 20) + payload.length : 16), view = new DataView(packet.buffer);
        view.setUint16(2,1);
        view.setUint16(4,left); view.setUint16(6,top);
        view.setUint16(8,width);
        view.setUint16(10,height);
        view.setInt32(12,payload ? (raw ? 0 : encoding) : -223);
        if (payload) {
          if (raw) packet.set(payload,16);
          else { view.setUint32(16,payload.length); packet.set(payload,20); }
        }
        this.output = packet;
        this.outputOffset = 0;
      }
      const end = Math.min(this.output.length,this.outputOffset + 262144);
      this.send(this.output.subarray(this.outputOffset,end));
      this.outputOffset = end;
      if (end === this.output.length) { this.output = null; super.paint(); }
    }
  }
  update(rectangles) {
    if (this.encoded) {
      for (const rect of rectangles) {
        if (this.queuedBytes + rect.rgba.length > 64 * 1024 * 1024)
          throw Error('RDP decoded graphics queue exceeded 64 MiB');
        this.updates.push({payload:rect.rgba,raw:true,left:rect.left,top:rect.top,width:rect.width,height:rect.height});
        this.queuedBytes += rect.rgba.length;
        this.paint();
      }
      return;
    }
    const desktop = this.native;
    for (const rect of rectangles) {
      for (let row = 0; row < rect.height; row++) {
        const start = row * rect.width * 4;
        desktop.pixels.set(rect.rgba.subarray(start,start + rect.width * 4),((rect.top + row) * desktop.width + rect.left) * 4);
      }
      this.changed({x:rect.left,y:rect.top,width:rect.width,height:rect.height});
    }
    this.paint();
  }
  flushDrag() {
    const {x,y} = this.pendingDrag;
    this.pendingDrag = null;
    this.lastDragAt = this.now();
    this.session.input(0x8001,0x0800,x,y);
  }
  pointer(mask,x,y) {
    // On long round trips, avoid asking the server to redraw a moving window
    // at every mouse sample. Keep at most one unsent position. A button or
    // wheel event carries its own newer position and always goes immediately.
    this.pendingDrag = null;
    if (mask === 1 && this.buttonMask === 1) {
      const now = this.now();
      const link = this.session.autoDetect?.lastResult;
      if (link && now >= link.time && now - link.time < 10000 && link.averageRTT >= 100) {
        // Aim for three moves in flight. Always allow an update within 150 ms.
        const interval = Math.min(150, Math.ceil(link.averageRTT / 3));
        if (this.lastDragAt !== undefined && now >= this.lastDragAt && now < this.lastDragAt + interval) {
          this.pendingDrag = {x,y,due:this.lastDragAt + interval};
          return;
        }
      }
      this.lastDragAt = now;
    } else this.lastDragAt = undefined;
    this.session.input(0x8001,0x0800,x,y);
    for (const [bit,flag] of [[1,0x1000],[2,0x4000],[4,0x2000]]) {
      if ((mask ^ this.buttonMask) & bit) this.session.input(0x8001,flag | (mask & bit ? 0x8000 : 0),x,y);
    }
    for (const [bit,flag] of [[8,0x0278],[16,0x0388],[32,0x0588],[64,0x0478]]) {
      if (mask & bit) this.session.input(0x8001,flag,x,y);
    }
    this.buttonMask = mask;
  }
  key(key,down) {
    if (this.pendingDrag) this.flushDrag();
    // Set-1 scan codes for physical modifiers, navigation and US shortcut keys.
    const special = {0xff08:0x0e,0xff09:0x0f,0xff0d:0x1c,0xff1b:1,0xffff:0x153,
      0xff50:0x147,0xff51:0x14b,0xff52:0x148,0xff53:0x14d,0xff54:0x150,
      0xff55:0x149,0xff56:0x151,0xff57:0x14f,0xff63:0x152,
      0xffe1:0x2a,0xffe2:0x36,0xffe3:0x1d,0xffe4:0x11d,
      0xffe9:0x38,0xffea:0x138,0xffeb:0x15b,0xffec:0x15c,
      0xffe5:0x3a,0xff7f:0x45,0xff14:0x46,0xff61:0x137,0xff67:0x15d};
    let scan = special[key];
    if (key >= 0xffbe && key <= 0xffc7) scan = 0x3b + key - 0xffbe;
    if (key === 0xffc8 || key === 0xffc9) scan = 0x57 + key - 0xffc8;
    const rows = [['1234567890-=',2],['qwertyuiop[]',0x10],['asdfghjkl;\'',0x1e],['zxcvbnm,./',0x2c]];
    if (key < 128) {
      const character = String.fromCharCode(key).toLowerCase();
      for (const [characters,start] of rows) {
        const index = characters.indexOf(character);
        if (index >= 0) scan = start + index;
      }
      if (key === 32) scan = 0x39;
      if (key === 92) scan = 0x2b;
      if (key === 96) scan = 0x29;
    }
    if (scan !== undefined) {
      this.session.input(4,(down ? 0 : 0x8000) | (scan & 0x100),scan & 255,0);
    } else {
      const codepoint = key >= 0x01000000 ? key - 0x01000000 : key;
      if (codepoint < 0 || codepoint > 0x10ffff || key >= 0xff00 && key <= 0xffff) return;
      for (const unit of String.fromCodePoint(codepoint).split(''))
        this.session.input(5,down ? 0 : 0x8000,unit.charCodeAt(0),0);
    }
  }
}
