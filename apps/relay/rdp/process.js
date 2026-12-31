import '../remote/sizing.js';
import { encodeText } from '../../../js/nicotine/encode-text.js';
import { UTF8Lines } from '../../../js/utf8-lines.js';
import { Adapter as BackgroundAdapter } from '../../../js/nicotine/background/adapter.js';
import { restartArguments } from '../../../js/nicotine/process.js';
import { rdpSupport } from './native.js';
import { platform } from '../../../js/nicotine/freerdp/adapter.js';

export class RdpProcess {
  constructor(network,route,stream) {
    const support=rdpSupport();
    if (!support.available) throw Error(support.reason);
    this.network=network; this.route=route; this.stream=stream; this.c=network.api;
    this.statusLines=new UTF8Lines(131072, 'Invalid RDP worker status'); this.deadline=Date.now()+30000;
    const desktop=new Int32Array(2), control=new Int32Array(2);
    if (this.c.socketpair(1,1,0,desktop.buffer)) throw Error('Cannot create RDP desktop pipe');
    if (this.c.socketpair(1,1,0,control.buffer)) { desktop.forEach(fd=>this.c.close(fd)); throw Error('Cannot create RDP control pipe'); }
    this.socket=desktop[0]; this.control=control[0];
    this.commands={socket:this.control,queue:[]};
    try {
      // Only child ends are inherited. FreeRDP never receives browser credentials
      // through argv, a temporary file, or an externally reachable listener.
      for (const fd of [this.socket,this.control]) if (this.c.fcntl.variadic(2)(fd,2,1)) throw Error('Cannot isolate RDP pipe');
      platform.prepareSocket?.(this.c, this.control);
      const detached = network.app.detached?.detachedTiles().some(tile => (tile.connectionId || tile.id) === route.id);
      const resolution = globalThis.RelaySizing.initialResolution(route,
        network.app.localDesktop?.resolution || network.app.adapter?.localScreenSize?.(network.app), detached);
      const config={host:route.host,port:route.port,username:route.certificateProbe ? '' : route.username,
        password:route.certificateProbe ? '' : route.rdpPassword,certificateProbe:route.certificateProbe === true,
        serverKey:route.serverKey,videoVisible:network.rdpVideoVisibility?.get(route.id) !== false,width:Math.min(8192,resolution?.width||1920),height:Math.min(8192,resolution?.height||1080)};
      const bytes=new Uint8Array(encodeText(JSON.stringify(config)+'\n'));
      if (bytes.length > 16384) throw Error('RDP configuration too large');
      this.commands.queue.push({data:bytes});
      const args=restartArguments(), optionsAt=args.length-nicotine.args.length;
      this.child=new BackgroundAdapter().spawn([...args.slice(0,optionsAt),'--rdp-worker',`${desktop[1]},${control[1]}`,...args.slice(optionsAt)],true);
      network.configureSocket(this.socket,0); network.configureSocket(this.control,0);
    } catch (error) { this.close(); throw error; }
    finally { this.c.close(desktop[1]); this.c.close(control[1]); }
  }
  setVideoVisible(visible) {
    if (typeof visible !== 'boolean') throw Error('Invalid RDP video visibility');
    this.command({action:'video-visible',visible});
  }
  setDesktopSize(width, height) {
    this.command({action:'desktop-size',width,height});
  }
  command(message) {
    const bytes=new Uint8Array(encodeText(JSON.stringify(message)+'\n'));
    // Keep partial writes intact and coalesce only commands of the same kind.
    const queue=this.commands.queue;
    for (let index=queue.length-1;index>=0;index--)
      if (!queue[index].offset && queue[index].action===message.action) queue.splice(index,1);
    queue.push({data:bytes,action:message.action});
    this.network.watchSockets();
  }
  poll() {
    this.network.flush(this.commands,Date.now()+2);
    if (this.deadline && Date.now()>this.deadline) throw Error('RDP login timed out. Check sharing, username, password, and certificate.');
    const bytes=new Uint8Array(4096);
    for (let count=0;count<4;count++) {
      const length=Number(this.c.i64.recv(this.control,bytes.buffer,BigInt(bytes.length),0));
      if (length < 0) {
        const code = this.network.error();
        if (this.network.pending(code) || this.network.interrupted(code)) break;
        throw Error('Cannot read RDP worker status (socket error ' + code + ')');
      }
      if (!length) throw Error('RDP worker disconnected');
      for (const line of this.statusLines.read(bytes.subarray(0,length))) {
        const message = JSON.parse(line);
        if (message.action==='rdp-certificate') {
          if (!this.route.certificateProbe || !/^[a-f0-9]{64}$/.test(message.fingerprint || '')) throw Error('Invalid RDP certificate response');
          this.certificate = message.fingerprint;
          return;
        } else if (message.action==='rdp-login-attempt') {
          this.deadline=Date.now()+30000;
          this.network.app.logProtocol(this.route,{event:message.action,reason:message.provider});
        } else if (message.action==='rdp-connected') {
          this.deadline=0;
          const computer = this.network.app.computers.find(item => item.id === this.route.id);
          if (computer?.backend === 'rdp' && computer.serverKey?.fingerprint === message.fingerprint &&
              /^[a-f0-9]{64}$/.test(message.fingerprint || '')) {
            const serverKey = {host:computer.host,port:computer.port,fingerprint:message.fingerprint};
            computer.serverKey = serverKey;
            computer.identity = {...computer.identity,fingerprint:message.fingerprint};
            this.network.app.notify({remoteServerKey:{id:computer.id,serverKey}});
          }
          if (this.stream.awaitingViewer) this.stream.connected();
          this.network.app.logProtocol(this.route,{event:'rdp-authenticated',transport:'RDP / FreeRDP 3',width:message.size.width,height:message.size.height});
        } else if (message.action==='rdp-display-status') {
          this.network.app.logProtocol(this.route,{event:message.action,reason:message.detail || message.stage,width:message.width,height:message.height});
        } else if (message.action==='rdp-clipboard-status' || message.action==='rdp-clipboard-error') {
          const viewer=this.network.app.viewers.get(this.route.id);
          if (viewer) {
            viewer.rdpClipboard ||= [];
            const {action, stage, detail, enabled, attached, ready} = message;
            viewer.rdpClipboard.push({action, stage, detail, enabled, attached, ready, time:Date.now()});
            if (viewer.rdpClipboard.length>12) viewer.rdpClipboard.shift();
          }
          this.network.app.logProtocol(this.route,{event:message.action,reason:message.stage || message.detail,
            attached:message.attached,ready:message.ready});
        } else if (message.action==='rdp-error-info' || message.action==='rdp-connection-stage') {
          this.network.app.logProtocol(this.route,{event:message.action,
            reason:message.stage || 'Server error code 0x' + message.code.toString(16)});
        } else if (message.action==='rdp-logon-error') {
          this.network.app.logProtocol(this.route,{event:'rdp-logon-error',reason:'Server logon code ' + message.code + ', type ' + message.type});
        } else if (message.action==='rdp-cursor') {
          this.network.app.viewers.get(this.route.id)?.send({remoteCursor:message.cursor});
        } else if (message.action==='viewer-key-changed') {
          this.network.app.viewers.get(this.route.id)?.handleMessage(JSON.stringify(message));
        } else if (message.action==='viewer-error') throw Object.assign(Error(message.detail), {retryable:message.retryable === true});
      }
    }
  }
  close() {
    if (this.control!==undefined) { this.network.closeSocket(this.control); this.control=undefined; }
    if (this.child) {
      this.network.stopRdpWorker(this.child);
      this.child=null;
    }
    // The owning Network channel closes the desktop socket on normal teardown.
    if (!this.registered && this.socket!==undefined) { this.network.closeSocket(this.socket); this.socket=undefined; }
  }
}
