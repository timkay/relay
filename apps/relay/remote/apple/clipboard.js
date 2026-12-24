// Apple's rich pasteboard archive, carried inside encrypted RFB records.
// Protocol reference: iShareScreen/proxy/protocol/clipboard.py. No key events.
(() => {
  const Apple = window.RelayApple;
  const {join, number, field, text, Fields} = Apple;
  const TEXT_LIMIT = 1048576 - 64, ARCHIVE_LIMIT = 64 * 1048576;
  const WIRE_LIMIT = ARCHIVE_LIMIT + 65536, QUEUE_LIMIT = WIRE_LIMIT + 1048576;

  function storedDeflate(bytes) {
    // Uncompressed DEFLATE blocks with a zlib header and SYNC_FLUSH ending
    // match Apple's per-message inflater without a compressor dependency.
    const parts = [Uint8Array.of(0x78, 0x01)];
    for (let offset = 0; offset < bytes.length; offset += 65535) {
      const chunk = bytes.subarray(offset, offset + 65535), header = new Uint8Array(5);
      const view = new DataView(header.buffer);
      view.setUint16(1, chunk.length, true); view.setUint16(3, chunk.length ^ 65535, true);
      parts.push(header, chunk);
    }
    parts.push(Uint8Array.of(0, 0, 0, 255, 255));
    return join(...parts);
  }

  function clipboardPacket(value) {
    let bytes, uti;
    if (typeof value === 'string') {
      if (value.length > TEXT_LIMIT) return null;
      bytes = text(value); uti = 'public.utf8-plain-text';
      if (bytes.length > TEXT_LIMIT) return null;
    } else {
      const helper = globalThis.NicotineClipboardImage;
      if (!value?.format || !helper?.valid(value)) return null;
      bytes = helper.decode(value); uti = 'public.' + value.format;
      const [width,height] = helper.dimensions(value.format,bytes);
      if (width !== value.width || height !== value.height) return null;
    }
    const archive = join(number(1, 4), field(text(uti), 4),
      number(0, 4), number(0, 4), field(bytes, 4));
    const compressed = storedDeflate(archive), header = new Uint8Array(16);
    header[0] = 0x1f;
    const view = new DataView(header.buffer);
    view.setUint32(8, archive.length); view.setUint32(12, compressed.length);
    return join(header, compressed);
  }

  function clipboardContent(bytes) {
    if (!bytes.length) return '';
    const fields = new Fields(bytes), count = fields.number(4);
    if (count > 256) throw Error('Too many Apple clipboard formats');
    let utf8 = null, utf16 = null;
    const images = new Map();
    const flavor = (uti,value) => {
      const format = {'public.png':'png','public.jpeg':'jpeg','public.tiff':'tiff'}[uti];
      if (format && value.length && value.length <= globalThis.NicotineClipboardImage?.MAX_BYTES) images.set(format,value);
      if (value.length > TEXT_LIMIT) return;
      if (uti === 'public.utf8-plain-text') utf8 ??= new TextDecoder('utf-8', {fatal: true}).decode(value);
      if (uti === 'public.utf16-plain-text' || uti === 'public.utf16-external-plain-text') {
        const little = value[0] === 255 && value[1] === 254;
        utf16 ??= new TextDecoder(little ? 'utf-16le' : 'utf-16be', {fatal: true}).decode(value);
      }
    };
    for (let index = 0; index < count; index++) {
      const uti = new TextDecoder().decode(fields.field(4));
      fields.number(4);
      const aliases = fields.number(4);
      if (aliases > 256) throw Error('Too many Apple clipboard aliases');
      for (let alias = 0; alias < aliases; alias++) flavor(new TextDecoder().decode(fields.field(4)),fields.field(4));
      const value = fields.field(4);
      flavor(uti,value);
    }
    if (fields.remaining) throw Error('Trailing Apple clipboard data');
    for (const format of ['png','jpeg','tiff']) {
      if (images.has(format)) return globalThis.NicotineClipboardImage.encoded(format,images.get(format));
    }
    const value = utf8 ?? utf16;
    return value !== null && text(value).length <= TEXT_LIMIT ? value : null;
  }

  async function decodeClipboard(bytes, expected) {
    if (bytes.length > WIRE_LIMIT || expected > ARCHIVE_LIMIT) throw Error('Apple clipboard exceeds limit');
    if (!expected) return '';
    const stream = new DecompressionStream('deflate');
    const reader = stream.readable.getReader(), writer = stream.writable.getWriter();
    const output = new Uint8Array(expected);
    let offset = 0, timer;
    const read = async () => {
      while (offset < expected) {
        const {value, done} = await reader.read();
        if (done || value.length > expected - offset) throw Error('Invalid Apple clipboard expansion');
        output.set(value, offset); offset += value.length;
      }
      return clipboardContent(output);
    };
    try {
      return await Promise.race([
        Promise.all([writer.write(bytes), read()]).then(values => values[1]),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Apple clipboard decoding timed out')), 5000); }),
      ]);
    } finally {
      clearTimeout(timer);
      reader.cancel().catch(() => {}); writer.abort().catch(() => {});
    }
  }

  // Windows can supply raw DIB pixels; its WebView supplies the PNG encoder.
  async function encodeClipboardImage(value) {
    const helper = globalThis.NicotineClipboardImage;
    if (!helper?.valid(value)) throw Error('Invalid clipboard image');
    if (value.format) return value;
    const canvas = document.createElement('canvas');
    canvas.width = value.width; canvas.height = value.height;
    try {
      canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(helper.decode(value)),value.width,value.height),0,0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/png'));
      if (!blob) throw Error('Cannot encode clipboard image');
      return helper.encoded('png',new Uint8Array(await blob.arrayBuffer()));
    } finally { canvas.width = canvas.height = 0; }
  }
  Object.assign(Apple, {clipboardPacket, clipboardContent, decodeClipboard, encodeClipboardImage,
    clipboardArchiveLimit:ARCHIVE_LIMIT, clipboardWireLimit:WIRE_LIMIT, clipboardQueueLimit:QUEUE_LIMIT});
})();
