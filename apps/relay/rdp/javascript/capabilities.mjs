import {POINTER_CACHE_SIZE} from './pointer.mjs';
import {MAX_FAST_PATH_UPDATE} from './graphics-transport.mjs';
import {concatenate} from './credssp.mjs';
function capability(type,length,initialize) {
  const bytes = new Uint8Array(length), view = new DataView(bytes.buffer);
  view.setUint16(0,type,true); view.setUint16(2,length,true); initialize?.(view,bytes);
  return bytes;
}
export function clientCapabilities(width,height,bpp = 16, surfaceCommands = false) {
  const capabilities = [
    capability(1,24,v => {v.setUint16(4,1,true); v.setUint16(6,3,true); v.setUint16(8,0x200,true); v.setUint16(14,1,true); v.setUint8(22,1); v.setUint8(23,1);}),
    capability(2,28,v => {
      for (const [at,value] of [[4,bpp],[6,1],[8,1],[10,1],[12,width],[14,height],[18,1],[20,1],[24,1]]) v.setUint16(at,value,true);
    }),
    // No drawing orders: request bitmap updates instead of cached GDI orders.
    capability(3,88,v => {v.setUint16(24,1,true); v.setUint16(26,20,true); v.setUint16(30,1,true); v.setUint16(34,0x2a,true);}),
    capability(4,40,v => {
      for (const [at,value] of [[28,200],[30,256],[32,600],[34,1024],[36,1000],[38,4096]]) v.setUint16(at,value,true);
    }),
    capability(5,12,v => {v.setUint16(8,2,true); v.setUint16(10,2,true);}), // Control capability.
    capability(7,12), // Activation capability.
    capability(8,10,v => {v.setUint16(4,1,true); v.setUint16(6,POINTER_CACHE_SIZE,true); v.setUint16(8,POINTER_CACHE_SIZE,true);}), // Color and alpha pointers.
    capability(9,8), // Share capability.
    capability(10,8,v => v.setUint16(4,6,true)),
    capability(13,88,v => {v.setUint16(4,0x11,true); v.setUint32(8,0x409,true); v.setUint32(12,4,true); v.setUint32(20,12,true);}),
    capability(14,8,v => v.setUint16(4,1,true)),
    capability(15,8), // Brush cache disabled.
    capability(16,52), // Glyph cache disabled.
    capability(20,8), // No virtual-channel compression.
    capability(12,8), // No system beeps. RDPSND negotiates playback separately.
    capability(26,8,v => v.setUint32(4,MAX_FAST_PATH_UPDATE,true)),
    capability(27,6,v => v.setUint16(4,1,true)), // Cursors up to 96x96.
  ];
  if (surfaceCommands) capabilities.push(
    capability(28,12,v => v.setUint32(4,0x52,true)), // Set/Stream Surface Bits and frame markers.
    capability(29,5), // No compressed legacy bitmap codecs; raw pixels only.
    capability(30,8,v => v.setUint32(4,2,true)), // Two frames in flight; acknowledge after presentation.
  );
  return capabilities;
}
export function demandActive(bytes) {
  if (bytes.length < 18) throw Error('Truncated Demand Active');
  const v = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const descriptor = v.getUint16(10,true), capabilityLength = v.getUint16(12,true), start = 14 + descriptor;
  if (capabilityLength < 4 || start + capabilityLength + 4 !== bytes.length) throw Error('Invalid Demand Active capabilities');
  const count = v.getUint16(start,true), capabilities = new Map();
  let at = start + 4;
  for (let i = 0; i < count; i++) {
    if (at + 4 > start + capabilityLength) throw Error('Truncated capability');
    const type = v.getUint16(at,true), length = v.getUint16(at+2,true);
    if (length < 4 || at + length > start + capabilityLength || capabilities.has(type)) throw Error('Invalid capability');
    capabilities.set(type,bytes.slice(at,at+length)); at += length;
  }
  if (at !== start + capabilityLength) throw Error('Capability length mismatch');
  const bitmap = capabilities.get(2);
  if (!bitmap || bitmap.length < 28) throw Error('Server omitted bitmap capability');
  const b = new DataView(bitmap.buffer);
  return {source:v.getUint16(4,true),share:v.getUint32(6,true),width:b.getUint16(12,true),height:b.getUint16(14,true),bpp:b.getUint16(4,true),capabilities};
}
