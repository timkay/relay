import {RdpGStreamerGraphics} from '../rdp/video/rdp-graphics-gstreamer.js';
import {WorkspaceDesktop} from '../workspaces/workspaces-linux.js';
import {Workspaces} from '../remote/workspaces.js';
import { GtkWebViewAdapter } from '../../../js/nicotine/webview-gtk.js';
import { registerAppIcon } from '../../../js/nicotine/icon-linux.js';
import { GtkRelayWindows } from './windows-gtk.js';
import { configureHevcDecoders } from '../remote/apple/hevc-linux.js';
import { H264Decoders, configureH264Decoder } from '../remote/apple/h264-linux.js';
import { QtAvailability, QtInstallation, QtRemoteAdapter, runQtViewerOwner } from './linux/qt.js';
import { selectEncoding } from '../remote/encoding-options.js';
import { configureGtkRendering } from '../../../js/nicotine/media/webkit-gtk.js';

export class Adapter extends GtkWebViewAdapter {
  get viewerArguments() { return {'qt-viewer-owner': {value:'CONFIGURATION', foreground:true}}; }
  runQtViewerOwner(configuration) { return runQtViewerOwner(configuration); }
  errorParentSurface(app) {
    const viewer = app.activeViewer;
    if (viewer?.windowAdapter instanceof QtRemoteAdapter) return viewer.windowAdapter.native?.surface;
    if (viewer?.window) return Native.library('libgtk-3.so.0').ptr.gtk_widget_get_window(viewer.window);
  }
  runWebView(app) {
    if (app.id === 'relay') {
      app.gtkAccelerationAtStartup = app.relayPreferences?.gtkAcceleration !== false;
      app.gtkNvidiaBypassAtStartup = app.relayPreferences?.gtkNvidiaBypass === true;
      configureGtkRendering(app.gtkAccelerationAtStartup, app.gtkNvidiaBypassAtStartup);
    }
    this.hevcDecoderAvailable = configureHevcDecoders();
    this.h264Decoders = new H264Decoders();
    this.h264Options = this.h264Decoders.options((app.computers || []).map(computer => computer.encodings?.apple).filter(Boolean));
    this.remoteQueue = [];
    this.qtWindows = new Set();
    if (app.id === 'relay') {
      // Remote windows use a distinct X11 class for GNOME keyboard capture.
      // Register that identity with the same bundled icon on every installation.
      registerAppIcon({id: app.id, title: 'Relay Remote', version: app.version}, undefined,
        {desktopId: 'com.thingcontrol.relay.remote', windowClass: 'NicotineRelayRemote'});
      try { app.workspaces = new Workspaces(app, new WorkspaceDesktop(app)); }
      catch (error) { console.log('Workspace control unavailable: ' + error.message); }
      this.qtAvailability = new QtAvailability(app);
      this.qtInstallation = new QtInstallation(app);
      this.h264Options.unshift(this.qtAvailability.option);
      this.nativeRemotePolling = true;
      this.remoteTimerGlib = Native.library('libglib-2.0.so.0');
      this.movingWindows = new Set();
      this.motionCallback = Native.callback.i32(null, app.guarded(() => {
        for (const viewer of this.movingWindows) {
          if (!viewer.closed && viewer.motion) viewer.advanceMotion(Date.now());
          if (viewer.closed || !viewer.motion) this.movingWindows.delete(viewer);
        }
        if (this.movingWindows.size) return 1;
        this.motionTimer = 0;
        return 0;
      }, 0));
      this.remoteTimerCallback = Native.callback.i32(null, app.guarded(() => {
        const now = Date.now();
        this.remoteTick = {started:now,phase:'windows'};
        try {
          this.auxiliary?.sampleSleepingEdges(now);
          app.edgeDwell.tick(now);
          this.pollRemoteWindows(now);
          this.remoteTick.phase = 'workspaces';
          app.workspaces?.tick(now);
          // Clipboard ownership is shared by all viewers. Scan focus once per
          // timer tick, rather than once for every remote window.
          app.clipboardSharing?.poll(now);
          for (const viewer of app.viewers.values()) {
            this.remoteTick.phase = 'viewer'; this.remoteTick.viewer = viewer.computer.id;
            viewer.tick(now);
          }
          this.remoteTick.finished = Date.now(); this.remoteTick.phase = 'idle';
          return 1;
        } catch (error) {
          this.remoteTick.error = error.stack || String(error);
          try { app.writeText(`${app.directory}/native-window-error.json`, JSON.stringify(this.remoteTick) + '\n'); }
          finally { throw error; }
        }
      }, 0));
      this.remoteTimer = this.remoteTimerGlib.g_timeout_add_full(0, 20, this.remoteTimerCallback, null, undefined);
    }
    if (app.id === 'relay-video-replay') this.h264Preference = configureH264Decoder();
    return super.runWebView(app);
  }
  startRemoteMotion(viewer) {
    this.movingWindows.add(viewer);
    if (!this.motionTimer)
      this.motionTimer = this.remoteTimerGlib.g_timeout_add_full(-10, 16, this.motionCallback, null, undefined);
  }
  relayWindows(app) { return this.auxiliary ??= new GtkRelayWindows(app); }
  openCropWindow(crop) { this.relayWindows(crop.parent).openViewer(crop); }
  resizeCropContent(crop, width, height, viewport) {
    if (crop.sourceCrop && crop.windowAdapter instanceof QtRemoteAdapter) {
      return crop.windowAdapter.resizeCropContent(crop,width,height);
    }
    return this.relayWindows(crop.parent).resizeCropContent(crop, width, height, viewport);
  }
  cropContentOrigin(viewer) {
    if (viewer.windowAdapter instanceof QtRemoteAdapter) {
      const frame = viewer.windowAdapter.cropFrame;
      return frame ? {x:frame.x,y:frame.y+40} : null;
    }
    return this.relayWindows(viewer.parent).cropContentOrigin(viewer);
  }
  windowedRemoteMaximized(viewer) {
    if (viewer.windowAdapter instanceof QtRemoteAdapter)
      return viewer.windowedRemote && viewer.windowAdapter.cropMaximized === true;
    return viewer.windowedRemote && viewer.windowAdapter instanceof GtkRelayWindows &&
      Boolean(viewer.windowAdapter.gtk.gtk_window_is_maximized(viewer.window));
  }
  remoteContentWorkArea(viewer) {
    const host = this.relayWindows(viewer.parent), {gdk,gtk} = host;
    const display = gdk.ptr.gdk_display_get_default();
    const qt = viewer.windowAdapter instanceof QtRemoteAdapter;
    let monitor, chromeWidth = 0, chromeHeight = 40;
    if (qt) {
      const frame = viewer.windowAdapter.cropFrame || viewer.state;
      monitor = gdk.ptr.gdk_display_get_monitor_at_point(display,
        Math.round((frame.x || 0)+(frame.width || 1)/2), Math.round((frame.y || 0)+(frame.height || 1)/2));
    } else {
      const surface = gtk.ptr.gtk_widget_get_window(viewer.window);
      monitor = gdk.ptr.gdk_display_get_monitor_at_window(display,surface);
      const frame = new Int32Array(4);
      gdk.void.gdk_window_get_frame_extents(surface,frame.buffer);
      chromeWidth = Math.max(0,frame[2]-gtk.gtk_widget_get_allocated_width(viewer.web));
      chromeHeight += Math.max(0,frame[3]-gtk.gtk_widget_get_allocated_height(viewer.web));
    }
    const area = new Int32Array(4);
    gdk.void.gdk_monitor_get_workarea(monitor,area.buffer);
    return {width:area[2]-chromeWidth,height:area[3]-chromeHeight};
  }
  sourceCropWindow(viewer, active, presentation) { viewer.windowAdapter.sourceCropWindow(viewer,active,presentation); }
  closeSuspendedCrop(viewer, crop) { viewer.windowAdapter.closeSuspendedCrop?.(viewer, crop); }
  finishCropPlacement(viewer) { viewer.windowAdapter.finishCropPlacement?.(viewer); }
  sourceCropMenu(viewer,text) { viewer.windowAdapter.sourceCropMenu?.(viewer,text); }
  updateSourceCropSettings(viewer) { viewer.windowAdapter.updateSourceCropSettings?.(viewer); }
  qtSettings() {
    const option = this.qtAvailability?.option;
    return {available: option?.available === true,
      status: option?.available ? 'Qt WebEngine is installed and available.' : option?.unavailableReason || 'Checking Qt…',
      canInstall: Boolean(!this.qtAvailability?.pending && this.qtInstallation?.supported && this.qtInstallation.terminal &&
        /not installed|missing/.test(option?.unavailableReason || '')),
      command: this.qtInstallation?.command};
  }
  installQt() { this.qtInstallation.launch(); }
  optionalComponents() {
    const qt = this.qtSettings();
    const decoders = (this.h264Options || []).filter(option => option.factory);
    const layerShell = this.auxiliary?.layerShellSupported;
    return [
      {id:'qt',name:'Qt WebEngine',status:qt.available ? 'Available' : qt.status},
      ...decoders.map(option => ({id:option.id,name:option.implementation === 'ffmpeg' ? 'FFmpeg H.264 (GStreamer)'
        : option.implementation === 'openh264' ? 'OpenH264 (GStreamer)' : option.factory + ' (GStreamer H.264)',
        status:option.available ? 'Available' : option.unavailableReason})),
      {id:'hevc',name:'HEVC 4:4:4 (GStreamer)',status:this.hevcDecoderAvailable ? 'Compatible decoder detected' : 'No compatible decoder detected'},
      {id:'quickshell',name:'Quickshell edge strips',status:layerShell === true ? 'Available'
        : layerShell === false ? 'Unavailable on this desktop' : 'Checked when edge strips are needed'},
    ];
  }
  setEdgeStrips(app, edges, sleeping) { this.relayWindows(app).setEdges(edges, sleeping); }
  resampleEdgePointers() {
    for (const strip of this.auxiliary.edgeWindows.values()) {
      if (strip.visible) strip.samplePointer();
    }
  }
  rdpGraphics(computer, deliver, writable) {
    if (computer.rdpSelection?.id === 'JavaScriptFFmpeg') return new RdpGStreamerGraphics(deliver,undefined,writable);
    return null;
  }
  rdpViewers() {
    return {qt:this.qtAvailability?.option.available === true,
      qtReason:this.qtAvailability?.option.unavailableReason,
      ffmpeg:this.h264Decoders?.rdpChoice().available === true};
  }
  openRemoteWindow(viewer) {
    const nativeRdp = viewer.computer.backend === 'rdp' && viewer.computer.encodings?.rdp === 'JavaScript';
    if ((viewer.computer.backend === 'apple' || viewer.computer.rdpSelection?.viewer === 'qt') && this.qtAvailability?.pending) {
      this.remoteQueue.push(viewer);
      return;
    }
    if (viewer.computer.backend === 'apple') viewer.encodingChoice = selectEncoding(viewer.parent.encodingOptions.apple, viewer.computer.encodings?.apple);
    if (viewer.computer.backend === 'apple' && !viewer.encodingChoice) {
      viewer.handleMessage(JSON.stringify({action: 'viewer-error', detail: 'The selected Apple decoder is unavailable.', retryable: false}));
      return;
    }
    const rdpQt = viewer.computer.backend === 'rdp' && viewer.computer.rdpSelection?.viewer === 'qt';
    const rdpVideo = nativeRdp && viewer.computer.rdpSelection?.video === true;
    if (nativeRdp && !rdpVideo) viewer.rdpVideoChoice = {available:false, description:'JavaScript bitmap and Progressive decoding; no H.264'};
    if (rdpQt || viewer.encodingChoice?.viewer === 'qt') {
      viewer.viewerBackend = 'Qt / Chromium';
      if (rdpVideo) viewer.rdpVideoChoice = {available:true, viewer:'qt',
        hardwareAcceleration:'prefer-software',
        description:'Qt WebEngine / Chromium; installed H.264 decoding and Qt presentation'};
      const adapter = new QtRemoteAdapter(this.qtAvailability.program, this.relayWindows(viewer.parent));
      viewer.windowAdapter = adapter;
      this.qtWindows.add(adapter);
      try { adapter.runWebView(viewer); }
      catch (error) { adapter.failed(error.message); }
    } else {
      viewer.viewerBackend = 'GTK / WebKit';
      if (rdpVideo)
        viewer.rdpVideoChoice = {available:this.h264Decoders.rdpChoice().available,nativePlanes:true,
          description:'Installed FFmpeg H.264 decoder through GStreamer; GTK/WebKit displays decoded AVC420/AVC444 planes'};
      viewer.windowAdapter = this.relayWindows(viewer.parent);
      this.h264Decoders.open(viewer, () => viewer.windowAdapter.openViewer(viewer));
    }
  }
  remoteWindowLoaded(viewer) { this.h264Decoders.loaded(viewer); }
  pollRemoteWindows(now) {
    const app = this.qtAvailability?.app;
    if (app?.pendingEdge) {
      const edge = app.pendingEdge;
      app.pendingEdge = null;
      app.activateEdge(edge);
    }
    if (this.qtAvailability?.tick(now)) {
      const app = this.qtAvailability.app;
      if (this.qtAvailability.option.available) {
        try { this.relayWindows(app).x11Display(); }
        catch (error) { this.qtAvailability.finish(error.message); }
      }
      console.log('Relay Qt WebEngine: ' + (this.qtAvailability.option.available ? 'available' : this.qtAvailability.option.unavailableReason));
      if (app.encodingOptions) app.send({encodingOptions: app.encodingOptions});
      app.send({settings: app.settings(), rdpSupport:app.rdpAvailability()});
    }
    if (!this.qtAvailability?.pending) {
      for (const viewer of this.remoteQueue.splice(0)) if (!viewer.closed) this.openRemoteWindow(viewer);
    }
    this.h264Decoders.tick(now);
    for (const adapter of this.qtWindows) {
      adapter.tick(now);
      if (!adapter.pid) this.qtWindows.delete(adapter);
    }
  }
  showRemoteWindow(viewer, visible) { viewer.windowAdapter?.showViewer(viewer, visible); }
  prepareRemoteWindow(viewer) { return viewer.windowAdapter.prepareViewer(viewer); }
  moveRemoteWindow(viewer, frame) { viewer.windowAdapter.moveViewer(viewer, frame); }
  fullscreenRemoteWindow(viewer, active) { viewer.windowAdapter.fullscreenViewer(viewer, active); }
  focusRemoteWindow(viewer) { viewer.windowAdapter.focusViewer(viewer); }
  remoteKeyboardFocused(viewer) { return viewer.windowAdapter.keyboardFocused(viewer); }
  captureRemoteKeyboard(viewer, active) { return viewer.windowAdapter?.captureKeyboard(viewer, active) || false; }
  closeRelayWindows() {
    if (this.motionTimer) { this.remoteTimerGlib.g_source_remove(this.motionTimer); this.motionTimer = 0; }
    if (this.remoteTimer) { this.remoteTimerGlib.g_source_remove(this.remoteTimer); this.remoteTimer = 0; }
    // Start all viewer shutdowns before waiting for any supervisor to reap its children.
    for (const adapter of this.qtWindows || []) adapter.process?.release();
    this.h264Decoders?.close();
    this.qtAvailability?.close();
    for (const adapter of this.qtWindows || []) adapter.close();
    this.auxiliary?.close();
    this.remoteQueue = [];
    for (const settings of this.wallpaperSettings?.values() || []) this.wallpaperObjects.void.g_object_unref(settings);
  }
  remoteOverlay(app, active, message) {
    const gtk = this.remoteGtk ??= Native.library('libgtk-3.so.0');
    if (active) {
      gtk.void.gtk_window_fullscreen(app.window);
      gtk.void.gtk_window_present(app.window);
    } else gtk.void.gtk_window_unfullscreen(app.window);
  }
  remotePointer(app, message) {
    if (app.windowAdapter?.remotePointer) { app.windowAdapter.remotePointer(app, message); return; }
    if (app.nativeWayland) return;
    const x = this.remoteX ??= Native.library('libX11.so.6'), display = x.ptr.XOpenDisplay(null);
    if (!Native.isNull(display)) {
      const originX = new Int32Array(1), originY = new Int32Array(1);
      const gtk = this.remoteGtk ??= Native.library('libgtk-3.so.0');
      gtk.void.gtk_window_get_position(app.window, originX.buffer, originY.buffer);
      x.XWarpPointer(display, 0n, x.u64.XDefaultRootWindow(display), 0, 0, 0, 0, originX[0] + message.x, originY[0] + message.y);
      x.XFlush(display); x.XCloseDisplay(display);
    }
  }
  localScreenSize(app) {
    const gtk = this.remoteGtk ??= Native.library('libgtk-3.so.0');
    const gdk = this.remoteGdk ??= Native.library('libgdk-3.so.0');
    const display = gdk.ptr.gdk_display_get_default();
    const monitor = gdk.ptr.gdk_display_get_monitor_at_window(display, gtk.ptr.gtk_widget_get_window(app.window));
    const bounds = new Int32Array(4); gdk.void.gdk_monitor_get_geometry(monitor, bounds.buffer);
    const scale = gdk.gdk_monitor_get_scale_factor(monitor);
    return {width: bounds[2] * scale, height: bounds[3] * scale};
  }
  wallpaperPath(app) {
    const gio = this.wallpaperGio ??= Native.library('libgio-2.0.so.0');
    const glib = this.wallpaperGlib ??= Native.library('libglib-2.0.so.0');
    const objects = this.wallpaperObjects ??= Native.library('libgobject-2.0.so.0');
    if (!this.wallpaperSettings) {
      this.wallpaperSettings = new Map();
      const source = gio.ptr.g_settings_schema_source_get_default();
      if (!Native.isNull(source)) for (const name of ['org.gnome.desktop.background', 'org.gnome.desktop.interface']) {
        const schema = gio.ptr.g_settings_schema_source_lookup(source, name, 1);
        if (!Native.isNull(schema)) { this.wallpaperSettings.set(name, gio.ptr.g_settings_new(name)); gio.void.g_settings_schema_unref(schema); }
      }
    }
    const read = (name, key) => {
      const settings = this.wallpaperSettings.get(name); if (!settings) return '';
      const text = gio.ptr.g_settings_get_string(settings, key);
      try { return app.libc.str.strncpy(new ArrayBuffer(8192), text, 8191n); }
      finally { glib.void.g_free(text); }
    };
    const dark = read('org.gnome.desktop.interface', 'color-scheme') === 'prefer-dark';
    const uri = read('org.gnome.desktop.background', dark ? 'picture-uri-dark' : 'picture-uri');
    return /^file:\/\/(?:localhost)?\//.test(uri) ? decodeURIComponent(uri.replace(/^file:\/\/(?:localhost)?/, '')) : '';
  }
}
