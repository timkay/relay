// MS-RDPBCGR connection sequence after CredSSP. No native calls or workers.
import {concatenate,der,fields} from './credssp.mjs';
import {utf16,uint32} from './ntlm.mjs';
import {clientCapabilities,demandActive} from './capabilities.mjs';
import {GraphicsTransport,fastPathUpdates,FastPathFragments} from './graphics-transport.mjs';
import {PointerUpdates} from './pointer.mjs';
import {SurfaceCommands} from './surface-commands.mjs';
import {NetworkAutoDetect} from './network-autodetect.mjs';
import {DisplayControl} from './display-control.mjs';
import {DynamicChannels} from './dynamic-channels.mjs';
import {GraphicsPipeline} from './graphics-pipeline.mjs';
import {bitmapUpdate} from './bitmap.mjs';
import {JavascriptRdpClipboard, CLIPBOARD_CHANNEL_LIMIT, CLIPBOARD_SEND_LIMIT} from './clipboard.mjs';
import {AudioOutput} from './audio.mjs';
import {VirtualChannel} from './virtual-channel.mjs';
import {parseServerRedirection} from './redirection.mjs';
import {rdpFailure} from '../retry.js';
export function uint16(value, little = true) {
  const bytes = new Uint8Array(2); new DataView(bytes.buffer).setUint16(0,value,little); return bytes;
}
function length(value) {
  if (value < 0 || value > 32767) throw Error('RDP PER length exceeds limit');
  return value < 128 ? new Uint8Array([value]) : uint16(value | 0x8000,false);
}
export function transport(payload) {
  return concatenate(new Uint8Array([3,0]),uint16(payload.length + 7,false),new Uint8Array([2,0xf0,0x80]),payload);
}
function integer(value) {
  const bytes = [];
  do { bytes.unshift(value & 255); value >>>= 8; } while (value);
  if (bytes[0] & 128) bytes.unshift(0);
  return der(2,new Uint8Array(bytes));
}
function parameters(values) { return der(0x30,concatenate(...values.map(integer))); }
export function connectInitial(width = 1280, height = 720, graphicsPipeline = false, {selectedProtocol = 2, redirectedSessionId, audio = false} = {}) {
  if (![width,height].every(value => Number.isInteger(value) && value >= 200 && value <= 4096)) throw Error('Invalid experimental desktop size');
  const core = new Uint8Array(234), view = new DataView(core.buffer);
  view.setUint16(0,0xc001,true); view.setUint16(2,234,true); view.setUint32(4,0x80004,true);
  view.setUint16(8,width,true); view.setUint16(10,height,true);
  view.setUint16(12,0xca01,true); view.setUint16(14,0xaa03,true);
  view.setUint32(16,0x409,true); view.setUint32(20,2600,true); core.set(utf16('NICOTINE'),24);
  view.setUint32(56,4,true); view.setUint32(64,12,true);
  view.setUint16(132,0xca03,true); view.setUint16(134,1,true);
  view.setUint16(140,graphicsPipeline ? 24 : 16,true); view.setUint16(142,graphicsPipeline ? 10 : 2,true);
  view.setUint16(144,graphicsPipeline ? 0x183 : 1,true); // GFX requires network autodetection; also request a 32-bit desktop.
  view.setUint32(212,selectedProtocol,true); // Echo the negotiated security protocol.
  view.setUint32(216,Math.round(width * 25.4 / 96),true);
  view.setUint32(220,Math.round(height * 25.4 / 96),true);
  view.setUint32(226,100,true); view.setUint32(230,100,true);
  const security = concatenate(uint16(0xc002),uint16(12),new Uint8Array(8));
  const sound = audio ? concatenate(new Uint8Array([114,100,112,115,110,100,0,0]),uint32(0xc0000000)) : new Uint8Array();
  const network = concatenate(uint16(0xc003),uint16(32 + sound.length),uint32(audio ? 3 : 2),
    new Uint8Array([100,114,100,121,110,118,99,0]),uint32(0xc0000000),
    new Uint8Array([99,108,105,112,114,100,114,0]),uint32(0xc0200000),sound); // drdynvc, cliprdr and optional rdpsnd.
  const cluster = concatenate(uint16(0xc004),uint16(12),
    uint32(redirectedSessionId === undefined ? 0x11 : 0x13),uint32(redirectedSessionId ?? 0));
  const messageChannel = graphicsPipeline
    ? concatenate(uint16(0xc006),uint16(8),uint32(0)) : new Uint8Array();
  const blocks = concatenate(core,cluster,security,network,messageChannel);
  const conference = concatenate(new Uint8Array([0,8,0,16,0,1,0xc0,0,0x44,0x75,0x63,0x61]),length(blocks.length),blocks);
  const gcc = concatenate(new Uint8Array([0,5,0,20,0x7c,0,1]),length(conference.length),conference);
  const body = concatenate(der(4,new Uint8Array([1])),der(4,new Uint8Array([1])),der(1,new Uint8Array([255])),
    parameters([34,2,0,1,0,1,65535,2]),parameters([1,1,1,1,0,1,1056,2]),parameters([65535,64535,65535,1,0,1,65535,2]),der(4,gcc));
  const encoded = der(0x65,body);
  return transport(concatenate(new Uint8Array([0x7f]),encoded));
}
function perLength(bytes, at) {
  if (at >= bytes.length) throw Error('Missing PER length');
  if (!(bytes[at] & 128)) return {size:bytes[at],at:at+1};
  if (at+1 >= bytes.length) throw Error('Truncated PER length');
  return {size:((bytes[at] & 127)<<8)|bytes[at+1],at:at+2};
}
export function parseConnectResponse(bytes, requestedProtocols = 3, audio = false) {
  if (bytes[0] !== 0x7f || bytes[1] !== 0x66) throw Error('Expected MCS Connect Response');
  const outer = fields(bytes.subarray(1));
  if (outer.length !== 1) throw Error('Invalid MCS Connect Response');
  const parts = fields(outer[0].bytes);
  if (parts.length !== 4 || parts[0].tag !== 10 || parts[0].bytes.length !== 1 || parts[0].bytes[0] !== 0 || parts[3].tag !== 4)
    throw Error('MCS Connect Response rejected or malformed');
  const gcc = parts[3].bytes;
  if (![0,5,0,20,0x7c,0,1].every((value,i) => gcc[i] === value)) throw Error('Unexpected GCC identifier');
  // GCC ConferenceCreateResponse carries the H.221 server key before its blocks.
  let key = -1;
  for (let i = 7; i < Math.min(gcc.length - 4,32); i++)
    if (gcc[i] === 0x4d && gcc[i+1] === 0x63 && gcc[i+2] === 0x44 && gcc[i+3] === 0x6e) { key = i; break; }
  if (key < 0) throw Error('Missing GCC server key');
  const data = perLength(gcc,key + 4);
  if (data.at + data.size !== gcc.length) throw Error('Invalid GCC server data length');
  const blocks = new Map(), view = new DataView(gcc.buffer,gcc.byteOffset,gcc.byteLength);
  for (let at = data.at; at < gcc.length;) {
    if (at + 4 > gcc.length) throw Error('Truncated GCC block');
    const type = view.getUint16(at,true), size = view.getUint16(at+2,true);
    if (size < 4 || at + size > gcc.length || blocks.has(type)) throw Error('Invalid GCC block');
    blocks.set(type,gcc.slice(at+4,at+size)); at += size;
  }
  const core = blocks.get(0x0c01), security = blocks.get(0x0c02), network = blocks.get(0x0c03);
  if (!core || core.length < 8 || new DataView(core.buffer).getUint32(4,true) !== requestedProtocols)
    throw Error('Server did not echo requested RDP security protocols');
  if (!security || security.length !== 8 || security.some(value => value !== 0)) throw Error('Unexpected legacy RDP encryption');
  if (!network || network.length < 4) throw Error('Missing MCS channel');
  const net = new DataView(network.buffer);
  const count = net.getUint16(2,true);
  // SC_NET pads an odd channel count to a four-byte boundary.
  if (count !== (audio ? 3 : 2) || network.length !== (audio ? 12 : 8))
    throw Error('Unexpected RDP static channel list');
  const channel = net.getUint16(0,true), dynamicChannel = net.getUint16(4,true), clipboardChannel = net.getUint16(6,true);
  const soundChannel = audio ? net.getUint16(8,true) : undefined;
  const ids = [channel,dynamicChannel,clipboardChannel];
  if (audio) ids.push(soundChannel);
  if (ids.includes(0) || new Set(ids).size !== ids.length)
    throw Error('Invalid static channel IDs');
  const message = blocks.get(0x0c04);
  if (message && message.length !== 2) throw Error('Invalid MCS message channel');
  const messageChannel = message ? new DataView(message.buffer).getUint16(0,true) : undefined;
  if (message && (!messageChannel || ids.includes(messageChannel)))
    throw Error('Invalid MCS message channel ID');
  return {channel,dynamicChannel,clipboardChannel,soundChannel,messageChannel,blocks};
}

export class RdpSession {
  constructor({write,event,width = 1280,height = 720,username = '',domain = '', decodeBitmaps = true, graphicsPipeline = false,
    audio = false, selectedProtocol = 2, requestedProtocols = 3, redirectedSessionId, avc420 = false, avc444 = false}) {
    this.selectedProtocol = selectedProtocol; this.requestedProtocols = requestedProtocols;
    this.redirectedSessionId = redirectedSessionId;
    this.pointers = new PointerUpdates(cursor => this.event({stage:'cursor',cursor}));
    this.fragments = new FastPathFragments();
    this.dynamic = new DynamicChannels(bytes => this.send(bytes,this.dynamicChannel));
    this.audio = audio;
    if (audio) this.dynamic.register('AUDIO_PLAYBACK_DVC', new AudioOutput(event));
    this.display = new DisplayControl(null,value => this.event(value),this.dynamic);
    this.graphicsPipeline = graphicsPipeline;
    if (graphicsPipeline) this.autoDetect = new NetworkAutoDetect({
      send:payload => this.send(concatenate(uint32(0x2000),payload),this.messageChannel),
      event:value => this.event(value), now:Date.now,
    });
    if (graphicsPipeline) this.surfaceCommands = new SurfaceCommands(
      () => ({width:this.width,height:this.height}), value => {
        if (value.stage === 'bitmap') this.receivedDesktop = true;
        this.event(value);
      }, frameId => this.dataPacket(56,uint32(frameId)));
    if (graphicsPipeline) this.graphics = new GraphicsPipeline(this.dynamic,value => {
      if (value.stage === 'graphics-resize') {
        this.width = value.width; this.height = value.height;
        this.event({stage:'demand-active',width:this.width,height:this.height,bpp:32});
      } else {
        if (value.stage === 'bitmap' || value.stage === 'graphics' && ['avc420','avc444'].includes(value.message.type))
          this.receivedDesktop = true;
        this.event(value);
      }
    },{decodeBitmaps, avc420, avc444});
    this.decodeBitmaps = decodeBitmaps;
    this.write = write; this.event = event; this.width = width; this.height = height;
    this.username = username; this.domain = domain; this.reader = new GraphicsTransport(); this.stage = 'connect';
  }
  acknowledgeGraphics(frameId) {
    if (this.surfaceCommands?.pending.length) this.surfaceCommands.acknowledge(frameId);
    else this.graphics.acknowledge(frameId);
  }
  bitmap(payload) {
    this.receivedDesktop = true;
    this.event(this.decodeBitmaps
      ? {stage:'bitmap',rectangles:bitmapUpdate(payload,this.width,this.height)}
      : {stage:'bitmap',payload});
  }
  start() { this.write(connectInitial(this.width,this.height,this.graphicsPipeline,{
    selectedProtocol:this.selectedProtocol,redirectedSessionId:this.redirectedSessionId,audio:this.audio})); }
  receive(bytes) {
    this.reader.feed(bytes, frame => {
      if (frame.fast) {
        this.autoDetect?.receivedData(frame.bytes.length);
        if (this.stage !== 'active') throw Error('Graphics before session activation');
        fastPathUpdates(frame.bytes,(type,payload) => {
          if (type === 1) this.bitmap(payload);
          else if ([5,6,8,9,10,11].includes(type)) this.pointers.fast(type,payload);
          else if (type === 3) this.event({stage:'graphics-synchronize',length:payload.length});
          else if (type === 4 && this.surfaceCommands) this.surfaceCommands.receive(payload);
          else throw Error('Unrequested fast-path update ' + type);
        },this.fragments);
        return;
      }
      const packet = frame.bytes;
      if (packet[4] !== 2 || packet[5] !== 0xf0 || packet[6] !== 0x80) throw Error('Invalid X.224 data packet');
      this.packet(packet.subarray(7));
    });
  }
  packet(bytes) {
    if ((bytes[0] & 0xfc) === 0x20) throw this.activationFailure('Server disconnected during RDP ' +
      (this.stage === 'active' && !this.activationComplete ? 'graphics negotiation' : this.stage));
    if (this.stage === 'connect') {
      const response = parseConnectResponse(bytes,this.requestedProtocols,this.audio);
      this.channel = response.channel; this.dynamicChannel = response.dynamicChannel;
      this.clipboardChannel = response.clipboardChannel;
      this.messageChannel = response.messageChannel;
      if (this.audio) {
        this.soundChannel = response.soundChannel;
        this.sound = new AudioOutput(this.event);
        this.soundWire = new VirtualChannel(bytes => this.send(bytes, this.soundChannel),
          bytes => this.sound.receive(bytes), 65539);
        this.sound.open(bytes => this.soundWire.write(bytes));
      }
      this.clipboardWire = new VirtualChannel(bytes => this.send(bytes, this.clipboardChannel),
        bytes => this.clipboard.receive(bytes), CLIPBOARD_CHANNEL_LIMIT, true, CLIPBOARD_SEND_LIMIT);
      this.clipboard = new JavascriptRdpClipboard(bytes => this.clipboardWire.write(bytes),
        text => this.event({stage:'clipboard',text}),
        detail => this.event({stage:'clipboard-status',detail}));
      this.event({stage:'mcs-connected',channel:this.channel,dynamicChannel:this.dynamicChannel,clipboardChannel:this.clipboardChannel,messageChannel:this.messageChannel});
      this.write(transport(new Uint8Array([4,1,0,1,0]))); // Erect Domain Request.
      this.write(transport(new Uint8Array([0x28]))); // Attach User Request.
      this.stage = 'attach'; return;
    }
    if (this.stage === 'attach') {
      if (bytes.length !== 4 || bytes[0] !== 0x2e || bytes[1] !== 0) throw Error('MCS Attach User failed');
      this.user = 1001 + bytes[2] * 256 + bytes[3];
      this.joins = [...new Set([this.user,this.channel,this.dynamicChannel,this.clipboardChannel,
        ...(this.soundChannel ? [this.soundChannel] : []),
        ...(this.messageChannel ? [this.messageChannel] : [])])];
      this.stage = 'join'; this.join(); return;
    }
    if (this.stage === 'join') {
      if (bytes.length !== 8 || bytes[0] !== 0x3e || bytes[1] !== 0 || bytes[6] * 256 + bytes[7] !== this.joins[0])
        throw Error('MCS Channel Join failed');
      this.joins.shift();
      if (this.joins.length) this.join();
      else { this.stage = 'info'; this.event({stage:'channels-joined',user:this.user,channel:this.channel}); this.clientInfo(); }
      return;
    }
    if (bytes[0] === 0x68) {
      if (bytes.length < 7) throw Error('Truncated MCS data');
      const channel = bytes[3] * 256 + bytes[4];
      if (![this.channel,this.dynamicChannel,this.clipboardChannel,this.soundChannel,this.messageChannel].includes(channel) || (bytes[5] & 0x3f) !== 0x30)
        throw Error('Unexpected MCS data channel or segmentation: ' + bytes[5]);
      const data = perLength(bytes,6);
      if (data.at + data.size !== bytes.length) throw Error('Invalid MCS data length');
      this.receivedChannels ??= new Set();
      if (!this.receivedChannels.has(channel)) {
        this.receivedChannels.add(channel);
        this.event({stage:'channel-first-data',channel,length:data.size});
      }
      if (channel === this.messageChannel) {
        const payload = bytes.subarray(data.at);
        if (!this.autoDetect || payload.length < 4 ||
            new DataView(payload.buffer,payload.byteOffset,payload.byteLength).getUint32(0,true) !== 0x1000)
          throw Error('Unexpected RDP message-channel security header');
        this.autoDetect.receive(payload.subarray(4));
        return;
      }
      this.autoDetect?.receivedData(data.size);
      if (channel === this.dynamicChannel) this.dynamic.receive(bytes.subarray(data.at));
      else if (channel === this.clipboardChannel) this.clipboardWire.receive(bytes.subarray(data.at));
      else if (channel === this.soundChannel) {
        try { this.soundWire.receive(bytes.subarray(data.at)); }
        catch (error) { this.sound.fail(error); }
      } else this.serverData(bytes.subarray(data.at));
      return;
    }
    throw Error('Unexpected MCS PDU ' + bytes[0]);
  }
  join() { this.write(transport(concatenate(new Uint8Array([0x38]),uint16(this.user - 1001,false),uint16(this.joins[0],false)))); }
  send(bytes, channel = this.channel) {
    return this.write(transport(concatenate(new Uint8Array([0x64]),uint16(this.user - 1001,false),uint16(channel,false),new Uint8Array([0x70]),length(bytes.length),bytes)));
  }
  clientInfo() {
    const domain = utf16(this.domain), user = utf16(this.username), zero = new Uint8Array(2);
    const address = utf16('127.0.0.1\0'), directory = utf16('C:\\Windows\\System32\\mstscax.dll\0');
    // NLA has already delegated the password; do not repeat it in TS_INFO_PACKET.
    // Mouse, Unicode, delegated auto-logon, maximize shell, Windows key,
    // logon notifications and INFO_NOAUDIOPLAYBACK when sound is disabled.
    const info = concatenate(uint32(0),uint32(this.audio ? 0x1013b : 0x9013b),uint16(domain.length),uint16(user.length),zero,zero,zero,
      domain,zero,user,zero,zero,zero,zero,
      uint16(2),uint16(address.length),address,uint16(directory.length),directory,
      new Uint8Array(172),uint32(0),uint32(0x80),uint16(0)); // PERF_ENABLE_FONT_SMOOTHING
    this.send(concatenate(uint32(0x40),info));
  }
  sharePacket(type,bytes) {
    return concatenate(uint16(bytes.length + 6),uint16(type | 0x10),uint16(this.user),bytes);
  }
  dataPacket(type,bytes) {
    const header = concatenate(uint32(this.share),new Uint8Array([0,1]),uint16(bytes.length + 4),new Uint8Array([type,0,0,0]));
    this.send(this.sharePacket(7,concatenate(header,bytes)));
  }
  input(type,flags,first,second) {
    if (this.stage !== 'active') return;
    if (![type,flags,first,second].every(value => Number.isInteger(value) && value >= 0 && value <= 65535))
      throw Error('Invalid RDP input event');
    this.dataPacket(28,concatenate(uint16(1),uint16(0),uint32(0),uint16(type),uint16(flags),uint16(first),uint16(second)));
  }
  activationFailure(message) {
    // GNOME can reject the GCC graphics flag after licensing, sending
    // Deactivate All instead of Demand Active. A desktop that already worked
    // must never retry as a different graphics protocol after a later failure.
    const eligibleServer = this.serverCapabilities
      ? this.serverCapabilities.osMajorType === 4
      : this.licenseAccepted && this.stage === 'deactivated';
    return Object.assign(Error(message), {graphicsPipelineRequired:Boolean(
      !this.graphicsPipeline && eligibleServer && !this.activationComplete && !this.receivedDesktop)});
  }
  activate(server) {
    this.activationComplete = false;
    const general = server.capabilities?.get(1);
    if (general?.length >= 8) {
      const view = new DataView(general.buffer,general.byteOffset,general.byteLength);
      this.serverCapabilities = {osMajorType:view.getUint16(4,true),osMinorType:view.getUint16(6,true)};
      this.event({stage:'server-capabilities',...this.serverCapabilities});
    }
    this.pointers.clear();
    this.share = server.share; this.width = server.width; this.height = server.height;
    if (!(server.bpp === 16 || this.graphicsPipeline && server.bpp === 32) ||
        ![server.width,server.height].every(value => Number.isInteger(value) && value > 0 && value <= 4096))
      throw Error('Unsupported baseline desktop format');
    const capabilities = clientCapabilities(server.width,server.height,server.bpp,this.graphicsPipeline), source = new Uint8Array([78,73,67,79,84,73,78,69]);
    const sets = concatenate(...capabilities);
    this.send(this.sharePacket(3,concatenate(uint32(this.share),uint16(1002),uint16(source.length),uint16(sets.length + 4),source,uint16(capabilities.length),uint16(0),sets)));
    this.dataPacket(31,concatenate(uint16(1),uint16(server.source))); // Synchronize with the server.
    this.dataPacket(20,concatenate(uint16(4),uint16(0),uint32(0))); // Cooperate.
    this.dataPacket(20,concatenate(uint16(1),uint16(0),uint32(0))); // Request control.
    if (server.capabilities?.get(18)?.[4] & 1) {
      // A revision-2 cache host needs a complete list, even when ours is empty.
      const keys = new Uint8Array(24);
      keys[20] = 3; // FIRST | LAST; all five cache counts are zero.
      this.dataPacket(43,keys);
    }
    this.dataPacket(39,concatenate(uint16(0),uint16(0),uint16(3),uint16(50))); // Font list.
    this.stage = 'active';
    this.event({stage:'demand-active',width:server.width,height:server.height,bpp:server.bpp});
  }
  serverData(bytes) {
    if (bytes.length < 6) throw Error('Truncated RDP server data');
    const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if (view.getUint32(0,true) === 0x80) {
      if (bytes.length !== 20 || bytes[4] !== 0xff || view.getUint32(8,true) !== 7) throw Error('Unsupported RDP license exchange');
      this.licenseAccepted = true;
      this.event({stage:'license-accepted'}); return;
    }
    let at = 0;
    while (at < bytes.length) {
      if (at + 6 > bytes.length) throw Error('Truncated Share Control header');
      const size = view.getUint16(at,true), type = view.getUint16(at+2,true) & 15;
      if (size < 6 || at + size > bytes.length) throw Error('Invalid Share Control size');
      const packet = bytes.subarray(at,at+size); at += size;
      if (type === 1) { this.activate(demandActive(packet)); continue; }
      if (type === 6) { this.stage = 'deactivated'; continue; }
      if (type === 10) {
        if (packet.length < 20) throw Error('Truncated enhanced RDP redirection');
        // Two wrapper padding bytes precede the authenticated broker payload.
        const redirection = parseServerRedirection(packet.subarray(8));
        this.stage = 'redirected';
        this.event({stage:'redirect',redirection});
        return;
      }
      if (type !== 7 || packet.length < 18) throw Error('Unexpected Share Control PDU');
      if (packet[15] & 0x20) throw Error('Unrequested RDP bulk compression');
      const dataType = packet[14], payload = packet.subarray(18);
      if (dataType === 47) {
        if (payload.length < 4) throw Error('Truncated RDP error');
        const code = new DataView(payload.buffer,payload.byteOffset).getUint32(0,true);
        if (code === 0x10ea) throw this.activationFailure('Server rejected the RDP graphics capabilities');
        if (code) throw rdpFailure(0x10000 | code, 'RDP server error 0x' + code.toString(16));
      } else if (dataType === 27) {
        this.pointers.slow(payload);
      } else if (dataType === 2) {
        if (payload.length < 2) throw Error('Truncated graphics update');
        const updateType = payload[0] | (payload[1] << 8);
        if (updateType === 1) {
          this.bitmap(payload);
        } else if (updateType !== 3) {
          throw Error('Unrequested graphics update ' + updateType);
        }
      } else {
        if (dataType === 40 || dataType === 38) {
          this.activationComplete = true;
          // Complete activation with keyboard toggle state, then request the desktop.
          this.dataPacket(28,concatenate(uint16(1),uint16(0),uint32(0),uint16(0),uint16(0),uint32(0)));
          this.dataPacket(35,concatenate(new Uint8Array([1,0,0,0]),uint16(0),uint16(0),uint16(this.width-1),uint16(this.height-1)));
          this.dataPacket(33,concatenate(new Uint8Array([1,0,0,0]),uint16(0),uint16(0),uint16(this.width-1),uint16(this.height-1)));
        }
        this.event({stage:'data',type:dataType,length:payload.length,
          subtype: dataType === 20 && payload.length >= 2
            ? new DataView(payload.buffer,payload.byteOffset).getUint16(0,true)
            : dataType === 38 && payload.length >= 4
              ? new DataView(payload.buffer,payload.byteOffset).getUint32(0,true) : undefined});
      }
    }
  }
}
