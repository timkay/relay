import '../../remote/sizing.js';
export const nativeRdpAvailable = true;
// Native RDP transport shared by Linux, macOS and Windows. Existing TCP/TLS adapters
// select installed OS libraries; the protocol and viewer stay JavaScript.
import {base64} from '../../../../js/base64.js';
import * as net from '../../../../js/node/net-socket.js';
import * as tls from '../../../../js/node/tls-socket.js';
import {networkLoop} from '../../../../js/network/loop.js';
import {rdpCrypto} from './crypto.js';
import {JavascriptRdpClient} from './client.mjs';
import {JavascriptRdpViewer} from './viewer.mjs';
import {ViewerCapabilities} from './viewer-capabilities.mjs';

export class JavascriptRdp {
  constructor(network,computer,password) {
    this.network = network;
    this.computer = computer;
    this.password = password;
    this.timers = new Set();
    this.capabilities = new ViewerCapabilities();
    this.channel = network.bridge.localChannel(computer.id,
      bytes => this.guarded(() => this.receive(bytes)),
      () => {
        this.capabilityTimer = {deadline:Date.now() + 5000,
          callback:() => this.fail(Error('RDP viewer did not report decoder capabilities'))};
        this.timers.add(this.capabilityTimer);
      },
      () => this.close(), {event:event => {
        if (!this.closed && event.event === 'transport-error')
          network.app.logProtocol?.(computer,{...event,event:'rdp-viewer-transport-error'});
      }});
    this.url = this.channel.url;
  }
  receive(bytes) {
    if (!this.capabilities) { this.viewer?.receive(bytes); return; }
    const capabilities = this.capabilities.receive(bytes);
    if (!capabilities) return;
    this.timers.delete(this.capabilityTimer);
    this.capabilities = null;
    this.open(capabilities);
  }
  open({avc420 = false,avc444 = false}) {
    // Capabilities come from this viewer's real decode/plane-copy preflight.
    // Do not infer browser support from an installed native codec alone.
    this.graphics = this.network.app.adapter?.rdpGraphics?.(this.computer,event => this.deliverGraphics(event),
      () => (this.viewer?.queuedBytes || 0) + (this.viewer?.output?.length || 0) < 8 * 1024 * 1024);
    const crypto = rdpCrypto;
    const detached = this.network.app.detached?.detachedTiles().some(tile => (tile.connectionId || tile.id) === this.computer.id);
    const resolution = globalThis.RelaySizing.initialResolution(this.computer,
      this.network.app.localDesktop?.resolution || this.network.app.adapter?.localScreenSize?.(this.network.app), detached);
    this.client = new JavascriptRdpClient({net,tls,crypto,decodeBitmaps:false,audio:this.computer.audio !== false,
      avc420,avc444,graphicsPipeline:avc420 || avc444,
      width:Math.max(200,Math.min(4096,resolution?.width || 1920)),
      height:Math.max(200,Math.min(4096,resolution?.height || 1080)),
      setTimer:(callback,milliseconds) => {
        const timer = {callback,deadline:Date.now() + milliseconds};
        this.timers.add(timer); return timer;
      },clearTimer:timer => this.timers.delete(timer),
      host:this.computer.host,port:this.computer.port,username:this.computer.username,
      password:this.password,serverKey:this.computer.serverKey,
      event:event => this.handle(event)});
    this.password = '';
  }
  handle(event) {
    if (event.stage === 'error') {
      const fingerprint = event.error.untrustedFingerprint;
      if (fingerprint) this.network.app.viewers?.get(this.computer.id)?.handleMessage(
        JSON.stringify({action:'viewer-key-changed', fingerprint}));
      this.fail(event.error, event.retryable === true);
      return;
    }
    if (event.stage === 'authenticated' && event.fingerprint)
      this.network.rdpAuthenticated?.(this.computer, event.fingerprint);
    if (event.stage === 'audio' || event.stage === 'audio-error') {
      const channel = this.network.app.viewers?.get(this.computer.id)?.audioChannel;
      if (event.stage === 'audio') channel?.play(event);
      else {
        this.network.app.logProtocol?.(this.computer,{event:'rdp-audio-error',reason:event.detail});
        channel?.fail(event.detail);
      }
      return;
    }
    if (event.stage === 'authenticated') this.network.app.tailscale?.reset(this.computer.id);
    if (event.stage === 'login-attempt') {
      this.network.app.logProtocol?.(this.computer,{event:'rdp-login-attempt',reason:event.provider});
    }
    if (event.stage === 'graphics-negotiation') {
      if (event.firstFrame) this.network.app.logProtocol?.(this.computer, {
        event:'rdp-first-frame-timeout', reason:event.detail + ' ' + JSON.stringify(event.firstFrame),
      });
      else this.network.app.logProtocol?.(this.computer,{event:'rdp-graphics-negotiation',reason:event.detail});
    }
    if (['authenticated','mcs-connected','channels-joined','license-accepted','server-redirection','graphics-pipeline','graphics-presented'].includes(event.stage)) {
      this.network.app.logProtocol?.(this.computer,{event:'rdp-' + event.stage,
        reason:event.stage === 'graphics-pipeline' ? 'Capabilities: ' + event.codec : event.detail || event.codec || event.stage});
    }
    if (event.stage === 'server-capabilities' && nicotine.platform === 'macos') {
      // RDP General Capability Set. Keep Mac and unidentified servers unchanged.
      const windows = 1, unix = 4;
      const optionLetters = event.osMajorType === windows || event.osMajorType === unix;
      this.network.app.viewers?.get(this.computer.id)?.send({rdpOptionLetters:optionLetters, macUnixRdp:event.osMajorType === unix});
    }
    if (event.stage === 'demand-active') {
      if (this.viewer) {
        this.viewer.session = this.client.session;
        this.viewer.native.clipboard = this.client.session.clipboard;
        this.viewer.resize(event.width,event.height);
      }
      else this.viewer = new JavascriptRdpViewer(this.client.session,bytes => {
        if (!this.channel.send(bytes)) throw Error('RDP viewer output exceeded its writable window');
      },() => this.channel.writable(),true);
      if (this.pendingClipboard !== undefined) {
        this.viewer.clipboard(this.pendingClipboard);
        this.pendingClipboard = undefined;
      }
      if (this.requestedSize) this.client.session.display.resize(this.requestedSize.width,this.requestedSize.height);
      this.network.app.logProtocol?.(this.computer,{event:'rdp-desktop-active',width:event.width,height:event.height});
    } else if (event.stage === 'display-control') {
      const window = this.network.app.viewers?.get(this.computer.id);
      if (window) {
        window.rdpDisplayAvailable = event.available;
        window.send({rdpDisplayAvailable:event.available});
        this.network.app.updateViewerLayouts();
      }
      this.network.app.logProtocol?.(this.computer,{event:'rdp-display-control',reason:event.available ? 'Ready' : 'Closed'});
    } else if (event.stage === 'display-request') {
      this.network.app.logProtocol?.(this.computer,{event:'rdp-display-request',width:event.width,height:event.height});
    } else if (event.stage === 'cursor') {
      const cursor = event.cursor.pixels ? {...event.cursor,pixels:base64(event.cursor.pixels.buffer)} : event.cursor;
      const window = this.network.app.viewers?.get(this.computer.id);
      this.network.app.logProtocol?.(this.computer,{event:'rdp-cursor-received',
        reason:cursor.system ? `${cursor.system}, system code ${cursor.systemCode ?? 'fast-path'}` : `RGBA ${cursor.width}x${cursor.height}, hotspot ${cursor.x},${cursor.y}; viewer ${!!window}`});
      window?.send({remoteCursor:cursor});
    } else if (event.stage === 'clipboard') {
      if (this.viewer) this.viewer.clipboard(event.text);
      else this.pendingClipboard = event.text;
    } else if (event.stage === 'clipboard-status') {
      this.network.app.logProtocol?.(this.computer, {event:'rdp-clipboard',reason:event.detail});
    } else if (event.stage === 'graphics' || event.stage === 'bitmap') {
      if (event.firstImage) this.network.app.logProtocol?.(this.computer, {
        event:'rdp-first-image', encoding:event.firstImage.encoding, reason:JSON.stringify(event.firstImage),
      });
      if (this.graphics) this.graphics.receive(event);
      else this.deliverGraphics(event);
    }
  }
  deliverGraphics(event) {
    if (event.stage === 'graphics') this.viewer.graphicsUpdate(event.message);
    else if (event.stage === 'bitmap') {
      if (event.progressive) this.viewer.progressiveUpdate(event.progressive);
      else if (event.payload) this.viewer.encodedUpdate(event.payload);
      else this.viewer.update(event.rectangles);
    }
  }
  guarded(operation) {
    if (this.closed) return;
    try { operation(); } catch (error) { this.fail(error); }
  }
  setDesktopSize(width,height) {
    this.requestedSize = {width:Math.min(4096,width),height:Math.min(4096,height)};
    this.guarded(() => this.client?.session?.display.resize(this.requestedSize.width,this.requestedSize.height));
  }
  poll() {
    if (this.closed) return;
    this.guarded(() => {
      networkLoop().poll(0);
      for (const timer of this.timers) if (Date.now() >= timer.deadline) {
        this.timers.delete(timer); timer.callback();
      }
      this.graphics?.poll();
      this.viewer?.paint();
    });
  }
  fail(error, retryable = false) {
    if (this.closed) return;
    this.network.app.logProtocol?.(this.computer, {
      event:retryable ? 'rdp-transport-error' : 'rdp-protocol-error',
      reason:error.firstFrame ? error.message + ' ' + JSON.stringify(error.firstFrame) : error.message,
      transport:this.client?.session?.stage || 'setup',
    });
    if (retryable) this.network.app.tailscale?.failed(this.computer.id, this.computer.host, this.computer.port);
    const detail = this.computer.host + ':' + this.computer.port + ': ' + error.message;
    this.network.app.notify({network:{id:this.computer.id,state:'error',detail,retryable}});
    this.close();
    this.channel.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.client?.close();
    this.graphics?.close();
    this.timers.clear();
    this.password = '';
    this.viewer = null;
    this.pendingClipboard = undefined;
  }
}

// Read only the TLS certificate; do not send credentials or start a desktop.
export class JavascriptRdpProbe {
  constructor(host,port,done) {
    this.timers = new Set(); this.done = done;
    this.client = new JavascriptRdpClient({net,tls,crypto:{},host,port,certificateProbe:true,
      setTimer:(callback,milliseconds) => { const timer={callback,deadline:Date.now()+milliseconds}; this.timers.add(timer); return timer; },
      clearTimer:timer => this.timers.delete(timer), event:event => {
        if (this.closed) return;
        if (event.stage === 'certificate') { this.close(); done({fingerprint:event.fingerprint}); }
        else if (event.stage === 'error') { this.close(); done({detail:event.error.message}); }
      }});
  }
  poll() {
    if (this.closed) return;
    try {
      networkLoop().poll(0);
      for (const timer of this.timers) if (Date.now() >= timer.deadline) { this.timers.delete(timer); timer.callback(); }
    } catch (error) { this.close(); this.done({detail:error.message}); }
  }
  close() { if (this.closed) return; this.closed=true; this.client?.close(); this.timers.clear(); }
}
