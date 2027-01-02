import { ErrorWindow, RestartComputerError } from '../../../js/nicotine/error-window.js';
import { PosixWindowProcess } from '../../../js/nicotine/window-process/posix.js';
import { QtWebViewAdapter } from '../../../js/nicotine/webview-qt.js';
import { File } from '../../../js/nicotine/file.js';
import { compareVersions } from '../../../js/nicotine/version.js';
import { Storage } from '../../../js/nicotine/storage.js';
import { QtX11Window } from './qt-x11.js';
import { QtViewerProcess } from './qt-process.js';
import { publishNativeVisibility } from './viewer-visibility.js';

let nextWindow = 0;

// Relay's session adapter uses the framework's Qt launcher, while the main GTK
// loop stays in charge. RemoteWindow continues to own connection and animation.
export class QtRemoteAdapter extends QtWebViewAdapter {
  cropNativeSizeControl = true;
  constructor(program, host) {
    super();
    this.constrainsAspectRatio = true;
    this.program = program;
    this.host = host;
  }
  runWebView(viewer) {
    this.viewer = viewer;
    const app = viewer.parent;
    this.libc = app.libc;
    this.glib = Native.library('libglib-2.0.so.0');
    this.openedAt = Date.now();
    this.cropNative = new QtX11Window(viewer,this.host,viewer.title);
    this.desktopNative = new QtX11Window(viewer,this.host,viewer.title + ' · Desktop');
    this.native = this.desktopNative;
    const bridge = app.network.bridge;
    this.transmit = bridge.windowChannel(viewer.shell?.url || viewer.socketURL, text => {
      if (text.startsWith('nicotine-')) { viewer.handleMessage(text); return; }
      const message = JSON.parse(text);
      const activeShell = viewer.sourceCrop ? 'crop' : 'desktop';
      if (message.action === 'crop-shell-geometry') {
        const crop = viewer.sourceCrop || viewer.suspendedCrop;
        const frame = message.frame;
        if (crop && frame && ['x','y','width','height'].every(key => Number.isFinite(frame[key]))) {
          this.cropFrame = frame;
          if (!crop.initialContent) {
            Object.assign(crop.state,frame);
            crop.recordWindowGeometry([frame.x,frame.y,frame.width,frame.height]);
            crop.save();
          }
        }
        return;
      }
      if (message.shell && message.shell !== activeShell) {
        if (message.action === 'window-close' && message.shell === 'crop') viewer.suspendedCrop?.onClosed();
        return;
      }
      if (message.action === 'window-focus') {
        this.focused = message.active === true;
        viewer.parent.logProtocol(viewer.computer,{event:'window-focus-observed',reason:this.focused ? 'focus-in-event' : 'focus-out-event'});
        if (!this.focused) viewer.setKeyboardCapture(false);
      } else if (message.action === 'window-background-mapped') {
        this.backgroundMapPending = false;
      } else if (message.action === 'window-visibility') {
        // Showing the Qt shell is asynchronous. On remap the window manager
        // may have restored older geometry or missed a pre-map fullscreen request.
        if (message.visible && this.visible && !viewer.nativeVisibility && !viewer.sourceCrop && this.native.xid && this.frame) {
          this.native.move(this.frame, this.scale || 1);
          this.fullscreenViewer(viewer, !!this.fullscreen);
        }
        if (message.shell === 'crop' && (message.visible || message.minimized)) {
          this.cropMinimized = message.minimized;
          if (!this.cropMinimized) this.cropMaximized = message.maximized;
        }
        publishNativeVisibility(viewer,message.visible,true);
      } else if (message.action === 'crop-size-applied') {
        if (message.generation === this.cropLayoutGeneration)
          viewer.sourceCrop?.confirmContentSize(message.width,message.height);
      } else if (message.action === 'window-close') viewer.onClosed();
      else {
        if (message.action === 'viewer-loaded') {
          this.loaded = true; this.removeSource();
          this.window({visibilityPing:true});
        }
        viewer.handleMessage(text);
      }
    }, detail => this.failed(detail));
    viewer.send = value => this.transmit?.(value) ?? false;
    viewer.setTopmost = value => this.native.coverLocalApps(value);
    viewer.minimize = () => this.window({minimize:true});
    viewer.isMinimized = () => this.cropMinimized === true;
    viewer.beginDrag = () => this.window({drag:true});
    viewer.dispose = () => this.dispose();
    const script = new File('./remote/window-channel.js').text();
    const html = viewer.documentHTML.replace('<script>', () => '<script>' + script + '\n');
    const url = bridge.pageURL(viewer.shell?.url || viewer.socketURL, html);
    const source = new File('./windows/viewer-qt.qml').text()
      .replace('/* relay:title */ "Relay remote"', () => JSON.stringify(viewer.title))
      .replace('/* relay:url */ "about:blank"', () => JSON.stringify(url));
    this.path = `${app.directory}/viewer-${this.libc.getpid()}-${++nextWindow}.qml`;
    try {
      new Storage().writeText(this.path, source);
      this.pid = this.spawnLoggedView(app);
    } catch (error) { this.removeSource(); throw error; }
  }
  spawnLoggedView(app) {
    this.process = new QtViewerProcess(this.program, this.path, app.version, exit => {
      const viewer = this.viewer;
      app.logProtocol(viewer.computer, {event: 'qt-viewer-exit-error',
        encoding: viewer.encodingChoice?.id, reason: JSON.stringify({...exit,
          lifetimeMs: Date.now() - this.openedAt, loaded: !!this.loaded, visible: !!this.visible,
          fullscreen: !!this.fullscreen, cropped: !!viewer.sourceCrop, controlError: this.controlError})});
    }, app.directory + '/qt-viewer.log', app.relayPreferences.qtAcceleration === true);
    return this.process.pid;
  }
  toggleMaximize() { this.window({maximize:true}); }
  window(value) { return this.transmit?.({window: value}); }
  sourceCropWindow(viewer,active,presentation) {
    this.pendingCropWindow = null;
    this.cropLayoutGeneration = (this.cropLayoutGeneration || 0) + 1;
    const preserve = !active && viewer.suspendedCrop === viewer.sourceCrop && !viewer.sourceCrop.record.windowed;
    const resume = active && this.retainedCrop === viewer.sourceCrop;
    // Only the active shell receives native movement, focus, or fullscreen.
    const native = active ? this.cropNative : this.desktopNative;
    if (this.native !== native) this.native.capture(false);
    this.native = native;
    this.fullscreen = false;
    if (preserve) this.retainedCrop = viewer.sourceCrop;
    if (resume) {
      const frame = this.cropFrame || viewer.state;
      viewer.sourceCrop.initialContent = {width:frame.width,height:Math.max(1,frame.height-40)};
      viewer.sourceCrop.initialResizeRequested = true;
    }
    if (active && !viewer.sourceCrop.initialContent) {
      // Saved Qt geometry includes the custom 40-pixel header.
      viewer.sourceCrop.initialContent = {width:viewer.state.width, height:Math.max(1,viewer.state.height-40)};
    }
    if (!resume) this.fullscreenViewer(viewer,false);
    this.frame=null;
    if (!resume) this.native.type(active);
    if (active && !resume) this.native.backgroundMap();
    const backgroundMap = active && !this.visible && !this.native.xid && !presentation?.minimized;
    if (backgroundMap) this.backgroundMapPending = true;
    if (!resume) this.native.coverLocalApps(active && viewer.state.top);
    const position = active && viewer.sourceCrop.initialPosition;
    const command = {sourceCrop:active,presentation,preserveCrop:preserve,cropBackground:viewer.parent.themeBackground,cropSizeQuery:resume,cropLayoutGeneration:this.cropLayoutGeneration,
      aspectRatio:active ? viewer.sourceCrop.aspectRatio : 0,windowed:active && !!viewer.sourceCrop.record.windowed,
      settings:active ? viewer.sourceCrop.settings() : null,
      frame:active && !resume ? {x:position ? position.x : viewer.state.x ?? viewer.bounds.x,
        y:position ? position.y - 40 : viewer.state.y ?? viewer.bounds.y,
        width:viewer.sourceCrop.initialContent?.width ?? viewer.state.width,
        height:viewer.sourceCrop.initialContent ? viewer.sourceCrop.initialContent.height+40 : viewer.state.height} : undefined,
      visible:active,backgroundMap:!resume && backgroundMap};
    // Fullscreen removal is acknowledged by the window manager asynchronously.
    // Applying the crop frame first lets its saved fullscreen geometry win later.
    if (active && this.native.isFullscreen()) this.pendingCropWindow = {crop:viewer.sourceCrop,command};
    else this.applyCropWindow(viewer.sourceCrop,command);
    this.visible=active;
    if (active || !preserve) this.retainedCrop = null;
  }
  closeSuspendedCrop(viewer,crop) {
    if (this.retainedCrop !== crop) return;
    this.window({closeCrop:true});
    this.retainedCrop = null;
    this.cropFrame = null;
  }
  applyCropWindow(crop, command) {
    this.window(command);
    if (command.sourceCrop && crop?.initialPosition) {
      crop.state.x = command.frame.x; crop.state.y = command.frame.y;
      crop.initialPosition = null;
    }
  }
  resizeCropContent(viewer,width,height) {
    this.cropLayoutGeneration = (this.cropLayoutGeneration || 0) + 1;
    const command = {cropLayoutGeneration:this.cropLayoutGeneration,
      aspectRatio:viewer.sourceCrop?.aspectRatio || viewer.aspectRatio || 0,
      contentSize:{width:Math.round(width),height:Math.round(height)}};
    // A browser viewport can arrive while fullscreen removal is pending.
    // Apply its size with the crop transition, not ahead of the WM acknowledgment.
    if (this.pendingCropWindow?.crop === viewer.sourceCrop)
      Object.assign(this.pendingCropWindow.command,command);
    else this.window(command);
  }
  cropContentReady() { this.window({redraw:true}); }
  updateSourceCropSettings(viewer) { this.window({settings:viewer.sourceCrop.settings()}); }
  prepareViewer(viewer) {
    viewer.supportsWindowSliding = true;
    const host = this.host;
    const display = host.gdk.ptr.gdk_display_get_default();
    const monitor = host.gdk.ptr.gdk_display_get_monitor_at_window(display, host.gtk.ptr.gtk_widget_get_window(viewer.parent.window));
    const bounds = new Int32Array(4);
    host.gdk.void.gdk_monitor_get_geometry(monitor, bounds.buffer);
    this.scale = host.gdk.gdk_monitor_get_scale_factor(monitor);
    viewer.windowScale = this.scale;
    // A wake cover maps directly at monitor size. Leaving fullscreen here
    // queues a compositor restore of the old slide position during remap.
    if (!viewer.wakePresented) this.fullscreenViewer(viewer, false);
    return {x: bounds[0], y: bounds[1], width: bounds[2], height: bounds[3]};
  }
  showViewer(viewer, visible) {
    if (!visible && viewer.sourceCrop && viewer.suspendedCrop === viewer.sourceCrop && !viewer.sourceCrop.record.windowed) return;
    this.visible = visible;
    this.checkWakeFullscreenAt = visible && viewer.wakePresented ? 0 : null;
    if (visible && viewer.sourceCrop) this.native.backgroundMap();
    if (visible && !viewer.sourceCrop && !viewer.workspaceMode && this.native.xid)
      this.native.mapDesktop(viewer.wakePresented);
    const firstWakeFrame = visible && viewer.wakePresented && !this.native.xid ? this.frame : undefined;
    this.window({visible, frame:firstWakeFrame, opaque: !visible || (!!this.native.xid && !viewer.workspaceMode)});
    if (!visible) viewer.setKeyboardCapture(false);
  }
  moveViewer(viewer, frame) {
    this.frame = frame;
    this.native.move(frame, this.scale || 1);
  }
  fullscreenViewer(viewer, active) {
    this.fullscreen = active;
    this.native.type(active);
    this.native.fullscreen(active && !viewer.partialDesktop);
    this.native.coverLocalApps(active && viewer.coverLocalApps);
  }
  focusViewer() { this.native.focus(); this.window({focus: true}); }
  keyboardFocused() { return this.native.focused(); }
  captureKeyboard(viewer, active) { return this.native?.capture(active) || false; }
  remotePointer(viewer, message) { this.native.pointer(message, this.frame, this.scale || 1); }
  // A compositor can configure the shell again after its first correct map.
  // Recheck on that event without polling a correctly placed window.
  wakePlacementChanged = () => {
    if (this.visible && this.viewer.wakePresented) this.checkWakeFullscreenAt ??= 0;
  };
  tick(now) {
    if (!this.pid) return;
    if (this.process.poll()) {
      this.pid = 0;
      this.transmit = null;
      this.removeSource();
      this.cropNative.close(); this.desktopNative.close();
      if (!this.disposed) this.failed('Qt WebEngine exited before the viewer closed');
      return;
    }
    if (this.disposed) {
      return;
    }
    if (this.pendingCropWindow && !this.native.isFullscreen()) {
      const pending = this.pendingCropWindow;
      this.pendingCropWindow = null;
      if (this.viewer.sourceCrop === pending.crop) this.applyCropWindow(pending.crop,pending.command);
    }
    if (!this.loaded && now - this.openedAt > 15000) {
      this.failed('Qt WebEngine startup timed out');
      return;
    }
    if (this.visible && !this.backgroundMapPending && !this.native.xid && this.process.viewerPid && this.native.attach(this.process.viewerPid,
      this.native === this.desktopNative ? this.wakePlacementChanged : undefined)) {
      this.native.type(!!this.fullscreen || !!this.viewer.sourceCrop);
      if (this.frame) this.native.move(this.frame, this.scale || 1);
      this.native.fullscreen(!!this.fullscreen && !this.viewer.partialDesktop);
      this.native.coverLocalApps(this.viewer.sourceCrop ? this.viewer.state.top :
        !!this.fullscreen && this.viewer.coverLocalApps);
      if (!this.viewer.workspaceMode) this.window({opaque: true});
    }
    // Qt can announce visibility before Mutter manages the remapped X window.
    // Confirm fullscreen on the managed window before retiring the wake request.
    if (this.checkWakeFullscreenAt != null && now >= this.checkWakeFullscreenAt) {
      if (!this.viewer.wakePresented || !this.visible) this.checkWakeFullscreenAt = null;
      else {
        this.checkWakeFullscreenAt = now + 200;
        if (this.native.xid && this.native.property(this.native.xid, 'WM_STATE', 2)[0] === 1n) {
          const matches = this.native.matchesFrame(this.frame, this.scale || 1);
          if (!matches) this.native.move(this.frame, this.scale || 1);
          if (!this.native.isFullscreen()) this.fullscreenViewer(this.viewer, true);
          else if (matches) this.checkWakeFullscreenAt = null;
        }
      }
    }
  }
  startupError(detail) {
    // Inspect the loaded kernel module and the installed EGL library only on failure.
    const system = new PosixWindowProcess('libc.so.6', 19);
    let kernel;
    try { kernel = system.readText('/sys/module/nvidia/version').trim(); }
    catch (_) { return Error(detail); }
    const storage = new Storage();
    for (const directory of ['/usr/lib/x86_64-linux-gnu','/usr/lib/aarch64-linux-gnu','/usr/lib64','/usr/lib']) {
      let path;
      try { path = storage.realpath(directory + '/libEGL_nvidia.so.0'); }
      catch (_) { continue; }
      const version = path.match(/libEGL_nvidia\.so\.([0-9.]+)$/)?.[1];
      if (version && kernel && version !== kernel) {
        const computer = this.viewer.parent.localDesktop.name || 'this computer';
        const upgraded = compareVersions(version, kernel) > 0;
        const change = upgraded ? 'was upgraded to' : 'is installed at version';
        return new RestartComputerError(`The NVIDIA driver ${change} ${version}, but the kernel is still running ${kernel}. Restart ${computer} to fix this.`);
      }
    }
    return Error(detail);
  }
  failed(detail) {
    if (this.disposed || this.failedOnce || this.viewer.closed) return;
    this.failedOnce = true;
    this.controlError = String(detail).slice(0, 240);
    try {
      const {parent, computer} = this.viewer;
      if (!this.viewer.established || parent.pendingWake.has(computer.id)) {
        // The page can report loaded before Chromium finishes GPU initialization.
        const error = this.startupError(detail);
        detail = error.message;
        if (parent.wakeWindowFailed(computer.id, error, this.viewer.password)) return;
        if (error instanceof RestartComputerError && this.viewer.manualConnect) {
          this.viewer.handleMessage(JSON.stringify({action:'viewer-error', detail, retryable:false}));
          new ErrorWindow(parent.adapter, parent.title, error).show(parent);
          return;
        }
        if (this.viewer.standby && parent.viewers.get(computer.id) === this.viewer) {
          // Keep the sleeping tile, but never reuse a viewer whose process has exited.
          parent.closeViewer(computer.id, false);
          return;
        }
      }
      if (this.viewer.encodingChoice)
        this.viewer.handleMessage(JSON.stringify({action: 'video-fallback', choice: this.viewer.encodingChoice.id, detail}));
      this.viewer.handleMessage(JSON.stringify({action: 'viewer-error', detail, retryable: true}));
    } finally { this.dispose(); }
  }
  removeSource() {
    if (this.path) { this.libc.unlink(this.path); this.path = null; }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.transmit = null;
    try {
      this.viewer.setKeyboardCapture(false);
      this.cropNative?.close(); this.desktopNative?.close();
    }
    finally {
      // The supervisor's lifetime pipe owns shutdown. A second WebSocket
      // close command races an already-exiting child and adds no ownership.
      this.process?.release();
      this.removeSource();
    }
  }
  close() {
    try { this.dispose(); }
    finally { this.process?.close(); this.pid = 0; }
  }
}
