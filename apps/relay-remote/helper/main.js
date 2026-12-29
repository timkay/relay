import {openClipboard} from './clipboard.js';
import {Java} from '../../../js/jni/java.js';
import {Crypto} from '../../../js/nicotine/android/crypto.js';
import {AccountAuthentication} from '../protocol/auth.js';
import {HostSession} from '../protocol/session.js';
import {Network,inflate} from './network.js';
import {Capture} from './capture.js';
import {Input} from './input.js';
import {removePreviousHelpers,previousHelpersGone} from './processes.js';

const Bootstrap = Java.type('com/thingcontrol/relayremote/HelperBootstrap');
const configuration = JSON.parse(Bootstrap.staticMethod('configuration','()Ljava/lang/String;')());
const output = Java.type('java/lang/System').staticField('out','Ljava/io/PrintStream;')();
const PrintStream = Java.type('java/io/PrintStream');
function report(value) {
  PrintStream.method('println','(Ljava/lang/String;)V')(output,'RELAY_REMOTE=' + JSON.stringify(value));
  PrintStream.method('flush','()V')(output);
}
const status = text => report({status:text});
const crypto = new Crypto();
let capture, network, session, transport, polling = false, closing = false;
const Handler = Java.type('android/os/Handler');
const ownerLooper = Java.type('android/os/Looper').staticMethod('myLooper','()Landroid/os/Looper;')();
const handler = Handler.constructor('(Landroid/os/Looper;)V')(ownerLooper);
Java.release(ownerLooper);
let timer, connections = Promise.resolve();

async function shutdown() {
  if (closing) return;
  closing = true;
  transport?.close();
  await session?.close();
  network?.close(); capture?.close();
  if (timer) Handler.method('removeCallbacks','(Ljava/lang/Runnable;)V')(handler,timer.object);
  Bootstrap.staticMethod('finish','()V')();
}
function fail(error) {
  report({status:'Sharing failed: ' + error.message,error:String(error.stack || error).slice(0,8192)});
  console.error(error.stack || error);
  shutdown().catch(error => console.error(error.stack || error));
}
async function activate(current, next) {
  if (closing || next.closed) throw Error('Viewer connection closed');
  const previous = session, oldTransport = transport;
  if (previous) {
    const timeout = Java.proxy(['java/lang/Runnable'], () => oldTransport.close());
    Handler.method('postDelayed','(Ljava/lang/Runnable;J)Z')(handler,timeout.object,500n);
    try { await previous.preempt(); }
    catch (_) { /* A disconnected viewer cannot receive the notice. */ }
    finally { Handler.method('removeCallbacks','(Ljava/lang/Runnable;)V')(handler,timeout.object); }
    oldTransport.close();
    await previous.close();
  }
  if (closing || next.closed) throw Error('Viewer connection closed');
  session = current;
  transport = next;
  await current.resize(capture.width,capture.height);
}
async function start() {
  if (configuration.probe === true) {
    const {checkCrypto} = await import('./crypto-check.js');
    await checkCrypto(crypto);
    status('Nicotine Android crypto checks passed.');
    await shutdown(); return;
  }
  const previous = removePreviousHelpers();
  const deadline = Date.now() + 1000;
  while (!previousHelpersGone(previous)) {
    if (Date.now() >= deadline) throw Error('Android has not released the previous sharing helper.');
    Java.type('android/os/SystemClock').staticMethod('sleep','(J)V')(10n);
  }
  const authentication = await AccountAuthentication.create(crypto,configuration.username,configuration.password);
  capture = new Capture(configuration,
    (width,height) => session?.resize(width,height).catch(fail),
    () => session?.resumeMirror().catch(fail));
  network = new Network({port:configuration.port,onError:fail,onStop:shutdown,onConnection:next => {
    // A discovery probe reads the banner and disconnects. It must never
    // displace the authenticated viewer or interrupt capture.
    if (network.peers.size > 4) { next.close(); return; }
    const input = new Input(Java.host,capture.inputDisplayId,capture.width,capture.height);
    const current = new HostSession({openClipboard,authentication,crypto,inflate,transport:next,media:next.media,
      deviceInfo:()=>configuration.deviceInfo,
      encoder:capture,input,width:capture.width,height:capture.height,
      status:message => { if (!session || session === current) status(message); }});
    current.run(() => {
      const handoff = connections.then(() => activate(current,next));
      connections = handoff.catch(() => {});
      return handoff;
    }).catch(error => {
      if (!closing && (!session || session === current)) status('Viewer disconnected: ' + error.message);
    }).finally(() => {
      next.close();
      if (session === current) { session = null; transport = null; }
    });
  },onDeviceInfo:info => {
    configuration.deviceInfo=info;
    session?.sendDeviceInfo().catch(fail);
  }});
  report({listening:true,displayId:capture.inputDisplayId,uid:2000,
    status:'Sharing ' + capture.width + ' × ' + capture.height + ' with Apple · H.264 · port ' + configuration.port + '.'});
  timer = Java.proxy(['java/lang/Runnable'],() => {
    if (closing) return;
    try {
      network.poll();
      if (!polling) {
        polling = true;
        Promise.resolve(capture.poll()).catch(fail).finally(() => { polling = false; });
      }
    } catch (error) { fail(error); }
    if (!closing) Handler.method('postDelayed','(Ljava/lang/Runnable;J)Z')(handler,timer.object,5n);
  });
  Handler.method('post','(Ljava/lang/Runnable;)Z')(handler,timer.object);
}
start().catch(fail);
