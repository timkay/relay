// MS-RDPECLIP cliprdr channel. Unicode text and outgoing CF_DIB bitmaps.
import {clipboardBytes, MAX_CLIPBOARD_BYTES} from '../clipboard.js';
import {utf16, uint32} from './ntlm.mjs';

export const CLIPBOARD_CHANNEL_LIMIT = (MAX_CLIPBOARD_BYTES + 1) * 2 + 8;
export const CLIPBOARD_SEND_LIMIT = globalThis.NicotineClipboardImage.MAX_BYTES + 40 + 8;
const UNICODE_TEXT = 13, DIB = 8;
function validText(text) {
  if (!clipboardBytes(text)) return false;
  for (const character of text) {
    const point = character.codePointAt(0);
    if (point >= 0xd800 && point <= 0xdfff) return false;
  }
  return true;
}

export class JavascriptRdpClipboard {
  constructor(send, received, status = () => {}) {
    this.send = send;
    this.received = received;
    this.status = status;
    this.text = null;
    this.revision = 0;
    this.requestRevision = null;
  }
  message(type, flags = 0, body = new Uint8Array()) {
    const bytes = new Uint8Array(8 + body.length), view = new DataView(bytes.buffer);
    view.setUint16(0, type, true);
    view.setUint16(2, flags, true);
    view.setUint32(4, body.length, true);
    bytes.set(body, 8);
    this.send(bytes);
  }
  receive(bytes) {
    if (bytes.length < 8 || bytes.length > CLIPBOARD_CHANNEL_LIMIT) throw Error('Invalid RDP clipboard header');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const type = view.getUint16(0, true), flags = view.getUint16(2, true);
    if (view.getUint32(4, true) !== bytes.length - 8) throw Error('Invalid RDP clipboard length');
    const body = bytes.subarray(8);
    switch (type) {
      case 1:
        if (body.length || this.ready) throw Error('Invalid RDP clipboard initialization');
        // One general capability set: version 2, long format names only.
        this.message(7, 0, new Uint8Array([1,0,0,0,1,0,12,0,2,0,0,0,2,0,0,0]));
        this.ready = true;
        this.status('monitor ready');
        this.announce();
        break;
      case 2: this.formats(body); break;
      case 3:
        if (body.length || !(flags & 3)) throw Error('Invalid RDP clipboard format response');
        this.status(flags & 1 ? 'remote accepted clipboard formats' : 'remote rejected clipboard formats');
        break;
      case 4:
        if (body.length !== 4) throw Error('Invalid RDP clipboard data request');
        this.request(new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0, true));
        break;
      case 5: this.response(flags, body); break;
      case 7: this.capabilities(body); break;
      default: throw Error('Unnegotiated RDP clipboard message ' + type);
    }
  }
  capabilities(bytes) {
    if (bytes.length < 4) throw Error('Truncated RDP clipboard capabilities');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint16(0, true);
    let offset = 4;
    for (let index = 0; index < count; index++) {
      if (offset + 4 > bytes.length) throw Error('Truncated RDP clipboard capability');
      const type = view.getUint16(offset, true), length = view.getUint16(offset + 2, true);
      if (length < 4 || offset + length > bytes.length) throw Error('Invalid RDP clipboard capability');
      if (type === 1) {
        if (length !== 12) throw Error('Invalid general clipboard capability');
        this.longNames = !!(view.getUint32(offset + 8, true) & 2);
      }
      offset += length;
    }
    if (offset !== bytes.length) throw Error('Unexpected RDP clipboard capability bytes');
  }
  setText(text) {
    if (!validText(text)) return false;
    text = text.replace(/\r\n/g, '\n');
    if (text.replace(/\n/g, '\r\n').length > MAX_CLIPBOARD_BYTES) return false;
    return this.setContent(text, null);
  }
  setImage(image) {
    if (image?.format || !globalThis.NicotineClipboardImage.valid(image)) return false;
    return this.setContent(null, image);
  }
  setContent(text, image) {
    this.image = image;
    this.text = text;
    this.revision++;
    this.remoteUnicode = false;
    if (this.ready) this.announce();
    return true;
  }
  announce() {
    // An empty initial list does not claim ownership of an empty text value.
    const formats = new Uint8Array(this.text === null && !this.image ? 0 : this.longNames ? 6 : 36);
    if (formats.length) new DataView(formats.buffer).setUint32(0, this.image ? DIB : UNICODE_TEXT, true);
    this.message(2, 0, formats);
  }
  formats(bytes) {
    if (!this.ready) throw Error('RDP clipboard formats before initialization');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let unicode = false;
    for (let offset = 0; offset < bytes.length;) {
      if (offset + 4 > bytes.length) throw Error('Truncated RDP clipboard format');
      unicode ||= view.getUint32(offset, true) === UNICODE_TEXT;
      offset += 4;
      if (this.longNames) {
        for (;;) {
          if (offset + 2 > bytes.length) throw Error('Unterminated RDP clipboard format name');
          const unit = view.getUint16(offset, true);
          offset += 2;
          if (!unit) break;
        }
      } else {
        offset += 32;
        if (offset > bytes.length) throw Error('Truncated short clipboard format name');
      }
    }
    this.revision++;
    this.text = null;
    this.image = null;
    this.remoteUnicode = unicode;
    this.message(3, 1);
    this.requestRemote();
  }
  requestRemote() {
    // There is no request ID on the wire. Serialize requests across ownership
    // changes, discarding old replies before asking the latest owner.
    if (!this.remoteUnicode || this.requestRevision !== null) return;
    this.requestRevision = this.revision;
    this.message(4, 0, uint32(UNICODE_TEXT));
  }
  request(format) {
    if (format === DIB && this.image) {
      this.message(5, 1, globalThis.NicotineClipboardImage.dib(this.image));
      this.status('bitmap sent to clipboard channel');
      return;
    }
    if (format !== UNICODE_TEXT || this.text === null) { this.message(5, 2); return; }
    this.message(5, 1, utf16(this.text.replace(/\n/g, '\r\n') + '\0'));
    this.status('text delivered to remote');
  }
  response(flags, bytes) {
    const revision = this.requestRevision;
    this.requestRevision = null;
    if (revision === null) return;
    if (revision !== this.revision) { this.requestRemote(); return; }
    if (!(flags & 1) || bytes.length < 2 || bytes.length % 2) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let text = '', terminated = false;
    for (let offset = 0; offset < bytes.length; offset += 2) {
      const unit = view.getUint16(offset, true);
      if (!unit) { terminated = true; break; }
      text += String.fromCharCode(unit);
    }
    text = text.replace(/\r\n/g, '\n');
    if (terminated && validText(text)) this.received(text);
  }
}
