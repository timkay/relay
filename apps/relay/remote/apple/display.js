// Apple control-message fields, kept separate from authentication and pixels.
(() => {
  const {text, join, number, field} = window.RelayApple;
  function viewerInfo() {
    const capabilities = new Uint8Array(32);
    for (const bit of [0, 2, 3, 20, 21, 30, 31, 32, 35, 81]) capabilities[bit >> 3] |= 128 >> (bit & 7);
    // These identify the compatible Apple protocol profile, not the local OS.
    const versions = [2, 6, 1, 0, 15, 3, 0].map(value => number(value, 4));
    return join(number(0x21, 1), number(0, 1), field(join(number(1, 2), ...versions, capabilities), 2));
  }
  function displayConfiguration(width, height) {
    const descriptorLength = 0x9c + 0x1c;
    const bytes = new Uint8Array(12 + descriptorLength), view = new DataView(bytes.buffer);
    bytes[0] = 0x1d;
    view.setUint16(2, bytes.length - 4); view.setUint16(4, 1); view.setUint16(6, 1);
    const descriptor = 12;
    view.setUint16(descriptor, descriptorLength);
    bytes.set(text('Relay virtual display'), descriptor + 2);
    view.setUint32(descriptor + 0x7a, 1); // Dynamic geometry.
    view.setUint32(descriptor + 0x7e, 4); // Virtual display.
    view.setFloat32(descriptor + 0x82, width * 25.4 / 96);
    view.setFloat32(descriptor + 0x86, height * 25.4 / 96);
    view.setUint32(descriptor + 0x8a, width); view.setUint32(descriptor + 0x8e, height);
    view.setUint16(descriptor + 0x9a, 1);
    // Rendered and logical dimensions are equal: request 1×, not Retina 2×.
    const mode = descriptor + 0x9c;
    view.setUint32(mode, width); view.setUint32(mode + 4, height);
    view.setUint32(mode + 8, width); view.setUint32(mode + 12, height);
    view.setFloat64(mode + 16, 60.0);
    return bytes;
  }
  function encodings(video = false, preference = 'Auto', deviceInfo = false) {
    // The media announcement is separate from Apple's unimplemented still
    // image codecs; never advertise those merely to request UDP video.
    const framebuffer = preference === 'Zlib' ? [6, 1, 0] : [6, 16, 1, 0];
    // Preserve the previously working Apple negotiation. Cursor-cache records
    // are consumed separately; they do not imply a cursor in desktop pixels.
    const supported = [...framebuffer, -223, 0x44f, 0x450, 0x451, 0x453, 0x455, 0x456];
    if (deviceInfo) supported.push(0x54434944, 0x54435052);
    if (video) supported.unshift(0x3f2);
    return join(number(2, 1), number(0, 1), number(supported.length, 2), ...supported.map(value => number(value, 4)));
  }
  function pixelFormat() {
    const bytes = new Uint8Array(20), view = new DataView(bytes.buffer);
    bytes[4] = 32; bytes[5] = 24; bytes[7] = 1;
    view.setUint16(8, 255); view.setUint16(10, 255); view.setUint16(12, 255);
    bytes[14] = 0; bytes[15] = 8; bytes[16] = 16;
    return bytes;
  }
  function scaleFactor() {
    const bytes = new Uint8Array(10);
    bytes[0] = 8; new DataView(bytes.buffer).setFloat64(2, 1.0);
    return bytes;
  }
  function displayLayout(bytes) {
    // The observed v5 geometry leader is authoritative. Later opaque provider
    // records differ between macOS releases and are not guessed from offsets.
    if (bytes.length < 10) throw Error('Truncated Apple display layout');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const version = view.getUint16(0);
    if (version !== 5) throw Error('Unsupported Apple display layout version: ' + version);
    const logicalWidth = view.getUint16(2), logicalHeight = view.getUint16(4);
    const width = view.getUint16(6), height = view.getUint16(8);
    if (!logicalWidth || !logicalHeight || !width || !height || width * height > 16777216 ||
        width / logicalWidth > 4 || height / logicalHeight > 4 || width < logicalWidth || height < logicalHeight) {
      throw Error('Unsupported Apple display layout geometry');
    }
    return {width, height, logicalWidth, logicalHeight};
  }
  Object.assign(window.RelayApple, {viewerInfo, displayConfiguration, encodings, pixelFormat, scaleFactor, displayLayout});
})();
