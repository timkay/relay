import { encodeText } from '../../../js/nicotine/encode-text.js';
import '../../../js/nicotine/clipboard/image.js';

// Text is bounded before entering the private viewer socket. CF_UNICODETEXT
// uses UTF-16LE on RDP; the private RFB facade carries UTF-8 instead of Latin-1.
export const MAX_CLIPBOARD_BYTES = 1024 * 1024 - 64;
const UNICODE_TEXT = 13;
const DIB = 8;
const DIB_V5 = 17;

export function clipboardBytes(text) {
  if (typeof text !== 'string' || text.length > MAX_CLIPBOARD_BYTES || text.includes('\0')) return null;
  try {
    const bytes = new Uint8Array(encodeText(text));
    return bytes.length <= MAX_CLIPBOARD_BYTES ? bytes : null;
  } catch (_) { return null; } // Unpaired UTF-16 surrogates are not valid text.
}

// FreeRDP 3 public CliprdrClientContext and CLIPRDR_* structures, LP64 (Linux and Mac).
// Source: include/freerdp/{client,channels}/cliprdr.h. No file redirection,
// HTML, files, OS clipboard access or logging of clipboard contents.
export class RdpClipboard {
  constructor(native, received) {
    this.native = native;
    this.received = received;
    this.text = null;
    this.revision = 0;
    this.requestRevision = null;
    this.calls = new Map();
  }
  report(stage) {
    this.native.status({action:'rdp-clipboard-status', stage, attached:!!this.context, ready:!!this.ready});
  }
  attach(context) {
    this.context = context;
    this.report('attached');
    this.calls.clear();
    const listen = (offset, handler) => this.native.callback(context, offset,
      Native.callback.i32(null, null, (_context, message) => {
        try { handler(message); }
        catch (_) { this.native.status({action:'rdp-clipboard-error', detail:'RDP clipboard exchange failed.'}); }
        return 0;
      }));
    listen(32, () => this.monitorReady());
    listen(56, message => this.formats(message));
    listen(72, message => this.report(this.native.read(message, 2, Uint16Array) & 1
      ? 'Windows accepted formats' : 'Windows rejected formats'));
    listen(120, message => this.request(message));
    listen(136, message => this.response(message));
  }
  detach() {
    this.context = null;
    this.ready = false;
    this.remoteUnicode = false;
    this.remoteImage = false;
    this.requestRevision = null;
    this.calls.clear();
  }
  call(offset, message) {
    if (!this.context) return;
    if (!this.calls.has(offset)) this.calls.set(offset, Native.function(this.native.pointer(this.context, offset)));
    if (this.calls.get(offset)(this.context, message)) throw Error('Clipboard channel send failed');
  }
  monitorReady() {
    const general = new ArrayBuffer(12), cap = new DataView(general);
    cap.setUint16(0, 1, true); cap.setUint16(2, 12, true);
    cap.setUint32(4, 2, true); cap.setUint32(8, 2, true); // v2; long format names only
    const capabilities = new ArrayBuffer(24), fields = new DataView(capabilities);
    fields.setUint32(8, 1, true);
    fields.setBigUint64(16, Native.address(general), true);
    this.call(24, capabilities);
    this.ready = true;
    this.report('monitor ready');
    this.announce();
  }
  setText(text) {
    if (!clipboardBytes(text)) return;
    this.text = text.replace(/\r\n/g, '\n');
    this.image = null;
    // A response to an earlier remote owner must not overwrite a newer copy.
    this.revision++;
    this.remoteUnicode = false;
    this.remoteImage = false;
    this.report('local text received');
    if (this.ready) this.announce();
  }
  setImage(image) {
    if (!globalThis.NicotineClipboardImage.valid(image)) return;
    this.image = image; this.text = null; this.revision++;
    this.remoteUnicode = false; this.remoteImage = false;
    if (this.ready) this.announce();
  }
  announce() {
    const format = new ArrayBuffer(16), list = new ArrayBuffer(24), fields = new DataView(list);
    new DataView(format).setUint32(0, this.image ? DIB : UNICODE_TEXT, true);
    fields.setUint32(8, this.text === null && !this.image ? 0 : 1, true);
    fields.setBigUint64(16, Native.address(format), true);
    this.call(48, list);
    this.report('format announced');
  }
  formats(message) {
    const count = this.native.read(message, 8, Uint32Array);
    const formats = this.native.pointer(message, 16);
    this.revision++;
    this.remoteUnicode = false;
    this.remoteImage = false;
    if (count <= 4096 && (!count || !Native.isNull(formats))) {
      for (let index = 0; index < count; index++) {
        if (this.native.read(formats, index * 16, Uint32Array) === UNICODE_TEXT) this.remoteUnicode = true;
        const format = this.native.read(formats, index * 16, Uint32Array);
        if (format === DIB || format === DIB_V5 && !this.remoteImage) this.remoteImage = format;
      }
    }
    this.report(this.remoteImage ? 'Windows offered image' : this.remoteUnicode
      ? 'Windows offered text' : 'Windows offered no supported format');
    const response = new ArrayBuffer(8);
    new DataView(response).setUint16(2, count <= 4096 ? 1 : 2, true);
    this.call(64, response);
    this.requestRemote();
  }
  requestRemote() {
    if ((!this.remoteUnicode && !this.remoteImage) || this.requestRevision !== null) return;
    const request = new ArrayBuffer(12);
    this.requestFormat = this.remoteImage || UNICODE_TEXT;
    new DataView(request).setUint32(8, this.requestFormat, true);
    this.requestRevision = this.revision;
    this.call(112, request);
    this.report('requested Windows clipboard');
  }
  request(message) {
    this.report('Windows requested text');
    const wanted = this.native.read(message, 8, Uint32Array);
    const response = new ArrayBuffer(16), fields = new DataView(response);
    let data;
    if (wanted === DIB && this.image) {
      data = globalThis.NicotineClipboardImage.dib(this.image);
      fields.setUint16(2, 1, true); fields.setUint32(4, data.byteLength, true);
      fields.setBigUint64(8, Native.address(data.buffer), true);
    } else if (wanted === UNICODE_TEXT && this.text !== null) {
      const text = this.text.replace(/\r?\n/g, '\r\n');
      if (text.length > MAX_CLIPBOARD_BYTES) {
        fields.setUint16(2, 2, true);
        this.call(128, response);
        return;
      }
      data = new Uint16Array(text.length + 1);
      for (let index = 0; index < text.length; index++) data[index] = text.charCodeAt(index);
      fields.setUint16(2, 1, true);
      fields.setUint32(4, data.byteLength, true);
      fields.setBigUint64(8, Native.address(data.buffer), true);
    } else fields.setUint16(2, 2, true);
    this.call(128, response);
    this.report(fields.getUint16(2, true) & 1 ? 'clipboard data sent to Windows' : 'Windows requested unavailable format');
  }
  response(message) {
    const requested = this.requestRevision;
    this.requestRevision = null;
    if (requested === null) return;
    if (requested !== this.revision) { this.report('discarded stale Windows response'); this.requestRemote(); return; }
    this.report('Windows clipboard response received');
    const length = this.native.read(message, 4, Uint32Array);
    if (this.requestFormat === DIB || this.requestFormat === DIB_V5) {
      if (!(this.native.read(message, 2, Uint16Array) & 1) || length < 40 || length > globalThis.NicotineClipboardImage.MAX_BYTES + 124) return;
      const pointer = this.native.pointer(message, 8);
      if (Native.isNull(pointer)) return;
      const bytes = new Uint8Array(length);
      this.native.c.ptr.memcpy(bytes.buffer, pointer, BigInt(length));
      try { this.received(globalThis.NicotineClipboardImage.fromDib(bytes)); }
      catch (_) { this.native.status({action:'rdp-clipboard-error', detail:'Unsupported Windows clipboard image.'}); }
      return;
    }
    if (!(this.native.read(message, 2, Uint16Array) & 1) || length < 2 || length % 2 || length > (MAX_CLIPBOARD_BYTES + 1) * 2) return;
    const pointer = this.native.pointer(message, 8);
    if (Native.isNull(pointer)) return;
    const units = new Uint16Array(length / 2);
    this.native.c.ptr.memcpy(units.buffer, pointer, BigInt(length));
    const end = units.indexOf(0);
    if (end < 0) return;
    let text = '';
    for (let offset = 0; offset < end; offset += 4096) text += String.fromCharCode(...units.subarray(offset, Math.min(end, offset + 4096)));
    text = text.replace(/\r\n/g, '\n');
    if (clipboardBytes(text)) this.received(text);
  }
}
