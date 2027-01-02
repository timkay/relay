import {Zgfx} from './zgfx.mjs';
import {progressiveTiles} from './progressive.mjs';
import {avc420Frame} from './avc420.mjs';
import {avc444Frame} from './avc444.mjs';

const CHANNEL = 'Microsoft::Windows::RDS::Graphics';
const VERSION = 0x00080004;
const AVC_VERSION = 0x00080105;
const AVC444_VERSION = 0x000a0301;
const MAX_DIMENSION = 4096;

function packet(command, payload) {
  const bytes = new Uint8Array(8 + payload.length), view = new DataView(bytes.buffer);
  view.setUint16(0,command,true); view.setUint32(4,bytes.length,true); bytes.set(payload,8);
  return bytes;
}
function words(values) {
  const bytes = new Uint8Array(values.length * 4), view = new DataView(bytes.buffer);
  values.forEach((value,index) => view.setUint32(index * 4,value,true));
  return bytes;
}
function dimensions(width,height) {
  if (!width || !height || width > MAX_DIMENSION || height > MAX_DIMENSION)
    throw Error('RDP graphics dimensions exceed 4096 pixels');
}
function unsupportedCodec(codec) {
  return Object.assign(Error('Unsupported RDP graphics codec ' + codec), {graphicsCodecUnsupported:true,codec});
}

// MS-RDPEGFX: baseline v8 Progressive, with v8.1 AVC420 offered only after
// the actual viewer confirms H.264 support. Surfaces track coordinates, not
// a second desktop image. Unsupported codecs fail explicitly instead of
// displaying corrupt pixels. Legacy rendering is unaffected without GFX.
export class GraphicsPipeline {
  constructor(channels,event,{decodeBitmaps = true, avc420 = false, avc444 = false} = {}) {
    this.graphicsBytes = 0;
    this.avc420 = avc420 === true;
    this.avc444 = avc444 === true && this.avc420;
    this.decodeBitmaps = decodeBitmaps;
    this.event = event;
    this.channels = channels;
    this.surfaces = new Map();
    this.frames = 0;
    channels.register(CHANNEL, {
      open: write => {
        this.write = write; this.decoder = new Zgfx(); this.frames = 0; this.frame = undefined;
        this.pendingFrames = []; this.selectedAvc = false; this.selected444 = false;
        const offers = this.avc444 ? [[AVC444_VERSION,0x40],[AVC_VERSION,0x12],[VERSION,2]] : this.avc420 ? [[AVC_VERSION, 0x12], [VERSION, 2]] : [[VERSION, 2]];
        this.offers = offers;
        const caps = new Uint8Array(2 + offers.length * 12), view = new DataView(caps.buffer);
        view.setUint16(0, offers.length, true);
        offers.forEach(([version, flags], index) => {
          const at = 2 + index * 12;
          view.setUint32(at, version, true); view.setUint32(at + 4, 4, true);
          view.setUint32(at + 8, flags, true);
        }); // Small cache. Thin-client mode forbids Progressive.
        write(packet(0x12,caps));
      },
      receive: bytes => this.receive(bytes),
      close: () => {
        this.surfaces.clear(); this.pendingFrames = []; this.decoder = null; this.write = null;
      },
    });
  }
  get pendingBytes() { return this.channels.pendingBytes(CHANNEL); }
  surface(id) {
    const surface = this.surfaces.get(id);
    if (!surface) throw Error('Unknown RDP graphics surface ' + id);
    return surface;
  }
  forward(message) {
    this.event({stage:'graphics', message});
  }
  acknowledge(frameId) {
    if (!this.selectedAvc || this.pendingFrames[0] !== frameId)
      throw Error('Unexpected RDP graphics presentation acknowledgement');
    this.pendingFrames.shift();
    this.write(packet(13, words([0, frameId, ++this.frames])));
    if (this.frames === 1) this.event({stage:'graphics-presented', frameId,
      detail:'First graphics presentation acknowledgement received'});
  }
  paint(surface,rectangles) {
    if (!surface.output) throw Error('RDP graphics surface is not mapped to the desktop');
    for (const rect of rectangles) {
      rect.left += surface.output.x; rect.top += surface.output.y;
      if (rect.left + rect.width > this.width || rect.top + rect.height > this.height)
        throw Error('RDP graphics rectangle outside desktop');
    }
    this.event({stage:'bitmap',rectangles});
  }
  receive(compressed) {
    this.graphicsBytes += compressed.length;
    const bytes = this.decoder.decode(compressed);
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    for (let at = 0; at < bytes.length;) {
      if (at + 8 > bytes.length) throw Error('Truncated RDP graphics header');
      const command = view.getUint16(at,true), flags = view.getUint16(at+2,true), length = view.getUint32(at+4,true);
      if (flags || length < 8 || at + length > bytes.length) throw Error('Invalid RDP graphics PDU');
      this.command(command,bytes.subarray(at+8,at+length));
      at += length;
    }
  }
  command(command,bytes) {
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const require = size => { if (bytes.length < size) throw Error('Truncated RDP graphics command ' + command); };
    if (command === 0x13) {
      require(12);
      const version = view.getUint32(0,true), flags = view.getUint32(8,true);
      if (bytes.length !== 12 || view.getUint32(4,true) !== 4 ||
          !(version === VERSION && (flags & ~2) === 0 ||
            this.avc420 && version === AVC_VERSION && (flags & ~0x12) === 0 ||
            this.avc444 && version === AVC444_VERSION && [0,0x20,0x40].includes(flags)))
        throw Error('Server selected unadvertised RDP graphics capabilities ' +
          '(' + version.toString(16) + '/' + flags.toString(16) + ', length ' +
          view.getUint32(4,true) + '/' + (bytes.length - 8) + '; offered ' +
          (this.offers || []).map(([v,f]) => v.toString(16) + '/' + f.toString(16)).join(', ') + ')');
      this.selected444 = version === AVC444_VERSION && !(flags & 0x20);
      this.selectedAvc = this.selected444 || version === AVC_VERSION && (flags & 0x10) !== 0;
      this.event({stage:'graphics-pipeline',codec:this.selected444 ? 'H.264 AVC444' : this.selectedAvc ? 'H.264' : 'Progressive',
        version:version === AVC444_VERSION ? 10.3 : version === AVC_VERSION ? 8.1 : 8});
    } else if (command === 0x0e) {
      require(12);
      this.width = view.getUint32(0,true); this.height = view.getUint32(4,true);
      dimensions(this.width,this.height);
      const monitors = view.getUint32(8,true);
      if (!monitors || monitors > 16 || bytes.length < 12 + monitors * 20) throw Error('Invalid RDP graphics monitors');
      this.surfaces.clear();
      this.event({stage:'graphics-resize',width:this.width,height:this.height});
      if (this.selectedAvc) this.forward({type:'reset',width:this.width,height:this.height});
    } else if (command === 9) {
      require(7);
      const id = view.getUint16(0,true), width = view.getUint16(2,true), height = view.getUint16(4,true);
      dimensions(width,height);
      if (this.surfaces.has(id) || this.surfaces.size >= 16 || ![0x20,0x21].includes(bytes[6])) throw Error('Invalid RDP graphics surface');
      this.surfaces.set(id,{width,height});
      if (this.selectedAvc) this.forward({type:'create',surfaceId:id,width,height});
    } else if (command === 10) {
      require(2);
      const id = view.getUint16(0,true);
      this.surface(id); this.surfaces.delete(id);
      if (this.selectedAvc) this.forward({type:'delete',surfaceId:id});
    } else if (command === 15) {
      require(12);
      const surface = this.surface(view.getUint16(0,true));
      const x = view.getUint32(4,true), y = view.getUint32(8,true);
      if (x + surface.width > this.width || y + surface.height > this.height) throw Error('RDP graphics surface exceeds desktop');
      surface.output = {x,y};
      if (this.selectedAvc) this.forward({type:'map',surfaceId:view.getUint16(0,true),left:x,top:y});
    } else if (command === 11) {
      require(8);
      if (this.frame !== undefined) throw Error('Overlapping RDP graphics frames');
      this.frame = view.getUint32(4,true);
    } else if (command === 12) {
      require(4);
      const frame = view.getUint32(0,true);
      if (frame !== this.frame) throw Error('RDP graphics frame mismatch');
      this.frame = undefined;
      if (this.selectedAvc) {
        if (this.pendingFrames.length >= 64) throw Error('RDP graphics presentation queue exceeded 64 frames');
        this.pendingFrames.push(frame);
        this.forward({type:'end',frameId:frame});
      } else this.write(packet(13,words([0,frame,++this.frames])));
    } else if (command === 1) {
      require(17);
      const id = view.getUint16(0,true), surface = this.surface(id);
      const codec = view.getUint16(2,true), length = view.getUint32(13,true);
      if (!this.selectedAvc || !(codec === 11 || this.selected444 && [14,15].includes(codec)))
        throw unsupportedCodec(codec);
      if (![0x20,0x21].includes(bytes[4])) throw Error('Invalid RDP graphics pixel format');
      if (length !== bytes.length - 17 || this.frame === undefined)
        throw Error('Invalid RDP AVC420 surface payload');
      if (!surface.output) throw Error('RDP graphics surface is not mapped to the desktop');
      const left = view.getUint16(5,true), top = view.getUint16(7,true);
      const right = view.getUint16(9,true), bottom = view.getUint16(11,true);
      if (right <= left || bottom <= top || right > surface.width || bottom > surface.height)
        throw Error('RDP AVC420 destination outside surface');
      const encoded = codec === 11 ? avc420Frame(bytes.subarray(17),surface.width,surface.height)
        : avc444Frame(bytes.subarray(17),surface.width,surface.height,codec);
      this.forward({type:codec === 11 ? 'avc420' : 'avc444',surfaceId:id,frameId:this.frame,
        width:surface.width,height:surface.height,left:surface.output.x,top:surface.output.y,...encoded});
    } else if (command === 2) {
      require(13);
      const surface = this.surface(view.getUint16(0,true));
      const codec = view.getUint16(2,true), length = view.getUint32(9,true);
      if (codec !== 9) throw unsupportedCodec(codec);
      if (![0x20,0x21].includes(bytes[8])) throw Error('Invalid RDP graphics pixel format');
      if (length !== bytes.length - 13) throw Error('Invalid progressive surface payload');
      if (this.decodeBitmaps) {
        this.paint(surface,progressiveTiles(bytes.subarray(13),surface.width,surface.height));
      } else {
        if (!surface.output) throw Error('RDP graphics surface is not mapped to the desktop');
        this.event({stage:'bitmap',progressive:{payload:bytes.slice(13),
          left:surface.output.x,top:surface.output.y,width:surface.width,height:surface.height}});
      }
    } else if (command === 3) {
      require(6); this.surface(view.getUint16(0,true)); // Full-quality tiles retain no encoding context.
    } else if (command === 4) {
      require(8);
      const surface = this.surface(view.getUint16(0,true)), count = view.getUint16(6,true);
      if (bytes.length !== 8 + count * 8) throw Error('Invalid RDP graphics fill');
      for (let i = 0; i < count; i++) {
        const at = 8+i*8, left = view.getUint16(at,true), top = view.getUint16(at+2,true);
        const right = view.getUint16(at+4,true), bottom = view.getUint16(at+6,true);
        if (right <= left || bottom <= top || right > surface.width || bottom > surface.height) throw Error('RDP graphics fill outside surface');
        const width = right-left, height = bottom-top, rgba = new Uint8Array(width*height*4);
        for (let p = 0; p < rgba.length; p += 4) { rgba[p]=bytes[4]; rgba[p+1]=bytes[3]; rgba[p+2]=bytes[2]; rgba[p+3]=255; }
        this.paint(surface,[{left,top,width,height,rgba}]);
      }
    } else throw Error('Unsupported RDP graphics command 0x' + command.toString(16));
  }
}
