import { MacWebViewAdapter } from '../../../js/nicotine/webview-macos.js';
import { MacEdges } from '../../../js/nicotine/input/edges-mac.js';
import { MacKeyboard } from '../../../js/nicotine/input/keyboard-mac.js';
import { installSourceCropClose } from './source-crop-mac.js';
import { MacCropShell } from './crop-shell-mac.js';
import { MacRemoteTimer } from './poll-mac.js';
import { publishNativeVisibility } from './viewer-visibility.js';
import { recoverMacWindow } from '../../../js/nicotine/window-visibility-macos.js';
import { titlebarOrigin } from '../remote/titlebar-geometry.js';
export class Adapter extends MacWebViewAdapter {
  nativeRemotePolling = true;
  openCropWindow(crop) {
    // Remote screen placement uses top-down coordinates; AppKit stores the
    // lower-left corner in its upward coordinate system.
    if (crop.initialPosition) crop.state.y = -crop.initialPosition.y - crop.state.height;
    crop.adapter.runWebView(crop);
  }
  resizeCropContent(crop, width, height, viewport) {
    const window = Native.objc(crop.window), rectangle = [['f64','f64'],['f64','f64']];
    const frame = new Float64Array(window.frame.returns(rectangle)());
    const content = new Float64Array(Native.objc(window.ptr.contentView()).bounds.returns(rectangle)());
    // AppKit content bounds and WKWebView CSS use points, independent of DPR.
    const header = crop.windowedRemote ? 40 : 0;
    crop.resizeWindow(Math.round(width + frame[2] - content[2]),
      Math.round(height + header + frame[3] - content[3]));
    const actual = new Float64Array(Native.objc(window.ptr.contentView()).bounds.returns(rectangle)());
    return {width:Math.round(actual[2]), height:Math.round(actual[3] - header)};
  }
  cropContentOrigin(viewer) {
    const window=Native.objc(viewer.window), rect=[['f64','f64'],['f64','f64']];
    const frame=window.frame.returns(rect)();
    const content=new Float64Array(window['contentRectForFrameRect:'].returns(rect)(Native.struct(rect,frame)));
    return {x:content[0],y:-content[1]-content[3]};
  }
  remoteContentWorkArea(viewer) {
    const window = Native.objc(viewer.window), rect = [['f64','f64'],['f64','f64']];
    const frame = new Float64Array(window.frame.returns(rect)());
    const content = new Float64Array(Native.objc(window.ptr.contentView()).bounds.returns(rect)());
    const area = new Float64Array(this.screenForWindow(viewer.window).visibleFrame.returns(rect)());
    return {width:area[2]-frame[2]+content[2],height:area[3]-frame[3]+content[3]-40};
  }
  windowedRemoteMaximized(viewer) {
    return viewer.windowedRemote && Boolean(viewer.barFullScreen || Native.objc(viewer.window).u8.isZoomed());
  }
  keepRemoteTitlebarVisible(viewer) {
    const window = Native.objc(viewer.window), rect = [['f64','f64'],['f64','f64']];
    const frame = Array.from(new Float64Array(window.frame.returns(rect)()));
    const area = Array.from(new Float64Array(this.screenForWindow(viewer.window).visibleFrame.returns(rect)()));
    const origin = titlebarOrigin(frame, area);
    window.void['setFrameOrigin:'](Native.struct(['f64','f64'], new Float64Array(origin).buffer));
  }
  setEdgeStrips(app, edges, sleeping) {
    this.edges ??= new MacEdges({
      className: 'NicotineRelayEdgeView', check: app.check.bind(app), dwell: app.edgeDwell,
      enabled: () => !app.activeViewer, activate: edge => app.activateEdge(edge)
    });
    this.edges.setEdges(edges, sleeping);
  }
  openRemoteWindow(viewer) {
    this.remoteTimer ??= new MacRemoteTimer(viewer.parent);
    viewer.bounds = this.remoteBounds(viewer);
    viewer.fixedViewport = true;
    viewer.fullScreenZoomButton = true;
    Object.assign(viewer.state, {width:viewer.bounds.width, height:viewer.bounds.height,
      x:viewer.bounds.x, y:-viewer.bounds.y - viewer.bounds.height});
    viewer.adapter.runWebView(viewer);
    viewer.refreshNativeVisibility = () => {
      const window = Native.objc(viewer.window);
      publishNativeVisibility(viewer,Boolean(window.u8.isVisible()) && !window.u8.isMiniaturized() &&
        !viewer.adapter.application.u8.isHidden(),true);
    };
    viewer.nativeRemoteSize = {width:viewer.bounds.width, height:viewer.bounds.height};
    Native.objc(viewer.window).void['orderOut:'](null);
    installSourceCropClose(viewer);
  }
  sourceCropWindow(viewer,active,presentation) {
    if (active && !viewer.sourceCrop.record.windowed) {
      viewer.cropShell ??= new MacCropShell(viewer);
      if (viewer.cropShell.activate(viewer.sourceCrop)) return;
    } else if (viewer.cropShell?.active) {
      viewer.cropShell.deactivate(viewer.suspendedCrop === viewer.sourceCrop);
      return;
    }
    const window=Native.objc(viewer.window);
    // A windowed desktop has a custom title bar. Keep AppKit's miniaturizable
    // and resizable bits for its yellow and green buttons, just like the shared bar.
    const style = viewer.windowedRemote ? 12n : 15n;
    window.void['setStyleMask:'](active ? style : 0n);
    viewer.setNativeWindowControlsVisible?.(active && viewer.windowedRemote);
    window.void['setLevel:'](active && viewer.state.top ? 3n : 0n);
    if (active) {
      const rectangle=[['f64','f64'],['f64','f64']];
      const content = new Float64Array(Native.objc(window.ptr.contentView()).bounds.returns(rectangle)());
      const frame = new Float64Array(window.frame.returns(rectangle)());
      const desired=viewer.sourceCrop.initialContent;
      const width=desired?.width ?? viewer.state.width, height=desired?.height ?? viewer.state.height;
      // Persisted geometry is the outer AppKit frame, like independent crops.
      const saved=viewer.sourceCrop.initialContent === null;
      const header = viewer.windowedRemote ? 40 : 0;
      if (saved) viewer.sourceCrop.initialContent = {
        width:Math.max(1,width-frame[2]+content[2]),height:Math.max(1,height-frame[3]+content[3]-header)};
      const position = viewer.sourceCrop.initialPosition;
      const outerHeight = saved ? height : height+frame[3]-content[3]+header;
      const contentRect = new Float64Array(window['contentRectForFrameRect:'].returns(rectangle)(Native.struct(rectangle,frame.buffer)));
      const topInset = frame[1]+frame[3]-contentRect[1]-contentRect[3];
      const x = position ? position.x-(contentRect[0]-frame[0]) : viewer.state.x ?? viewer.bounds.x;
      const y = position ? position.y-topInset-header :
        (viewer.state.y === null ? viewer.bounds.y : -viewer.state.y-viewer.state.height);
      this.moveRemoteWindow(viewer,{x,y,
        width:saved ? width : width+frame[2]-content[2],height:outerHeight});
      if (position) {
        Object.assign(viewer.state,{x,y:-y-outerHeight});
        viewer.sourceCrop.initialPosition = null;
      }
      if (viewer.sourceCrop) recoverMacWindow(window);
      if (presentation?.fullScreen) {
        viewer.sourceCrop.initialContent = null;
        viewer.restoreBarFullScreen?.();
      } else if (presentation?.maximized) {
        // The saved frame is the unzoomed frame. Let AppKit retain it for Zoom.
        viewer.sourceCrop.initialContent = null;
        if (!window.u8.isZoomed()) window.void['zoom:'](null);
      }
      if (presentation?.minimized) window.void['miniaturize:'](null);
      else window.void['orderFront:'](null);
    }
  }
  showRemoteWindow(viewer, visible) {
    if (!visible && viewer.cropShell?.active && viewer.suspendedCrop === viewer.sourceCrop) return;
    Native.objc(viewer.window).void[visible ? 'orderFront:' : 'orderOut:'](null);
  }
  closeSuspendedCrop(viewer,crop) { viewer.cropShell?.close(crop); }
  prepareRemoteWindow(viewer) {
    viewer.supportsWindowSliding = false;
    const window = Native.objc(viewer.window);
    if (window.u64.styleMask() !== 0n) window.void['setStyleMask:'](0n);
    window.void['setLevel:'](3n);
    const bounds = this.remoteBounds(viewer);
    this.moveRemoteWindow(viewer, bounds);
    return bounds;
  }
  remoteBounds(viewer) {
    const rectangle = [['f64', 'f64'], ['f64', 'f64']];
    const monitor = this.screenForWindow(viewer.parent.window);
    const bounds = new Float64Array(monitor.frame.returns(rectangle)());
    viewer.check(bounds[2] > 0 && bounds[3] > 0, 'No Mac display is available for the remote desktop');
    viewer.windowScale = monitor.f64.backingScaleFactor();
    return {x: bounds[0], y: -bounds[1] - bounds[3], width: bounds[2], height: bounds[3]};
  }
  moveRemoteWindow(viewer, frame) {
    viewer.check(['x','y','width','height'].every(key => Number.isFinite(frame[key])) &&
      frame.width > 0 && frame.height > 0, 'Invalid remote window frame: ' + JSON.stringify(frame));
    const window = Native.objc(viewer.window);
    const rectangle = [['f64', 'f64'], ['f64', 'f64']];
    if (viewer.sourceCrop || viewer.nativeRemoteSize?.width !== frame.width ||
        viewer.nativeRemoteSize?.height !== frame.height) {
      const values = new Float64Array([frame.x, -frame.y - frame.height, frame.width, frame.height]);
      window.void['setFrame:display:'](Native.struct(rectangle, values.buffer), true);
      viewer.nativeRemoteSize = viewer.sourceCrop ? null : {width:frame.width,height:frame.height};
    } else {
      // Sliding changes position only. Keep the remote surface at display size.
      window.void['setFrameOrigin:'](Native.struct(['f64','f64'],
        new Float64Array([frame.x, -frame.y - frame.height]).buffer));
    }
  }
  fullscreenRemoteWindow(viewer, active) {
    // Normal local windows stay below the desktop. The preference permits only
    // floating local windows, not ordinary windows reordered by activation.
    Native.objc(viewer.window).void['setLevel:'](active && viewer.coverLocalApps ? 25n : 3n);
  }
  focusRemoteWindow(viewer) {
    const adapter = viewer.adapter, window = Native.objc(viewer.window);
    adapter.application.void['activateIgnoringOtherApps:'](true);
    if (viewer.sourceCrop) recoverMacWindow(window);
    window.void['makeKeyAndOrderFront:'](null);
    const views = Native.objc(Native.objc(window.ptr.contentView()).ptr.subviews());
    const objc = Native.library('/usr/lib/libobjc.A.dylib');
    const webClass = objc.ptr.objc_getClass('WKWebView');
    for (let index = 0n; index < views.u64.count(); index++) {
      const pointer = views.ptr['objectAtIndex:'](index), view = Native.objc(pointer);
      if (view.i8['isKindOfClass:'](webClass)) { window.i8['makeFirstResponder:'](pointer); break; }
    }
  }
  remoteKeyboardFocused(viewer) {
    return !!viewer.adapter.application.u8.isActive() && !!Native.objc(viewer.window).u8.isKeyWindow();
  }
  captureRemoteKeyboard(viewer, active) {
    if (!active) { viewer.nativeInput?.stop(); return false; }
    viewer.nativeInput ??= new MacKeyboard({
      window: () => viewer.window, application: this.application,
      active: () => viewer.keyboardCaptured, onKey: key => viewer.queueInput(key)
    });
    return viewer.nativeInput.start();
  }
  closeRelayWindows() { this.edges?.close(); this.remoteTimer?.close(); }
  profileIdentifier = '056B56EE-248C-44EB-A5A0-4B930F2DAC89';
  remotePointer(app, message) {
    const cg = this.remoteCg ??= Native.library('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics');
    const point = Native.struct(['f64', 'f64'], new Float64Array([message.x / message.ratio, message.y / message.ratio]).buffer);
    cg.CGWarpMouseCursorPosition(point);
  }
  screenForWindow(pointer) {
    let screen = pointer && !Native.isNull(pointer) ? Native.objc(pointer).ptr.screen() : null;
    if (!screen || Native.isNull(screen)) {
      const objc = Native.library('/usr/lib/libobjc.A.dylib');
      screen = Native.objc(objc.ptr.objc_getClass('NSScreen')).ptr.mainScreen();
    }
    return Native.objc(screen);
  }
  localScreenSize(app) {
    const monitor = this.screenForWindow(app.window), rectangle = [['f64', 'f64'], ['f64', 'f64']];
    const bounds = new Float64Array(monitor.frame.returns(rectangle)());
    const scale = monitor.f64.backingScaleFactor();
    return {width: Math.round(bounds[2] * scale), height: Math.round(bounds[3] * scale), backingScale:scale};
  }
  wallpaperPath() {
    const objc = this.wallpaperObjc ??= Native.library('/usr/lib/libobjc.A.dylib');
    this.wallpaperWorkspace ??= Native.objc(Native.objc(objc.ptr.objc_getClass('NSWorkspace')).ptr.sharedWorkspace());
    this.wallpaperScreen ??= Native.objc(objc.ptr.objc_getClass('NSScreen'));
    const url = this.wallpaperWorkspace.ptr['desktopImageURLForScreen:'](this.wallpaperScreen.ptr.mainScreen());
    return Native.isNull(url) ? '' : Native.objc(Native.objc(url).ptr.path()).str.UTF8String();
  }
}
