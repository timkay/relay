// Shared by the native coordinator and WebView. Small JSON pieces also fit the
// optional Qt host's 20,000-character window channel, even after JSON escaping.
(() => {
  const limit = 1048576 - 64;
  const imageChunk = 12000; // Base64 cannot expand through JSON escaping.
  let sequence = 0;
  class ClipboardTransfer {
    static valid(text) {
      if (globalThis.NicotineClipboardImage?.valid(text)) return true;
      if (typeof text !== 'string' || text.length > limit || text.includes('\0')) return false;
      let bytes = 0;
      for (const character of text) {
        const code = character.codePointAt(0);
        bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
        if (bytes > limit) return false;
      }
      return true;
    }
    static send(text, send) {
      if (!this.valid(text)) return false;
      if (typeof text !== 'string') {
        const id = String(++sequence);
        for (let offset = 0; offset < text.pixels.length; offset += imageChunk) {
          send({id, image:metadata(text), pixels:text.pixels.slice(offset, offset + imageChunk),
            first:offset === 0, last:offset + imageChunk >= text.pixels.length});
        }
        return true;
      }
      for (let offset = 0; offset < text.length || offset === 0; offset += 2000) {
        send({text: text.slice(offset, offset + 2000), first: offset === 0,
          last: offset + 2000 >= text.length});
      }
      return true;
    }
    reset() { this.text = undefined; this.image = null; this.imageId = undefined; this.parts = null; this.length = 0; }
    receive(part, complete) {
      if (part?.image) {
        if (part.first === false && (!this.image || part.id !== this.imageId)) return false;
        const image = part.image, helper = globalThis.NicotineClipboardImage;
        const byteLength = image.format ? image.byteLength : image.width * image.height * 4;
        if (!helper?.size(image.width, image.height) || image.type !== 'image' ||
            (image.format && !['png','jpeg','tiff'].includes(image.format)) ||
            !Number.isInteger(byteLength) || byteLength < 1 || byteLength > helper.MAX_BYTES ||
            typeof part.id !== 'string' || !part.id ||
            typeof part.pixels !== 'string' || !part.pixels.length || part.pixels.length > imageChunk ||
            typeof part.first !== 'boolean' || typeof part.last !== 'boolean') { this.reset(); return false; }
        if (part.first) { this.reset(); this.image = image; this.imageId = part.id; this.parts = []; }
        if (!this.image || image.width !== this.image.width || image.height !== this.image.height ||
            image.format !== this.image.format || image.byteLength !== this.image.byteLength ||
            this.length + part.pixels.length > Math.ceil(byteLength / 3) * 4) {
          this.reset(); return false;
        }
        this.parts.push(part.pixels); this.length += part.pixels.length;
        if (part.last) {
          const value = {...this.image, pixels:this.parts.join('')}; this.reset();
          if (!helper.valid(value)) return false;
          complete(value);
        }
        return true;
      }
      if (!part || typeof part.text !== 'string' || part.text.length > 2000 ||
          typeof part.first !== 'boolean' || typeof part.last !== 'boolean') {
        this.reset(); return false;
      }
      if (part.first) { this.reset(); this.text = ''; }
      if (this.text === undefined) return false;
      if (this.text.length + part.text.length > limit) { this.reset(); return false; }
      this.text += part.text;
      if (part.last) {
        const text = this.text;
        this.reset();
        if (!ClipboardTransfer.valid(text)) return false;
        complete(text);
      }
      return true;
    }
  }
  function metadata(image) {
    return {type:'image',width:image.width,height:image.height,
      ...(image.format ? {format:image.format,byteLength:image.byteLength} : {})};
  }
  class Sender {
    constructor(send) { this.send = send; }
    reset() { this.current = null; this.next = undefined; }
    submit(value) {
      if (!ClipboardTransfer.valid(value)) return false;
      if (this.current) { this.next = value; return true; }
      if (typeof value === 'string') return ClipboardTransfer.send(value, this.send);
      this.current = {value, offset:0, id:String(++sequence)};
      this.chunk(); return true;
    }
    chunk() {
      const job = this.current, value = job.value, offset = job.offset;
      const pixels = value.pixels.slice(offset, offset + imageChunk);
      job.offset += pixels.length;
      this.send({image:metadata(value), pixels,
        first:offset === 0, last:job.offset === value.pixels.length, id:job.id});
    }
    acknowledge(ack) {
      const job = this.current;
      if (!job || ack?.id !== job.id || ack.offset !== job.offset) return;
      if (job.offset < job.value.pixels.length) { this.chunk(); return; }
      this.current = null;
      const next = this.next; this.next = undefined;
      if (next !== undefined) this.submit(next);
    }
  }
  ClipboardTransfer.Sender = Sender;
  globalThis.RelayClipboardTransfer = ClipboardTransfer;
})();
