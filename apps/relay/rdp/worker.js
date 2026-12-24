import { encodeText } from '../../../js/nicotine/encode-text.js';
import { utf8 } from '../../../js/nicotine/text.js';
import { RdpNative } from './native.js';
import { RdpViewerStream } from './rfb.js';
import { platform } from '../../../js/nicotine/freerdp/adapter.js';
import { connectRdpLogin } from './login.mjs';

// These socket descriptors belong exclusively to a spawned Relay worker.
// Configuration, including the password, arrives over the private control pipe.
export function runRdpWorker(descriptors) {
  if (!platform.supported) throw Error(platform.missing);
  const sockets = descriptors.split(',').map(Number);
  if (sockets.length !== 2 || sockets[0] === sockets[1] || sockets.some(fd => !Number.isInteger(fd) || fd < 3 || fd >= 1024)) throw Error('Invalid RDP worker descriptors');
  const [desktop,control] = sockets, c = Native.library(platform.libc);
  // Other inherited parent sockets must not keep disconnected viewers alive.
  for (let fd=3; fd<1024; fd++) if (fd!==desktop && fd!==control) c.close(fd);
  for (const fd of sockets) platform.prepareSocket?.(c, fd);
  const errno = () => platform.errno(c);
  const write = (fd,bytes) => {
    let offset=0;
    while (offset<bytes.length) {
      const sent = Number(c.i64.send(fd,Native.pointer(Native.address(bytes.buffer)+BigInt(bytes.byteOffset+offset)),BigInt(bytes.length-offset),platform.sendFlags));
      if (sent<0 && errno()===4) continue;
      if (sent<=0) throw Error('Relay viewer disconnected');
      offset+=sent;
    }
  };
  const status = message => write(control,new Uint8Array(encodeText(JSON.stringify(message)+'\n')));
  let native, writableEvent;
  try {
    const configBytes=[];
    // The first control record is the bounded, newline-terminated configuration.
    for (;;) {
      const byte=new Uint8Array(1), received=Number(c.i64.recv(control,byte.buffer,1n,0));
      if (received<0 && errno()===4) continue;
      if (received!==1) throw Error('Missing RDP configuration');
      if (byte[0]===10) break;
      configBytes.push(byte[0]);
      if (configBytes.length>16384) throw Error('RDP configuration too large');
    }
    const config=JSON.parse(utf8(new Uint8Array(configBytes).buffer));
    if (typeof config.host!=='string' || !config.host || config.host.length>253 || /[\s\0]/.test(config.host) ||
        !Number.isInteger(config.port) || config.port<1 || config.port>65535 || typeof config.username!=='string' || (!config.username && config.certificateProbe !== true) || config.username.length>100 || config.username.includes('\0') ||
        typeof config.password!=='string' || config.password.length>4096 || config.password.includes('\0') ||
        (config.videoVisible !== undefined && typeof config.videoVisible !== 'boolean') ||
        (config.certificateProbe !== undefined && typeof config.certificateProbe !== 'boolean') ||
        (config.certificateProbe === true && (config.username || config.password)) ||
        ![config.width,config.height].every(value=>Number.isInteger(value)&&value>0&&value<=8192)) throw Error('Invalid RDP configuration');
    let viewer, initialDirty, initialClipboard;
    native = connectRdpLogin(config, () => {
      const connection = new RdpNative(status);
      initialDirty = undefined; initialClipboard = undefined;
      connection.onClipboard = text => { if (viewer) viewer.clipboard(text); else initialClipboard = text; };
      return connection;
    }, provider => status({action:'rdp-login-attempt',provider}),
    rectangle => { if (viewer) viewer.changed(rectangle); else initialDirty=rectangle; });
    // WinPR owns the event descriptor and closes it with the event.
    const watched = c.dup(desktop);
    if (watched < 0) throw Error('Cannot duplicate the RDP viewer socket');
    writableEvent = native.winpr.ptr.CreateFileDescriptorEventA(null, 1, 0, watched, 2);
    if (Native.isNull(writableEvent)) {
      c.close(watched);
      throw Error('Cannot watch the RDP viewer socket');
    }
    native.setVideoVisible(config.videoVisible !== false);
    status({action:'rdp-connected',size:native.geometry(),fingerprint:native.fingerprint});
    let outgoing=null, offset=0;
    const flushPixels=()=>{
      if (!outgoing) return;
      const sent=Number(c.i64.send(desktop,
        Native.pointer(Native.address(outgoing.buffer)+BigInt(outgoing.byteOffset+offset)),
        BigInt(outgoing.length-offset),platform.sendFlags | platform.dontWait)); // Nonblocking, without SIGPIPE.
      if (sent<0) { if ([4,platform.wouldBlock].includes(errno())) return;throw Error('Relay viewer disconnected'); }
      if (!sent) throw Error('Relay viewer disconnected');
      offset+=sent;
      if (offset===outgoing.length) { outgoing=null;offset=0; }
    };
    viewer = new RdpViewerStream(native,bytes=>{
      if (viewer?.stage !== 'messages') { write(desktop,bytes);return; }
      if (outgoing) throw Error('RDP output packet overlap');
      outgoing=bytes;offset=0;flushPixels();
    },()=>!outgoing);
    if (initialDirty) viewer.changed(initialDirty);
    if (initialClipboard !== undefined) viewer.clipboard(initialClipboard);
    let nonblocking = false, commands='';
    const pollCommands=()=>{
      const bytes=new Uint8Array(4096);
      for (let count=0;count<4;count++) {
        const received=Number(c.i64.recv(control,bytes.buffer,BigInt(bytes.length),platform.dontWait));
        if (received<0 && [4,platform.wouldBlock].includes(errno())) return;
        if (received<=0) throw Error('Relay controller disconnected');
        commands+=utf8(bytes.slice(0,received).buffer);
        if (commands.length>4096) throw Error('RDP control command exceeds limit');
        let newline;
        while ((newline=commands.indexOf('\n'))>=0) {
          const message=JSON.parse(commands.slice(0,newline)); commands=commands.slice(newline+1);
          if (message.action==='video-visible' && typeof message.visible==='boolean') native.setVideoVisible(message.visible);
          else if (message.action==='desktop-size') native.display.request(message.width,message.height);
          else throw Error('Invalid RDP control command');
        }
      }
    };
    for (;;) {
      pollCommands();
      const input=new Uint8Array(16384), received=Number(c.i64.recv(desktop,input.buffer,BigInt(input.length),platform.dontWait));
      if (!received) break;
      if (received>0) viewer.receive(input.subarray(0,received));
      else if (![4,platform.wouldBlock].includes(errno())) throw Error('Relay viewer disconnected');
      // Darwin can block large Unix-socket sends despite MSG_DONTWAIT.
      // Keep the tiny handshake blocking, then use descriptor-level nonblocking I/O.
      if (!nonblocking && viewer.stage === 'messages') {
        platform.nonblocking?.(c, desktop);
        nonblocking = true;
      }
      native.tick(outgoing ? writableEvent : null); flushPixels(); viewer.paint(); Native.profileFlush?.();
    }
  } catch (error) {
    if (!error.certificateProbeComplete)
      try { status({action:'viewer-error',detail:error.message,retryable:error.retryable === true}); } catch (_) {}
  } finally {
    if (writableEvent && !Native.isNull(writableEvent)) native.winpr.CloseHandle(writableEvent);
    native?.close(); c.close(desktop); c.close(control);
  }
}
