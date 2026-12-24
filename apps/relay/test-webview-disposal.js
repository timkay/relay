// Run: .cache/development-macos/nicotine apps/relay/test-webview-disposal.js --fg
// Real AppKit/WebKit ownership test, without remote connections or user data.
import {WebViewWindow} from '../../js/nicotine/webview-window.js';
import {MacWebViewAdapter} from '../../js/nicotine/webview-macos.js';

const objc = Native.library('/usr/lib/libobjc.A.dylib');
const cls = name => Native.objc(objc.ptr.objc_getClass(name));
Native.library('/usr/lib/libSystem.B.dylib').ptr.dlopen('/System/Library/Frameworks/AppKit.framework/AppKit',2);
const pool = objc.ptr.objc_autoreleasePoolPush();
const windows = Native.objc(cls('NSHashTable').ptr.weakObjectsHashTable());
const pages = Native.objc(cls('NSHashTable').ptr.weakObjectsHashTable());
windows.ptr.retain(); pages.ptr.retain();
const runLoop = Native.objc(cls('NSRunLoop').ptr.currentRunLoop());
function pump(seconds) {
  runLoop.void['runUntilDate:'](cls('NSDate').ptr['dateWithTimeIntervalSinceNow:'](seconds));
}
const live = table => Number(Native.objc(table.ptr.allObjects()).u64.count());
try {
  for (let index = 0; index < 30; index++) {
    const turn = objc.ptr.objc_autoreleasePoolPush();
    const adapter = new MacWebViewAdapter();
    const app = new WebViewWindow({adapter,id:'webview-disposal-test',identifier:'com.thingcontrol.webview-disposal-test',
      title:'WebView disposal test',url:'https://disposal.nicotine.invalid/',page:()=>{},
      documentHTML:'<!doctype html><p>Disposable page</p>',profile:true,reload:false,dockable:false,cascade:false});
    app.sessionMode = true; app.visibleOnOpen = false; app.onClosed = () => {};
    app.prepare();
    adapter.runWebView(app);
    windows.void['addObject:'](app.window);
    const subviews = Native.objc(Native.objc(Native.objc(app.window).ptr.contentView()).ptr.subviews());
    for (let item = 0n; item < subviews.u64.count(); item++) {
      const view = subviews.ptr['objectAtIndex:'](item);
      if (Native.objc(view).u8['isKindOfClass:'](objc.ptr.objc_getClass('WKWebView')))
        pages.void['addObject:'](view);
    }
    pump(0.02);
    if (index % 2) app.quit(); // Also exercise disposal during windowWillClose.
    app.dispose(); app.dispose(); // Teardown must be idempotent.
    app.evaluate('throw Error("disposed page must not execute")');
    if (adapter.sessionViews.length) throw Error('Disposed session is still registered');
    objc.void.objc_autoreleasePoolPop(turn);
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && (live(windows) || live(pages))) pump(0.05);
  const result = {cycles:30,windows:live(windows),webviews:live(pages)};
  console.log(JSON.stringify(result));
  if (result.windows || result.webviews) throw Error('Closed native windows or WebViews remain alive');
} finally {
  windows.void.release(); pages.void.release();
  objc.void.objc_autoreleasePoolPop(pool);
}
