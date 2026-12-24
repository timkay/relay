// Native regression probe: background viewer creation must not activate Relay.
// Run with the existing Mac development runtime; no remote connection is made.
import {WebViewWindow} from '../../js/nicotine/webview-window.js';
import {Adapter} from './windows/mac.js';

nicotine.startup('console');
const objc = Native.library('/usr/lib/libobjc.A.dylib');
Native.library('/System/Library/Frameworks/AppKit.framework/AppKit').u8.NSApplicationLoad();
const workspace = Native.objc(Native.objc(objc.ptr.objc_getClass('NSWorkspace')).ptr.sharedWorkspace());
const frontPID = () => Native.objc(workspace.ptr.frontmostApplication()).processIdentifier();
const before = frontPID();
const adapter = new Adapter();
function backgroundViewer(id) {
  const viewer = new WebViewWindow({adapter, id, title:'Relay focus probe',
    url:'https://relay-focus.invalid/', page:() => {}, documentHTML:'<!doctype html><p>Background viewer</p>',
    reload:false, dockable:false});
  viewer.sessionMode = true;
  viewer.activateOnOpen = false;
  viewer.visibleOnOpen = false;
  viewer.onClosed = () => {};
  viewer.prepare();
  return viewer;
}
const viewer = backgroundViewer('relay-focus-probe');
const second = backgroundViewer('relay-focus-probe-second');
adapter.beginSession();
try {
  adapter.openRemoteWindow(viewer);
  adapter.openCropWindow(second);
  viewer.check(Native.address(viewer.window) !== Native.address(second.window),
    'Two identically titled windows shared a native handle');
  second.dispose();
  viewer.check(second.window === null && viewer.window !== null,
    'Closing one window invalidated the wrong instance');
  const loop = Native.objc(Native.objc(objc.ptr.objc_getClass('NSRunLoop')).ptr.currentRunLoop());
  const dates = Native.objc(objc.ptr.objc_getClass('NSDate'));
  loop.void['runUntilDate:'](dates.ptr['dateWithTimeIntervalSinceNow:'](0.2));
  viewer.check(viewer.window && !Native.isNull(viewer.window), 'Viewer has no native window');
  viewer.check(!Native.objc(viewer.window).u8.isVisible(), 'Background viewer became visible');
  viewer.check(frontPID() === before, 'Background viewer stole application focus');
  viewer.check(viewer.onCloseRequested() !== false, 'Normal viewer close was blocked');
  let closed;
  viewer.sourceCrop = {record:{id:'probe-crop'}};
  viewer.parent = {crops:{close(id) {closed = id;}}};
  viewer.check(viewer.onCloseRequested() === false && closed === 'probe-crop',
    'Crop close did not return the source through the framework callback');
  viewer.sourceCrop = null;
  console.log('Native Relay background viewer: hidden, correct handle, focus unchanged');
} finally { adapter.endSession(); }
viewer.check(viewer.window === null, 'Disposed viewer retained its native window handle');
