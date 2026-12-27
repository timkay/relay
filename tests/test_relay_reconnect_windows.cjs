// Run the desktop owner, crop manager and viewer-ready handlers together.
// The native window and the transport are fixtures; geometry uses an in-memory store.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const state = new Map();
class WebViewWindow {
  constructor(options) {
    Object.assign(this, options);
    this.state = {};
    this.windowCapabilities = {alwaysOnTop:true};
    this.browserProfile = {prepare() {}};
  }
  readText(path) { return state.get(path) || ''; }
  writeText(path, text) { state.set(path, text); }
  save() { this.writeText(this.directory + '/window.json', JSON.stringify(this.state)); }
  mkdir() {}
  closeWindowGeometry() {}
  setWindowBackend() {}
  receiveThemeMessage() { return false; }
  receiveAppHeaderDrag() { return false; }
}
const context = vm.createContext({WebViewWindow, nicotine:{platform:'macos'}, Adapter:class {},
  File:class { text() { return ''; } }, appHeaderBarDocument:() => '', clipboardImageScripts:() => '',
  vncAuthScripts:[], appleScripts:[], wakeForConnection() {}});
function load(name) {
  const source = fs.readFileSync('apps/relay/' + name, 'utf8')
    .replace(/^import .*;$/gm,'').replace(/^export /gm,'').replace('new Relay().start();','');
  vm.runInContext(source,context,{filename:name});
}
for (const name of ['remote/displays.js','remote/sizing.js','remote/crop-window.js',
  'remote/detached-windows.js','remote/window.js','desktop.js']) load(name);
const [Relay, DetachedWindows, CropWindows] = vm.runInContext('[Relay, DetachedWindows, CropWindows]',context);

function fixture(computer, size) {
  state.clear();
  const owner = Object.create(Relay.prototype);
  const messages = [], presentations = [];
  Object.assign(owner, {directory:'relay',computers:[computer],viewers:new Map(),
    localDesktop:{name:'Local'}, relayPreferences:{}, pendingWake:new Map(),sleepingRemotes:new Map(),
    automaticConnections:new Set(), login:{enabled:() => false}, awakeHistory:{connected:() => 0},
    tailscale:{addresses:() => [], reset() {}}, check:(value,message) => assert.ok(value,message),
    send:value => messages.push(value), logProtocol() {}, refreshEdgeStrips() {},
    network:{bridge:{origin:'about:blank',close(){},crypto:{token:() => '0123456789abcdef'}},
      close(){}, viewerURL:() => 'ws://socket', connectViewer:(_computer,connected) => connected()},
    adapter:{
      openRemoteWindow(viewer) { viewer.isMinimized = () => viewer.minimized === true; },
      windowedRemoteMaximized:viewer => viewer.maximized === true,
      prepareRemoteWindow:() => ({x:0,y:0,width:1600,height:900}),
      sourceCropWindow(viewer, active, presentation) {
        if (!active) return;
        presentations.push({id:viewer.tile.id, minimized:!!presentation?.minimized, maximized:!!presentation?.maximized});
      },
      showRemoteWindow() {}, focusRemoteWindow() {},
    },
  });
  owner.detached = new DetachedWindows(owner);
  owner.crops = new CropWindows(owner);
  function action(action, extra = {}) {
    owner.handleMessage(JSON.stringify({action, id:computer.id,...extra}));
    const failure = messages.find(m => m.error || m.network?.state === 'error');
    assert.equal(failure,undefined,JSON.stringify(failure));
  }
  function connect(retry = false) {
    action('remote-viewer-create',{retry,password:'fixture'});
    return owner.viewers.get(computer.id);
  }
  function ready(viewer, framebuffer = size) {
    viewer.handleMessage(JSON.stringify({action:'viewer-ready',size:framebuffer}));
  }
  function close(retry) {
    const hadViewer = owner.viewers.has(computer.id);
    messages.length = 0;
    action('remote-close',{retry});
    assert.equal(messages.some(m => m.remoteViewerClosed),hadViewer && !retry,
      'Only explicit disconnect sends the layout a final close event');
  }
  return {owner,presentations,connect,ready,close};
}

const desktop = {width:1200,height:800};
function computer() { return {id:'remote',name:'Remote',protocol:'vnc',backend:'vnc',audio:false,x:2,y:0}; }

for (const [minimized,maximized] of [[false,false],[true,false],[false,true]]) {
  const remote = computer();
  const f = fixture(remote,desktop);
  const first = f.connect();
  f.ready(first);
  const crop = first.sourceCrop;
  assert.ok(crop);
  crop.initialContent = null;
  Object.assign(crop.state,{x:53,y:72,width:811,height:629});
  first.minimized = minimized;
  first.maximized = maximized;
  remote.x = 1; // A new connection here would use its edge strip.
  f.close(true);
  f.connect(true); f.close(true); // Transport failed again before the first frame.
  assert.equal(f.presentations.length,1);
  const next = f.connect(true);
  f.ready(next);
  assert.deepEqual(f.presentations.at(-1),{id:'remote',minimized,maximized});
  assert.equal(f.presentations.length,2,'Restore on readiness exactly once');
  assert.equal(next.sourceCrop.record.id,crop.record.id,'Restore the same saved geometry');
  for (const key of ['x','y','width','height']) assert.equal(next.state[key],crop.state[key],key);
  f.ready(next);
  assert.equal(f.presentations.length,2,'A resolution announcement does not reopen the window');
  f.close(false);
  f.ready(f.connect());
  assert.equal(f.presentations.length,2,'Manual disconnect clears the previous presentation');
}

{
  const remote = computer();
  remote.x = 1;
  const f = fixture(remote,desktop);
  f.ready(f.connect());
  remote.x = 2;
  f.close(true);
  f.ready(f.connect(true));
  assert.equal(f.presentations.length,0,'An edge connection stays in the background across a retry');
}
{
  const f = fixture(computer(),desktop);
  const viewer = f.connect();
  f.ready(viewer);
  viewer.requestClose();
  assert.equal(viewer.sourceCrop,null);
  f.close(true);
  f.ready(f.connect(true));
  assert.equal(f.presentations.length,1,'An explicitly closed window stays closed after a retry');
  f.close(false); f.ready(f.connect());
  assert.equal(f.presentations.length,2,'A new manual connection follows the detached layout');
}
{
  const remote = computer();
  const size = {width:2200,height:800,screens:[
    {id:7,x:0,y:0,width:1200,height:800},{id:8,x:1200,y:0,width:1000,height:800}]};
  remote.screens = size.screens.map((screen,i) => ({...screen,number:i+1,column:3+i,row:0}));
  const f = fixture(remote,size);
  f.ready(f.connect());
  assert.equal(f.owner.detached.show('remote/display/8'),true);
  f.close(true);
  const next = f.connect(true);
  f.ready(next,{width:size.width,height:size.height});
  assert.ok(!next.sourceCrop,'Wait for the selected screen to be reported');
  next.handleMessage(JSON.stringify({action:'viewer-screens',size}));
  assert.equal(next.tile.id,'remote/display/8','The second display stays selected across reconnect');
  assert.deepEqual({...next.sourceCrop.record.bounds},{x:1200,y:0,width:1000,height:800});
}
console.log('Relay retry preserves window presentation, geometry and selected display; manual sessions start fresh');
