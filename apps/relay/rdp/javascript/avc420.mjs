// MS-RDPEGFX 2.2.4.4: metadata followed by one Annex-B AVC420 frame.
// Rectangles mask the decoded full surface; they do not crop the encoded input.
export function avc420Frame(bytes, width, height) {
  if (bytes.length < 4) throw Error('Truncated RDP AVC420 metadata');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(0, true);
  const offset = 4 + count * 10; // RECT16 plus two quantization/quality bytes.
  if (count > 4096 || offset >= bytes.length)
    throw Error('Invalid RDP AVC420 region count');
  const regions = [];
  for (let index = 0; index < count; index++) {
    const at = 4 + index * 8;
    const left = view.getUint16(at, true), top = view.getUint16(at + 2, true);
    const right = view.getUint16(at + 4, true), bottom = view.getUint16(at + 6, true);
    if (right <= left || bottom <= top || right > width || bottom > height)
      throw Error('RDP AVC420 region outside surface');
    regions.push({left, top, right, bottom});
  }
  // Quantization metadata is informational. Android/WebView's decoder uses
  // the H.264 bitstream itself, as required by MS-RDPEGFX 2.2.4.4.1.
  const payload = bytes.slice(offset);
  if (payload.length > 8 * 1024 * 1024 || payload[0] !== 0 || payload[1] !== 0 ||
      !(payload[2] === 1 || payload[2] === 0 && payload[3] === 1))
    throw Error('Invalid RDP AVC420 Annex-B frame');
  return {payload, regions};
}

// Local RFB extension 0x524448. This protocol never leaves Relay's viewer
// channel. Scalar fields are little-endian; RFB's surrounding header is BE.
export function graphicsMessage(message) {
  if (message.type === 'avc444' || message.type === 'planes') return graphics444Message(message);
  const types = {reset:1, create:2, delete:3, map:4, avc420:5, end:6};
  const opcode = types[message.type];
  let fields;
  if (message.type === 'reset') fields = [message.width, message.height];
  else if (message.type === 'create') fields = [message.surfaceId, message.width, message.height];
  else if (message.type === 'delete') fields = [message.surfaceId];
  else if (message.type === 'map') fields = [message.surfaceId, message.left, message.top];
  else if (message.type === 'end') fields = [message.frameId];
  else if (message.type === 'avc420') fields = [message.surfaceId, message.frameId,
    message.width, message.height, message.left, message.top, message.regions.length];
  else throw Error('Unknown local RDP graphics message');
  const regions = message.regions || [];
  const header = 4 + fields.length * 4;
  const bytes = new Uint8Array(header + regions.length * 8 + (message.payload?.length || 0));
  const view = new DataView(bytes.buffer);
  bytes[0] = opcode;
  fields.forEach((value, index) => view.setUint32(4 + index * 4, value, true));
  regions.forEach((rect, index) => {
    const at = header + index * 8;
    view.setUint16(at, rect.left, true); view.setUint16(at + 2, rect.top, true);
    view.setUint16(at + 4, rect.right, true); view.setUint16(at + 6, rect.bottom, true);
  });
  if (message.payload) bytes.set(message.payload, header + regions.length * 8);
  return bytes;
}

// AVC444 packet: fixed geometry/codec fields, then ordered subframe records.
function graphics444Message(message) {
  const decoded = message.type === 'planes';
  const fields = [message.surfaceId,message.frameId,message.width,message.height,
    message.left,message.top,message.codec,message.operation,message.streams.length];
  const size = 4 + fields.length * 4 + message.streams.reduce((total,stream) =>
    total + (decoded ? 60 : 12) + stream.regions.length * 8 + (decoded ? stream.planes.data.length : stream.payload.length),0);
  const bytes = new Uint8Array(size), view = new DataView(bytes.buffer);
  bytes[0] = decoded ? 8 : 7;
  fields.forEach((value,index) => view.setUint32(4 + index * 4,value,true));
  let at = 4 + fields.length * 4;
  for (const stream of message.streams) {
    view.setUint32(at,stream.index,true);
    view.setUint32(at + 4,stream.regions.length,true);
    const data = decoded ? stream.planes.data : stream.payload;
    view.setUint32(at + 8,data.length,true);
    if (decoded) {
      const planes = stream.planes;
      [planes.width,planes.height,planes.top,planes.rows].forEach((value,index) => view.setUint32(at + 12 + index * 4,value,true));
      planes.layout.forEach((plane,index) => {
        view.setUint32(at + 28 + index * 8,plane.offset,true);
        view.setUint32(at + 32 + index * 8,plane.stride,true);
      });
      view.setFloat64(at + 52,planes.latency,true);
    }
    at += decoded ? 60 : 12;
    for (const rect of stream.regions) {
      view.setUint16(at,rect.left,true); view.setUint16(at + 2,rect.top,true);
      view.setUint16(at + 4,rect.right,true); view.setUint16(at + 6,rect.bottom,true); at += 8;
    }
    bytes.set(data,at); at += data.length;
  }
  return bytes;
}
