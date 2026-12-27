import { Win32WebViewAdapter } from '../../../js/nicotine/webview2/adapter.js';
import { WindowsEdges } from '../../../js/nicotine/input/edges-win.js';
import { WindowsKeyboard } from '../../../js/nicotine/input/keyboard-win.js';
import { wide } from '../../../js/nicotine/text.js';
import { installSourceCropMenu } from './source-crop-win.js';
import { WindowsCropShell } from './crop-shell-win.js';

function windowPlacement(user, window) {
  const placement = new Int32Array(11);
  placement[0] = placement.byteLength;
  return user.GetWindowPlacement(window,placement.buffer) ? placement : null;
}

export class Adapter extends Win32WebViewAdapter {
  installBrowser(app, browser) { app.relayBrowser = browser; }
  openCropWindow(crop) { crop.adapter.runWebView(crop); }
  resizeCropContent(crop, width, height, viewport) {
    const user=Native.library('user32.dll'), frame=new Int32Array(4), content=new Int32Array(4);
    user.GetWindowRect(crop.window,frame.buffer); user.GetClientRect(crop.window,content.buffer);
    // Use the WebView's pixel ratio, not a delayed viewport divided into the
    // current native size: those rectangles can belong to different frames.
    const scale = Number.isFinite(viewport.pixelRatio) && viewport.pixelRatio > 0 && viewport.pixelRatio <= 8
      ? viewport.pixelRatio : user.GetDpiForWindow(crop.window) / 96;
    crop.resizeWindow(Math.round(width * scale + frame[2] - frame[0] - content[2]),
      Math.round((height + (crop.windowedRemote ? 40 : 0)) * scale + frame[3] - frame[1] - content[3]));
    user.GetClientRect(crop.window,content.buffer);
    return {width:Math.round(content[2] / scale), height:Math.round(content[3] / scale - (crop.windowedRemote ? 40 : 0))};
  }
  cropContentOrigin(viewer) {
    const user=Native.library('user32.dll'), point=new Int32Array(2);
    return user.ClientToScreen(viewer.window,point.buffer) ? {x:point[0],y:point[1]} : null;
  }
  windowedRemoteMaximized(viewer) {
    if (!viewer.windowedRemote) return false;
    const user = viewer.adapter.remoteUser;
    if (user.IsZoomed(viewer.window)) return true;
    return !!(user.IsIconic(viewer.window) && (windowPlacement(user,viewer.window)?.[1] & 2)); // WPF_RESTORETOMAXIMIZED
  }
  remoteContentWorkArea(viewer) {
    const user = Native.library('user32.dll');
    const info = new Int32Array(10), frame = new Int32Array(4), content = new Int32Array(4);
    info[0] = 40;
    if (!user.GetMonitorInfoW(user.ptr.MonitorFromWindow(viewer.window,2),info.buffer)) return null;
    user.GetWindowRect(viewer.window,frame.buffer);
    user.GetClientRect(viewer.window,content.buffer);
    const scale = user.GetDpiForWindow(viewer.window)/96;
    return {width:(info[7]-info[5]-(frame[2]-frame[0]-content[2]))/scale,
      height:(info[8]-info[6]-(frame[3]-frame[1]-content[3]))/scale-40};
  }
  configureNativeWindow(app, window) {
    if (!app.decorated) return;
    const dwm = Native.library('dwmapi.dll');
    // Keep native caption controls, resizing, snapping and the system menu.
    // Older Windows versions may ignore the dark-caption attribute.
    dwm.DwmSetWindowAttribute(window, 20, new Int32Array([1]).buffer, 4); // DWMWA_USE_IMMERSIVE_DARK_MODE
  }
  setEdgeStrips(app, edges, sleeping) {
    this.edges ??= new WindowsEdges({
      className: 'NicotineRelayEdges', title: edge => 'Relay edge · ' + edge,
      check: app.check.bind(app), dwell: app.edgeDwell, delay: globalThis.RelayEdgeDwell.delay,
      window: () => app.window, enabled: () => !app.activeViewer,
      activate: edge => app.send({remoteActivation:{edge}})
    });
    this.edges.setEdges(edges, sleeping);
  }
  openRemoteWindow(viewer) {
    // Both Apple and RSA-AES VNC authentication need Web Crypto. NavigateToString
    // has an opaque about:blank origin; our private loopback page is trusted by
    // WebView2 and keeps the normal native message bridge available.
    const url = viewer.parent.network.bridge.pageURL(viewer.shell?.url || viewer.socketURL, viewer.documentHTML);
    viewer.documentHTML = `<!doctype html><meta http-equiv="refresh" content="0;url=${url}">`;
    viewer.adapter.runWebView(viewer);
    const user = viewer.adapter.remoteUser ??= Native.library('user32.dll');
    user.ShowWindow(viewer.window, 0);
    installSourceCropMenu(viewer);
  }
  sourceCropMenu(viewer,text) {
    viewer.sourceMenuText=text;
    if (viewer.cropShell?.active) viewer.cropShell.menu.receive(text);
    else if (viewer.sourceCrop) viewer.winSourceMenu.menu.receive(text);
  }
  sourceCropWindow(viewer,active,presentation) {
    if (active && !viewer.sourceCrop.record.windowed) {
      viewer.cropShell ??= new WindowsCropShell(viewer);
      if (viewer.cropShell.activate(viewer.sourceCrop)) return;
    } else if (viewer.cropShell?.active) {
      viewer.cropShell.deactivate(viewer.suspendedCrop === viewer.sourceCrop);
      return;
    }
    const user=viewer.adapter.remoteUser,window=viewer.window;
    const style = viewer.windowedRemote ? 0x800f0000 : 0x00cf0000;
    user.i64.SetWindowLongPtrW(window,-16,active ? BigInt(style) : 0x80000000n);
    user.SetWindowRgn(window,null,true);
    if (!active) { user.SetWindowPos(window,-2n,0,0,0,0,0x37); return; }
    const desired=viewer.sourceCrop.initialContent;
    const scale=desired ? user.GetDpiForWindow(window) / 96 : 1;
    const size=new Int32Array([0,0,desired ? Math.round(desired.width*scale) : viewer.state.width,
      desired ? Math.round((desired.height + (viewer.windowedRemote ? 40 : 0))*scale) : viewer.state.height]);
    if (viewer.sourceCrop.initialContent) user.AdjustWindowRectEx(size.buffer,style,0,0);
    const position = viewer.sourceCrop.initialPosition;
    const x = position ? position.x + size[0] : viewer.state.x ?? viewer.bounds.x;
    const y = position ? position.y + size[1] - (viewer.windowedRemote ? 40 * scale : 0) : viewer.state.y ?? viewer.bounds.y;
    const restorePlacement = presentation?.minimized || presentation?.maximized;
    user.SetWindowPos(window,viewer.state.top ? -1n : -2n,x,y,
      size[2]-size[0],size[3]-size[1],restorePlacement ? 0x30 : 0x70);
    if (position) {
      Object.assign(viewer.state,{x,y});
      viewer.sourceCrop.initialPosition = null;
    }
    if (!desired) {
      const client = new Int32Array(4), dpi = user.GetDpiForWindow(window) / 96;
      user.GetClientRect(window,client.buffer);
      viewer.sourceCrop.initialContent = {width:(client[2]-client[0])/dpi,height:(client[3]-client[1])/dpi - (viewer.windowedRemote ? 40 : 0)};
    }
    if (restorePlacement) this.restoreWindowPlacement(viewer,presentation);
    if (!viewer.windowedRemote && viewer.sourceMenuText) viewer.winSourceMenu.menu.receive(viewer.sourceMenuText);
  }
  restoreWindowPlacement(viewer, presentation) {
    const user = viewer.adapter.remoteUser, window = viewer.window;
    const placement = windowPlacement(user,window);
    viewer.check(placement, 'Cannot read the reconnected window placement');
    placement[1] = presentation.minimized && presentation.maximized ? 2 : 0;
    placement[2] = presentation.minimized ? 7 : 3; // SW_SHOWMINNOACTIVE or SW_SHOWMAXIMIZED
    if (presentation.maximized) viewer.sourceCrop.initialContent = null;
    // SetWindowPlacement can activate even a minimized window. Veto activation
    // of this HWND only while applying its placement on the current GUI thread.
    this.placementHook ??= Native.callback.i64(0,0n,null,(code,handle,data) => {
      if ((code === 5 || code === 9) && handle === this.placementWindow) return 1n; // HCBT_ACTIVATE, HCBT_SETFOCUS
      return user.i64.CallNextHookEx(null,code,handle,data);
    });
    const thread = Native.library('kernel32.dll').GetCurrentThreadId();
    const hook = user.ptr.SetWindowsHookExW(5,this.placementHook,null,thread); // WH_CBT
    viewer.check(!Native.isNull(hook), 'Cannot preserve focus while restoring the remote window');
    this.placementWindow = Native.address(window);
    try {
      viewer.check(user.SetWindowPlacement(window,placement.buffer), 'Cannot restore the remote window placement');
    } finally {
      this.placementWindow = null;
      user.UnhookWindowsHookEx(hook);
    }
  }
  showRemoteWindow(viewer, visible) {
    if (!visible && viewer.cropShell?.active && viewer.suspendedCrop === viewer.sourceCrop) return;
    viewer.adapter.remoteUser.ShowWindow(viewer.window, visible ? 4 : 0);
  }
  closeSuspendedCrop(viewer,crop) { viewer.cropShell?.close(crop); }
  prepareRemoteWindow(viewer) {
    viewer.supportsWindowSliding = true;
    const user = viewer.adapter.remoteUser, info = new Int32Array(10); info[0] = 40;
    const local = viewer.parent.window;
    viewer.check(user.GetMonitorInfoW(user.ptr.MonitorFromWindow(local, 2), info.buffer), 'Cannot read monitor bounds');
    user.i64.SetWindowLongPtrW(viewer.window, -16, 0x80000000n);
    return {x: info[1], y: info[2], width: info[3] - info[1], height: info[4] - info[2]};
  }
  moveRemoteWindow(viewer, frame) {
    viewer.adapter.remoteUser.SetWindowPos(viewer.window, viewer.coverLocalApps ? -1n : -2n, frame.x, frame.y, frame.width, frame.height, 0x30);
  }
  fullscreenRemoteWindow(viewer, active) {
    // A topmost borderless monitor-sized window covers the taskbar.
    if (active) this.moveRemoteWindow(viewer, viewer.bounds);
  }
  focusRemoteWindow(viewer) {
    const adapter = viewer.adapter, user = adapter.remoteUser;
    user.SetForegroundWindow(viewer.window);
    const browserHost = user.ptr.FindWindowExW(viewer.window, null, wide('Chrome_WidgetWin_0'), null);
    user.ptr.SetFocus(Native.isNull(browserHost) ? viewer.window : browserHost);
  }
  remoteKeyboardFocused(viewer) {
    const adapter = viewer.adapter;
    return Native.address(adapter.remoteUser.ptr.GetForegroundWindow()) === Native.address(viewer.window);
  }
  captureRemoteKeyboard(viewer, active) {
    if (!active) { viewer.keyboard?.stop(); return false; }
    viewer.keyboard ??= new WindowsKeyboard({
      window: () => viewer.window, user: viewer.adapter.remoteUser,
      active: () => viewer.keyboardCaptured, onKey: key => viewer.queueInput(key),
      onError: () => { viewer.keyboardEscape = true; }
    });
    return viewer.keyboard.start();
  }
  closeRelayWindows() { this.edges?.close(); }
  remotePointer(app, message) {
    const user = this.remoteUser ??= Native.library('user32.dll');
    const info = new Int32Array(10); info[0] = 40;
    app.check(user.GetMonitorInfoW(user.ptr.MonitorFromWindow(app.window, 2), info.buffer), 'Cannot find remote monitor');
    user.SetCursorPos(info[1] + message.x, info[2] + message.y);
  }
  localScreenSize(app) {
    const user = this.remoteUser ??= Native.library('user32.dll');
    const window = app.window;
    const info = new Int32Array(10); info[0] = 40;
    app.check(user.GetMonitorInfoW(user.ptr.MonitorFromWindow(window, 2), info.buffer), 'Cannot read local monitor');
    return {width: info[3] - info[1], height: info[4] - info[2]};
  }
  wallpaperPath() {
    const user = this.remoteUser ??= Native.library('user32.dll');
    const text = new Uint16Array(32768);
    if (!user.SystemParametersInfoW(0x73, text.length, text.buffer, 0)) return '';
    return String.fromCharCode(...text.subarray(0, text.indexOf(0)));
  }
}
