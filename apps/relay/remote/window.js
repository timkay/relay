import { clipboardImageScripts } from '../../../js/nicotine/clipboard/webview.js';
import { appHeaderBarDocument } from '../../../js/nicotine/app-header/header.js';
import { audioChannel, rdpAudioChannel } from './audio-channel.js';
import { vncAuthScripts } from './vnc-auth/scripts.js';
import { selectEncoding } from './encoding-options.js';
import { WebViewWindow } from '../../../js/nicotine/webview-window.js';
import { File } from '../../../js/nicotine/file.js';
import { Storage } from '../../../js/nicotine/storage.js';
import { Adapter } from '../windows/desktop.js';
import { appleScripts } from './apple/scripts.js';
import './sizing.js';

let nextViewer = 100;

// Each remote owns a native WebView host and runs its protocol parser there.
// The Relay layout window owns the sockets and relationships between computers.
export class RemoteWindow extends WebViewWindow {
  constructor(parent, computer, password, standby = false) {
    const adapter = new Adapter();
    const shell = computer.backend === 'apple' ? parent.network.viewerShell() : null;
    const socketURL = standby ? null : parent.network.viewerURL(computer, password);
    adapter.nextWindow = ++nextViewer;
    super({adapter, id: 'relay', identifier: 'com.thingcontrol.relay', title: 'Relay · ' + computer.name,
      url: parent.network.bridge.origin + '/', page: () => {}, documentHTML: '',
      decorated: false, cornerRadius: 0, chrome: 'custom', reload: false, profile: true, parent});
    this.nativeWindowControlsInitiallyHidden = true;
    this.nativeWindowControlBarHeight = 40;
    const fitFrame = this.fitVideoFrame;
    this.fitVideoFrame = (width,height,previousWidth,previousHeight,extraWidth,extraHeight,ratio) => {
      // Native WM_SIZING/AppKit resize callbacks see the whole WebView, including
      // our HTML bar. Constrain the remote content, not that combined rectangle.
      const scale = nicotine.platform === 'windows' ? this.sourceCrop?.pixelRatio || 1 : 1;
      const bar = this.windowedRemote ? 40 * scale : 0;
      return fitFrame(width,height,previousWidth,previousHeight,extraWidth,extraHeight + bar,ratio);
    };
    this.supportsWindowSliding = false;
    // Connections authenticate and retry in the background. Native windows
    // become visible and focused only when the user enters the remote desktop.
    this.activateOnOpen = false;
    this.visibleOnOpen = false;
    this.parent = parent; this.computer = computer; this.password = password;
    this.viewerBackend = {macos:'WKWebView / WebKit', windows:'WebView2 / Chromium',
      android:'Android WebView / Chromium', ios:'WKWebView / WebKit'}[nicotine.platform] || '';
    if (computer.backend === 'rdp')
      this.rdpImplementation = computer.encodings?.rdp === 'JavaScript' ? 'JavaScript' : 'FreeRDP';
    this.layoutState = {};
    if (computer.backend === 'apple') {
      this.encodingChoice = selectEncoding(parent.encodingOptions.apple, computer.encodings?.apple);
      if (!this.encodingChoice) throw Object.assign(Error('The selected Apple decoder is unavailable.'), {retryable: false});
    }
    this.pendingInput = [];
    this.shell = shell;
    this.standby = standby;
    this.socketURL = socketURL;
    if (!standby) this.openAudio();
    this.sessionMode = true;
    this.onClosed = () => {
      if (this.wakePresented) parent.cancelWake(this);
      else if (this.sourceCrop) this.sourceCrop.onClosed();
      else parent.closeViewer(computer.id);
    };
    this.quitSession = () => parent.quit();
    this.sessionTick = () => {};
    this.libc = parent.libc; this.kernel = parent.kernel; this.windows = parent.windows;
    this.configRoot = parent.configRoot; this.directory = parent.directory; this.login = parent.login;
    this.state.width = 640; this.state.height = 360;
    this.documentHTML = appHeaderBarDocument(new File('./remote/viewer.html').text(), this.title, {windowControls:'full'})
      .replace('<header data-nicotine-toolbar', '<header id="window-toolbar" hidden data-nicotine-toolbar').replace('/* relay:viewer */', () =>
      clipboardImageScripts() + '\n' +
      new File('./remote/write-flow.js').text() + '\n' +
      ['../rdp/javascript/bitmap-codec.js', '../rdp/javascript/progressive-codec.js', 'diagnostics.js', 'edge-dwell.js', 'displays.js','sizing.js', 'des.js', 'zrle.js', 'overlay-stack.js', 'key-overlay.js', 'clipboard-overlay.js', 'clipboard-transfer.js', 'clipboard-packets.js', 'rdp-chroma.js', 'rfb.js', ...vncAuthScripts.map(name => 'vnc-auth/' + name), ...appleScripts.map(name => 'apple/' + name), 'rdp-video.js', 'preview.js', 'keyboard.js', 'identity.js', 'desktop.js', 'crops.js', 'crop-stream.js', 'viewer.js'].map(name => new File('./remote/' + name).text()).join('\n'));
    this.browserProfile.prepare(this);
  }
  requestClose() { this.onClosed(); }
  save() {
    if (this.sourceCrop && this.state === this.sourceCrop.state && !this.sourceCrop.initialContent)
      this.sourceCrop.save();
  }
  recordWindowGeometry(frame) {
    if (this.sourceCrop && this.state === this.sourceCrop.state && !this.sourceCrop.initialContent)
      this.sourceCrop.recordWindowGeometry(frame);
  }
  closeWindowGeometry() {}
  placeWindow(frame) { return frame; }
  open() { this.parent.adapter.openRemoteWindow(this); }
  send(value) { this.evaluate?.(`window.relayViewerReceive(${JSON.stringify(value)});`); }
  enterSourceCrop(crop,presentation) {
    if (!this.bounds) this.bounds = this.parent.adapter.prepareRemoteWindow(this);
    this.keyboardWanted = false; this.setKeyboardCapture(false); this.motion = null;
    this.desktopState = this.state;
    this.sourceCrop = crop; this.state = crop.state;
    this.windowedRemote = crop.record.windowed === true;
    this.parent.lifecycle?.refresh();
    // Reusing the decoder means its first resize reports still describe the
    // desktop. Restore the last crop content size before accepting resizes.
    if (crop.contentSize) crop.initialContent = {...crop.contentSize};
    crop.initialResizeRequested = false;
    this.aspectRatio = crop.aspectRatio; this.decorated = !this.windowedRemote;
    this.remoteActive = true;
    this.parent.lifecycle?.refresh(); this.frame = null;
    crop.setWindowBackend(nicotine.platform === 'linux' ? (this.nativeWayland ? 'GdkWaylandDisplay' : 'GdkX11Display') : nicotine.platform);
    crop.send = value => this.send({cropSettings:value.settings});
    this.parent.adapter.sourceCropWindow(this, true, presentation);
    this.send({sourceCrop:{bounds:crop.record.bounds, settings:crop.settings(),windowed:crop.record.windowed === true,customHeader:this.windowedRemote}});
    if (this.parent.activeViewer === this) this.parent.activeViewer = null;
    this.parent.refreshEdgeStrips();
  }
  leaveSourceCrop() {
    if (!this.sourceCrop) return;
    // Native hide/reparent/style changes can synchronously report geometry.
    // Detach the saved window state first: edge geometry is transient, while
    // sourceCrop remains available to adapters that retain a separate shell.
    this.state = this.desktopState;
    this.desktopState = null;
    this.parent.adapter.showRemoteWindow(this, false);
    this.parent.lifecycle?.refresh();
    this.parent.adapter.sourceCropWindow(this, false);
    // Switch the native host before uncropping the page. A retained crop shell
    // must not briefly paint the whole desktop while the view is still in it.
    this.send({sourceCrop:false});
    this.sourceCrop = null; this.windowedRemote = false;
    this.parent.lifecycle?.refresh();
    this.decorated = false; this.aspectRatio = null;
    this.contentSize = null; this.nativeAspectRatio = null;
    this.remoteActive = false; this.frame = null;
  }
  desktopBounds(monitor) {
    if (this.workspaceMode || !this.supportsWindowSliding || !this.size) return monitor;
      const region = this.tile?.connectionId ? this.tile.resolution : this.size;
      const scale = globalThis.RelaySizing.scale(this.tile || this.computer, region, monitor, this.windowScale || 1);
      const width = Math.round(region.width * scale), height = Math.round(region.height * scale);
      const bounds = {width,height,
        x:monitor.x + (this.entry === 'left' ? 0 : this.entry === 'right' ? monitor.width-width : Math.round((monitor.width-width)/2)),
        y:monitor.y + (this.entry === 'top' ? 0 : this.entry === 'bottom' ? monitor.height-height : Math.round((monitor.height-height)/2))};
      this.partialDesktop = width < monitor.width || height < monitor.height;
      return bounds;
  }
  initializeTransport() {
    const parent = this.parent;
    const attempted = this.computer.backend === 'rdp'
      ? this.rdpImplementation === 'JavaScript' ? 'Native RDP' : 'RDP · ' + this.rdpImplementation
      : this.encodingChoice?.encoding || this.computer.encodings?.vnc || 'ZRLE';
    let captureVideo, requestPath;
    if (this.computer.backend === 'apple') {
      for (const [name, codec] of [['video', 'H.264'], ['hevc', 'HEVC']]) {
        const path = `${parent.directory}/${name}-capture-once`;
        if (parent.readText(path).trim() !== this.computer.id) continue;
        captureVideo = codec; requestPath = path;
        this.capturePath = `${parent.directory}/${name}-capture.json`;
        break;
      }
    }
    if (captureVideo) {
      new Storage().writeText(requestPath, '');
      this.captureText = '';
    }
    parent.logProtocol(this.computer, {event: 'decoder-selection', encoding: attempted,
      reason: this.encodingChoice?.description || this.rdpVideoChoice?.description});
    parent.notify({remoteViewerProtocol: {id: this.computer.id,
      encoding: attempted, implementation: this.encodingChoice?.description || this.rdpVideoChoice?.description,
      viewerBackend: this.viewerBackend,
      rdpImplementation: this.rdpImplementation, pending: true}});
    const waking = parent.pendingWake.has(this.computer.id);
    if (waking && !this.wakePresented) this.presentWake();
    let displaySize;
    if (this.computer.backend === 'apple') {
      if (!this.wakePresented) this.bounds = parent.adapter.prepareRemoteWindow(this);
      displaySize = {width:this.bounds.width, height:this.bounds.height,
        scale:this.windowScale || (nicotine.platform === 'windows' ? 1 : null)};
    }
    this.send({init: {waking, computer: this.computer, password: this.computer.backend === 'rdp' ? '' : this.password, socketURL: this.socketURL, audioURL: this.audioURL,
      displaySize, detached:!globalThis.RelayDisplays.attached(parent.tiles()).has(this.tile?.id || this.computer.id),
      nativeInputSync: nicotine.platform === 'windows',
      captureVideo, encodingChoice: this.encodingChoice, rdpVideoChoice:this.rdpVideoChoice,
      keepRemoteAwake: parent.relayPreferences.keepRemoteAwake,
      keepAwakeMinutes: parent.relayPreferences.keepAwakeMinutes,
      localPointerDot: parent.relayPreferences.localPointerDot,
      shareClipboard: parent.relayPreferences.shareClipboard,
      showClipboard: parent.relayPreferences.showClipboard,
      showSentKeys: parent.relayPreferences.showSentKeys,
      showAudioBuffer: parent.relayPreferences.showAudioBuffer,
      showEncoding: parent.relayPreferences.showEncoding,
      performanceLogging: parent.relayPreferences.performanceLogging,
      gtkAcceleratedRendering: nicotine.platform === 'linux' && parent.gtkAccelerationAtStartup === true}});
    // Retain in memory for this session, just as the layout page does. A
    // replacement layout page can reconnect without persisting credentials.
    parent.updateViewerLayouts();
  }
  park(retainControl = false) {
    this.standby = true;
    this.hide();
    this.resumeMediaPending = false;
    this.controlFailed = false;
    this.controlParked = retainControl && !!this.socketURL;
    if (this.controlParked) this.send({parkMedia:true});
    else this.releaseControl();
    this.workspaceMode = false;
    this.workspacePlaced = this.workspaceWindow = this.workspaceTile = null;
    this.restoreCropOnLeave = false;
    this.size = null;
    this.layoutState = {};
    this.wakePresented = this.wakeCancelled = false;
    this.wakeFailure = null;
    this.pendingInput = [];
    this.decoderReadyAt = null;
    this.nextSleepCheck = 0;
  }
  resumeMedia() {
    this.standby = this.controlParked = false;
    this.resumeMediaPending = true;
    this.send({resumeMedia:true});
  }
  releaseControl(preserveWake = false) {
    this.controlParked = this.resumeMediaPending = false;
    this.send({sleep:true,preserveWake});
    this.established = false;
    this.audioChannel?.close();
    this.audioChannel = this.audioURL = this.audioTiming = null;
    this.parent.network.bridge.close(this.computer.id);
    this.parent.network.close(this.computer.id);
    this.socketURL = null;
  }
  openAudio() {
    const {computer, parent} = this;
    if (computer.audio === false) return;
    if (this.rdpImplementation === 'JavaScript') this.audioChannel = rdpAudioChannel(parent.network.bridge);
    else if (computer.backend === 'apple') {
      this.audioTiming = new globalThis.RelayAudioTiming();
      this.audioChannel = audioChannel(parent.network.bridge, event => parent.logProtocol(computer, event));
    }
    this.audioURL = this.audioChannel?.url;
  }
  reconnect(computer, password) {
    this.computer = computer;
    this.password = password;
    this.socketURL = this.parent.network.viewerURL(computer, password);
    this.openAudio();
    this.standby = false;
    if (this.pageReady) this.initializeTransport();
  }
  get coverLocalApps() {
    return this.wakePresented || this.parent.relayPreferences.showLocalApps === false;
  }
  presentWake() {
    if (this.wakePresented) return;
    this.wakePresented = true;
    this.partialDesktop = false;
    const adapter = this.parent.adapter;
    this.motion = null;
    this.bounds = adapter.prepareRemoteWindow(this);
    this.frame = this.bounds;
    const request = this.parent.pendingWake.get(this.computer.id);
    const tileId = request?.id || this.computer.id;
    const wakePreview = this.parent.previews?.[tileId] || '';
    this.send({wakeStatus:'Waking ' + this.computer.name + '…', wakeEntry:request?.edge, wakePreview});
    adapter.moveRemoteWindow(this, this.bounds);
    adapter.showRemoteWindow(this, true);
    adapter.fullscreenRemoteWindow(this, true);
    adapter.focusRemoteWindow(this);
  }
  showWakeFailure(detail) {
    this.wakeFailure = String(detail || 'The remote computer could not be reached.');
    this.send({wakeStatus:this.wakeFailure,wakeFailed:true});
  }
  show(edge, inPlace = false) {
    if (this.sourceCrop) {
      this.sourceCrop.save();
      this.suspendedCrop = this.sourceCrop;
      this.leaveSourceCrop();
    }
    this.keyboardWanted = false;
    this.setKeyboardCapture(false);
    this.motion = null;
    this.parent.logProtocol(this.computer, {event:'window-show-request',edge});
    this.entry = edge;
    this.partialDesktop = false;
    const previousBounds = this.bounds;
    // presentWake already positioned and mapped this monitor-sized window.
    // Preparing it again can unfullscreen it before any pixels are revealed.
    const monitor = inPlace ? this.bounds : this.parent.adapter.prepareRemoteWindow(this);
    this.monitorBounds = monitor;
    if (['apple','rdp'].includes(this.computer.backend)) {
      this.send({displaySize:{width:monitor.width,height:monitor.height,
        scale:this.windowScale || (nicotine.platform === 'windows' ? 1 : null)}});
    }
    this.bounds = this.desktopBounds(monitor);
    const offsets = {left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1]};
    const [dx, dy] = offsets[edge] || offsets.right;
    this.offscreen = {...this.bounds, x: this.bounds.x + dx * this.bounds.width, y: this.bounds.y + dy * this.bounds.height};
    if (edge === 'left') this.offscreen.x = monitor.x - this.bounds.width;
    if (edge === 'right') this.offscreen.x = monitor.x + monitor.width;
    if (edge === 'top') this.offscreen.y = monitor.y - this.bounds.height;
    if (edge === 'bottom') this.offscreen.y = monitor.y + monitor.height;
    this.frame = inPlace ? this.bounds : this.offscreen;
    this.remoteActive = true;
    this.parent.lifecycle?.refresh();
    if (inPlace) {
      if (this.partialDesktop) this.parent.adapter.moveRemoteWindow(this, this.bounds);
      // Drop the connecting screen's topmost level using the live viewer preference.
      this.parent.adapter.fullscreenRemoteWindow(this, true);
      this.send({show:{edge,tile:this.tile,inPlace:true,viewportReady:!this.partialDesktop}});
      return;
    }
    if (this.workspaceMode) {
      this.frame = this.bounds;
      this.parent.adapter.moveRemoteWindow(this, this.bounds);
      this.parent.adapter.fullscreenRemoteWindow(this, true);
    } else if (this.supportsWindowSliding) this.parent.adapter.moveRemoteWindow(this, this.offscreen);
    else this.parent.adapter.fullscreenRemoteWindow(this, true);
    this.parent.adapter.showRemoteWindow(this, true);
    const sameSize = previousBounds?.width === this.bounds.width && previousBounds?.height === this.bounds.height;
    // The native window already has its start and end rectangles. Its movement
    // must not wait for the page to resize, decode a keyframe, or repaint.
    const nativeSlide = this.supportsWindowSliding && !this.workspaceMode;
    this.send({show:{edge, tile:this.tile, nativeSlide, viewportReady:this.fixedViewport === true && sameSize}});
    if (nativeSlide) this.slide(true);
  }
  slide(entering, immediate = false) {
    this.parent.logProtocol(this.computer, {event:'window-slide-start',reason:entering ? 'enter' : 'leave'});
    this.keyboardWanted = false;
    this.setKeyboardCapture(false);
    if (this.supportsWindowSliding) this.parent.adapter.fullscreenRemoteWindow(this, false);
    this.motion = {from: this.frame || this.offscreen, to: entering ? this.bounds : this.offscreen,
      steps:0, maxGap:0,
      start: Date.now(), duration: immediate || !this.supportsWindowSliding ? 0 : entering ? 320 : 250, entering};
    if (this.motion.duration && this.parent.adapter.startRemoteMotion) this.parent.adapter.startRemoteMotion(this);
    else this.advanceMotion(Date.now());
  }
  tick(now) {
    if (this.closed) return;
    if (this.wakeCancelled) {
      this.parent.cancelWake(this);
      return;
    }
    const wakeRequest = this.wakePresented && this.parent.pendingWake.get(this.computer.id);
    if (wakeRequest && !this.wakeFailure) {
      if (now >= wakeRequest.deadline) {
        this.showWakeFailure(wakeRequest.lastError || 'Timed out waiting for ' + this.computer.name + ' to wake.');
        this.releaseControl(true);
        this.standby = true;
        return;
      }
      if (wakeRequest.retryAt && now >= wakeRequest.retryAt) {
        delete wakeRequest.retryAt;
        this.releaseControl(true);
        this.standby = true;
        this.parent.send({wakeRemote:{id:this.computer.id,password:this.password,retry:true}});
        return;
      }
    }
    if (this.controlFailed) {
      this.controlFailed = false;
      const retry = this.resumeMediaPending;
      this.releaseControl(retry && this.wakePresented);
      if (retry) {
        this.standby = true;
        this.parent.send({wakeRemote:{id:this.computer.id,password:this.password,retry:true}});
      }
    }
    if (this.standby) return;
    if (this.sleepRequested) {
      // Dispose on the host timer after the native WebView callback returns.
      this.sleepRequested = false;
      this.parent.sleepViewer(this);
      if (this.closed || this.standby) return;
    }
    if (this.size && this.computer.backend === 'apple' && this.size.name !== 'Relay Remote' &&
        this.parent.relayPreferences.keepRemoteAwake && this.parent.relayPreferences.keepAwakeMinutes > 0 &&
        now >= (this.nextSleepCheck || 0)) {
      this.nextSleepCheck = now + 15000;
      const activity = this.parent.awakeHistory.activity.get(this.computer.id);
      if (activity && now - activity >= this.parent.relayPreferences.keepAwakeMinutes * 60000)
        this.send({checkIdleSleep:true}); // Hidden WebViews can throttle their own timers.
    }
    if (this.audioTiming) {
      this.audioTiming.gap('nativeWindowTickGap');
      const summary = this.audioTiming.take();
      if (summary) this.parent.logProtocol(this.computer,
        {event: 'apple-audio-host-timing', reason: JSON.stringify(summary)});
    }
    if (this.keyboardEscape) {
      this.keyboardEscape = false;
      if (this.sourceCrop) { this.sourceCrop.onClosed(); return; }
      if (this.workspaceMode) { this.parent.workspaces.shortcut(this, 1); return; }
      this.slide(false, true);
      return;
    }
    if (this.pendingWorkspaceShortcut) {
      const action = this.pendingWorkspaceShortcut;
      this.pendingWorkspaceShortcut = null;
      this.setKeyboardCapture(false);
      if (action.direction) this.parent.workspaces.step(this, action.direction);
      else this.parent.workspaces.shortcut(this, action.number);
      return;
    }
    if (this.keyboardWanted && this.remoteActive && !this.motion) {
      const focused = this.parent.adapter.remoteKeyboardFocused(this);
      if (focused !== this.keyboardFocused || (focused && !this.keyboardCaptured && now >= (this.keyboardRetryAt || 0))) {
        this.keyboardFocused = focused;
        this.setKeyboardCapture(focused);
      }
    }
    if (this.pendingInput.length) {
      const input = this.pendingInput;
      this.pendingInput = [];
      this.send({input});
    }
    if (this.motion && !this.parent.adapter.startRemoteMotion) this.advanceMotion(Date.now());
  }
  advanceMotion(now) {
    const motion = this.motion;
    if (!motion) return;
    const progress = motion.duration ? Math.max(0, Math.min(1, (now - motion.start) / motion.duration)) : 1;
    motion.steps++;
    motion.maxGap = Math.max(motion.maxGap, now - (motion.lastStep ?? motion.start));
    motion.lastStep = now;
    const eased = progress * progress * (3 - 2 * progress);
    const frame = {...motion.to,
      x: Math.round(motion.from.x + (motion.to.x - motion.from.x) * eased),
      y: Math.round(motion.from.y + (motion.to.y - motion.from.y) * eased)};
    if (this.supportsWindowSliding) this.parent.adapter.moveRemoteWindow(this, frame);
    this.frame = frame;
    if (progress < 1) return;
    this.motion = null;
    if (motion.duration && motion.maxGap > 50)
      this.parent.logProtocol(this.computer,{event:'edge-motion-delay',reason:
        (motion.entering ? 'enter' : 'leave') + ': ' + motion.steps + ' native moves in ' +
        (now - motion.start) + ' ms; longest interval ' + motion.maxGap + ' ms'});
    this.parent.logProtocol(this.computer, {event:'window-slide-finished',reason:motion.entering ? 'enter' : 'leave'});
    if (motion.entering) {
      this.parent.adapter.fullscreenRemoteWindow(this, true);
      // Native escape must work even before a busy WebView acknowledges entry.
      if (this.parent.adapter.nativeRemotePolling) {
        this.parent.adapter.focusRemoteWindow(this);
        this.keyboardWanted = true;
        this.keyboardFocused = undefined;
      }
      const scale = this.windowScale || 1;
      const viewport = this.parent.adapter.nativeRemotePolling
        ? {width: this.bounds.width * scale, height: this.bounds.height * scale} : undefined;
      this.send({entered: true, viewport});
    } else {
      this.hide(); this.send({conceal: true});
      if (this.parent.activeViewer === this) this.parent.activeViewer = null;
      this.restoreSourceCrop();
      this.parent.refreshEdgeStrips();
    }
  }
  restoreSourceCrop() {
    const crop = this.suspendedCrop;
    if (!crop || crop.closed) {
      if (this.restoreCropOnLeave) {
        this.restoreCropOnLeave = false;
        this.parent.crops.restore(this);
      }
      return;
    }
    this.suspendedCrop = null;
    this.enterSourceCrop(crop);
  }
  hide() {
    this.keyboardWanted = false;
    this.setKeyboardCapture(false);
    this.motion = null; this.frame = null; this.remoteActive = false;
    this.parent.adapter.showRemoteWindow(this, false);
    this.parent.lifecycle?.refresh();
  }
  setKeyboardCapture(active) {
    if (!active) this.pendingWorkspaceShortcut = null;
    if (!!this.keyboardCaptured === active) return;
    if (!active) {
      this.keyboardCaptured = false;
      this.keyboardRetryAt = 0; this.keyboardFailureAt = null; this.keyboardFailureReported = false;
      this.pendingInput = [];
      this.parent.adapter.captureRemoteKeyboard(this, false);
      if (!this.closed) this.send({keyboardReleased: true});
      return;
    }
    try {
      this.keyboardCaptured = this.parent.adapter.captureRemoteKeyboard(this, true);
      if (!this.keyboardCaptured) throw Error('The operating system did not grant keyboard capture.');
      this.keyboardRetryAt = 0; this.keyboardFailureAt = null; this.keyboardFailureReported = false;
    } catch (error) {
      this.keyboardCaptured = false;
      this.parent.adapter.captureRemoteKeyboard(this, false);
      const now = Date.now();
      this.keyboardRetryAt = now + 100;
      this.keyboardFailureAt ??= now;
      if (now - this.keyboardFailureAt >= 1000 && !this.keyboardFailureReported) {
        this.keyboardFailureReported = true;
        this.parent.notify({error: 'Relay keyboard: ' + error.message});
      }
    }
  }
  queueInput(event) {
    if (!this.keyboardCaptured || this.keyboardEscape || this.pendingWorkspaceShortcut) return;
    // Native callbacks only queue data. In particular, a Windows keyboard hook
    // must return promptly rather than call into WebView2 while input is blocked.
    const shortcut = this.nativeWorkspaceShortcut(event);
    if (shortcut) {
      this.pendingWorkspaceShortcut = shortcut;
      this.pendingInput = [];
      return;
    }
    if (event.escape && !this.cropSelecting || this.pendingInput.length >= 256) {
      this.keyboardEscape = true;
      this.pendingInput = [];
    } else this.pendingInput.push(event);
  }
  nativeWorkspaceShortcut(event) {
    // Linux GTK and Qt provide a modifier snapshot. Handle local workspace
    // keys before WebView visibility/animation gates can discard captured input.
    if (!this.workspaceMode || this.sourceCrop || !event.down || !Number.isInteger(event.modifiers)) return null;
    const mask = event.modifiers, value = event.symbol;
    const ctrl = !!(mask & 4), alt = !!(mask & 8), shift = !!(mask & 1);
    const meta = !!(mask & (64 | (1 << 26) | (1 << 28)));
    const bindings = this.parent.workspaces?.bindings;
    if (bindings) return bindings.find(binding =>
      binding.symbol === (value >= 65 && value <= 90 ? value + 32 : value) &&
      binding.ctrlKey === ctrl && binding.altKey === alt &&
      binding.shiftKey === shift && binding.metaKey === meta);
    // Same fallback as the browser when the desktop cannot expose its bindings.
    if (shift) return null;
    if (meta && !ctrl && !alt) {
      if (value >= 48 && value <= 57) return {number:value === 48 ? 10 : value - 48};
      if (value === 0xff55 || value === 0xff56) return {direction:value === 0xff55 ? -1 : 1};
    }
    if (ctrl && alt && !meta && (value === 0xff51 || value === 0xff53))
      return {direction:value === 0xff51 ? -1 : 1};
    return null;
  }
  handleMessage(text) {
    if (this.closed) return;
    if (typeof text !== 'string' || text.length > 20000) throw Error('Invalid remote window message');
    if (this.sourceCrop && text === 'nicotine-window:maximize' && this.windowAdapter?.toggleMaximize) {
      this.windowAdapter.toggleMaximize(this); return;
    }
    if (this.receiveThemeMessage(text) || this.receiveAppHeaderDrag(text) || this.styledWindow?.receive(text)) return;
    if (text.startsWith('nicotine-titlebar:')) {
      this.parent.adapter.sourceCropMenu?.(this, text); return;
    }
    const message = JSON.parse(text), parent = this.parent;
    if (this.sourceCrop && message.action === 'source-geometry') {
      if (this.sourceCrop.initialContent) return;
      const frame=message.frame;
      if (frame && ['x','y','width','height'].every(key=>Number.isInteger(frame[key])) && frame.width>0 && frame.height>0) {
        Object.assign(this.state,frame);
        this.recordWindowGeometry([frame.x,frame.y,frame.width,frame.height]); this.save();
      }
      return;
    }
    if (this.sourceCrop && ['crop-viewport','window-display-state','top','startup','close','native-size','display-mode'].includes(message.action)) {
      this.sourceCrop.handleMessage(text); return;
    }
    if (message.action === 'viewer-loaded') {
      this.refreshNativeVisibility?.();
      parent.adapter.remoteWindowLoaded?.(this);
      this.pageReady = true;
      if (!this.standby) this.initializeTransport();
      else if (parent.pendingWake.has(this.computer.id)) this.presentWake();
    } else if (message.action === 'wake-painted') {
      const wake = parent.pendingWake.get(this.computer.id);
      if (wake && this.wakePresented && !wake.painted) {
        wake.painted = true;
        parent.publishSleep();
        parent.logProtocol(this.computer, {event:'wake-window-painted',reason:(Date.now()-wake.started)+' ms from activation'});
      }
    } else if (message.action === 'control-resume-failed') {
      if (this.controlParked || this.resumeMediaPending) {
        this.controlFailed = true;
        parent.logProtocol(this.computer, {event:'apple-idle-control-failed',reason:message.detail});
      }
    } else if (this.standby && message.action !== 'wake-cancel') {
      // Callbacks from the closed transport may still be queued on the UI thread.
      return;
    } else if (message.action === 'viewer-clipboard-status') {
      this.clipboardStatus = {status:message.status, overlay:message.overlay, time:Date.now()};
    } else if (message.action === 'viewer-clipboard-ack') {
      parent.clipboardSharing?.acknowledge(this, message);
    } else if (message.action === 'viewer-clipboard') {
      parent.clipboardSharing?.receive(this, message.part);
    } else if (message.action === 'viewer-clipboard-error') {
      const detail = message.reason === 'latin1' ? ' Standard VNC supports Latin-1 text only.' : '';
      parent.notify({error: 'The remote clipboard could not accept this clipboard content.' + detail});
    } else if (message.action === 'crop-selection') {
      this.cropSelecting = message.active === true;
    } else if (message.action === 'crop-create') {
      parent.check(!this.sourceCrop,'Return to the full desktop before creating another crop');
      parent.crops.create(this, message.bounds, message.scale, message.position);
    } else if (message.action === 'startup') {
      this.login.set(!this.login.enabled());
      this.send({cropSettings:{startup:this.login.enabled(),top:false,topSupported:false}});
    } else if (message.action === 'remote-preview') {
      const screen = this.computer.screens?.find(item => item.id === message.screenId);
      const id = screen ? globalThis.RelayDisplays.tileId(this.computer, screen) : this.computer.id;
      if (parent.viewers.get(this.computer.id) === this) parent.updatePreview(id, message.image, this.computer);
    } else if (message.action === 'video-capture') {
      if (this.captureText === undefined || typeof message.chunk !== 'string' ||
          message.chunk.length > 12000 || this.captureText.length + message.chunk.length > 32 * 1024 * 1024) {
        throw Error('Invalid video capture');
      }
      this.captureText += message.chunk;
      if (message.done) {
        new Storage().writeText(this.capturePath, this.captureText);
        parent.logProtocol(this.computer, {event: 'apple-video-captured', receivedBytes: this.captureText.length});
        this.captureText = undefined;
      }
    } else if (message.action === 'viewer-key-changed') {
      const computer = parent.computers.find(item => item.id === this.computer.id);
      if (this.computer.backend === 'apple' || !computer || computer.host !== this.computer.host || computer.port !== this.computer.port) return;
      parent.check(/^[a-f0-9]{64}$/.test(message.fingerprint || ''), 'Invalid replacement server key');
      parent.pendingServerKeys ??= new Map();
      parent.pendingServerKeys.set(computer.id, {host: computer.host, port: computer.port, fingerprint: message.fingerprint});
      parent.notify({remoteKeyChanged: {id: computer.id}});
    } else if (message.action === 'viewer-credentials') {
      const computer = parent.computers.find(item => item.id === this.computer.id);
      if (this.computer.backend === 'apple' || !computer || computer.host !== this.computer.host || computer.port !== this.computer.port) return;
      parent.check(typeof message.username === 'boolean', 'Invalid VNC credentials requirement');
      computer.credentials = {host: computer.host, port: computer.port, username: message.username};
      new Storage().writeText(`${parent.directory}/computers.json`, JSON.stringify(parent.computers) + '\n');
      parent.notify({remoteCredentials: {id: computer.id, credentials: computer.credentials}});
    } else if (message.action === 'viewer-server-key') {
      const computer = parent.computers.find(item => item.id === this.computer.id);
      if (this.computer.backend === 'apple' || !computer || computer.host !== this.computer.host || computer.port !== this.computer.port) return;
      parent.check(/^[a-f0-9]{64}$/.test(message.fingerprint || '') && ['RSA-AES', 'RSA-AES256'].includes(message.authentication), 'Invalid VNC server key');
      computer.serverKey = {host: computer.host, port: computer.port, fingerprint: message.fingerprint};
      this.layoutState.fingerprint = message.fingerprint;
      computer.security = message.authentication;
      new Storage().writeText(`${parent.directory}/computers.json`, JSON.stringify(parent.computers) + '\n');
      parent.notify({remoteServerKey: {id: computer.id, serverKey: computer.serverKey, security: computer.security}});
    } else if (message.action === 'viewer-screens') {
      parent.updateScreens(this, message.size);
    } else if (message.action === 'wake-cancel' && this.wakePresented) {
      this.wakeCancelled = true;
    } else if (message.action === 'viewer-idle-sleep') {
      this.sleepRequested = true;
    } else if (message.action === 'viewer-user-input') {
      parent.awakeHistory.input(this.computer.id, Math.min(message.time, Date.now()));
    } else if (message.action === 'viewer-ready') {
      if (this.wakeFailure || this.wakeCancelled) return;
      this.resumeMediaPending = false;
      const wakeWasPresented = this.wakePresented;
      this.wakePresented = false;
      this.send({awakeSince:parent.awakeHistory.connected(this.computer.id)});
      parent.tailscale?.reset(this.computer.id);
      const previousSize = this.size;
      this.size = message.size;
      const nativeSize = message.nativeSize;
      if (this.computer.backend === 'rdp' && nativeSize &&
          [nativeSize.width,nativeSize.height].every(value => Number.isInteger(value) && value >= 200 && value <= 8192)) {
        const saved = parent.computers.find(item => item.id === this.computer.id);
        if (saved && (saved.nativeResolutions?.rdp?.width !== nativeSize.width || saved.nativeResolutions?.rdp?.height !== nativeSize.height)) {
          saved.nativeResolutions = {...saved.nativeResolutions,rdp:{width:nativeSize.width,height:nativeSize.height}};
          parent.writeText(`${parent.directory}/computers.json`,JSON.stringify(parent.computers) + '\n');
          parent.notify({remoteNativeResolution:{id:saved.id,backend:'rdp',size:saved.nativeResolutions.rdp}});
        }
      }
      this.displayReduction = message.reduction || 1;
      this.screenReductions = message.screenReductions || {};
      if (this.remoteActive && !this.sourceCrop && this.monitorBounds &&
          (previousSize?.width !== this.size.width || previousSize?.height !== this.size.height)) {
        this.bounds = this.desktopBounds(this.monitorBounds);
        if (this.motion?.entering) this.motion.to = this.bounds;
        else if (!this.motion) {
          this.frame = this.bounds;
          parent.adapter.moveRemoteWindow(this, this.bounds);
          parent.adapter.fullscreenRemoteWindow(this, true);
        }
      }
      parent.updateScreens(this, message.size);
      if (!wakeWasPresented && !this.restoreCropOnLeave) parent.crops.restore(this);
      parent.send({remoteViewerReady: {id: this.computer.id, size: this.size}});
      parent.updateViewerLayouts();
      const wake = parent.pendingWake.get(this.computer.id);
      let revealedInPlace = false;
      if (wake) {
        parent.pendingWake.delete(this.computer.id);
        parent.publishSleep();
        if ((parent.activeViewer || null) === (wake.previous || null))
          revealedInPlace = parent.showViewer(wake.id, wake.edge, wake.previous, wakeWasPresented);
        else if (!this.sourceCrop) this.hide();
      }
      if (wakeWasPresented) {
        if (revealedInPlace) this.restoreCropOnLeave = true;
        else {
          this.send({wakeStatus:null});
          parent.crops.restore(this);
        }
      }
      if (this.resumeAfterDecoder) {
        const resume = this.resumeAfterDecoder;
        this.resumeAfterDecoder = null;
        if (!this.sourceCrop && !parent.activeViewer) parent.showViewer(resume.id, resume.edge);
      }
    } else if (message.action === 'protocol-log') {
      parent.logProtocol(this.computer, message.summary);
      const channel = parent.network?.channels.get(this.computer.id);
      if (channel && this.computer.backend !== 'apple') {
        if (message.summary?.event === 'authentication' && ['RSA-AES', 'RSA-AES256'].includes(message.summary.authentication)) channel.rsaAuthenticating = true;
        if (message.summary?.event === 'rsa-handshake' && message.summary.reason === 'Authentication succeeded') channel.rsaAuthenticating = false;
      }
      if (message.summary?.event === 'apple-video-capability') {
        parent.notify({remoteViewerProtocol: {id: this.computer.id, encoding: message.summary.encoding, implementation: this.encodingChoice?.description, pending: true}});
      }
      if (message.summary?.event === 'desktop' && message.summary.width && message.summary.height) {
        this.established = true;
        parent.notify({remoteViewerEstablished: {id: this.computer.id}});
      }
      if (['first-frame', 'apple-video-first-frame'].includes(message.summary?.event)) {
        // Apple may send a Zlib placeholder before H.264 starts. Recovery is
        // stable only once the selected decoder has actually produced a frame.
        if (message.summary.encoding === this.encodingChoice?.encoding) this.decoderReadyAt ??= Date.now();
        parent.notify({remoteViewerProtocol: {id: this.computer.id, encoding: message.summary.encoding,
          implementation: this.encodingChoice?.description ||
            (message.summary.encoding?.startsWith('H.264') ? this.rdpVideoChoice?.description : undefined), pending: false}});
      }
      if (message.summary?.width && ['desktop', 'rate', 'receiving', 'receiving-first-frame', 'updates', 'first-frame', 'apple-video-first-frame'].includes(message.summary.event)) {
        parent.notify({remoteViewerProgress: {id: this.computer.id, bytes: message.summary.receivedBytes,
          encoding: message.summary.encoding, implementation: this.encodingChoice?.description, fallback: false,
          mbps: message.summary.mbps || 0, averageMbps: message.summary.averageMbps || 0, fps: message.summary.fps || 0,
          size: {width: message.summary.width, height: message.summary.height,
            logicalWidth: message.summary.logicalWidth, logicalHeight: message.summary.logicalHeight}}});
      }
    } else if (message.action === 'video-fallback') {
      if (!this.encodingChoice || message.choice !== this.encodingChoice.id) return;
      parent.logProtocol(this.computer, {event: 'decoder-failed', encoding: this.encodingChoice.encoding,
        reason: message.detail || 'Selected decoder failed; reconnecting with the same decoder.'});
    } else if (message.action === 'viewer-display-error') {
      console.log('Relay display: ' + message.detail);
      parent.logProtocol(this.computer, {event:'viewer-display-error', reason:message.detail +
        (message.viewport ? ' ' + JSON.stringify(message.viewport) : '')});
      parent.notify({error: message.detail});
    } else if (message.action === 'viewer-device-info') {
      parent.tailscale?.authenticated(this.computer,message.info);
    } else if (message.action === 'viewer-error') {
      // The transport can report the cause before closing the local viewer socket.
      // Its close notification belongs to the same failed connection attempt.
      if (this.wakeFailure) return;
      const failedHost=parent.network?.channels.get(this.computer.id)?.host;
      if (message.retryable===true && failedHost)
        parent.tailscale?.failed(this.computer.id,failedHost);
      this.keyboardWanted = false;
      this.setKeyboardCapture(false);
      console.log('Relay connection: ' + message.detail);
      parent.logProtocol(this.computer, {event: 'protocol-error', reason: message.detail});
      parent.notify({network: {id: this.computer.id, state: 'error', detail: message.detail, appleGreeting:message.appleGreeting === true, retryable: message.retryable === true}});
    } else if (message.action === 'viewer-input-sync') {
      parent.check(Number.isSafeInteger(message.sequence) && message.sequence > 0, 'Invalid input sequence');
      const input = this.pendingInput;
      this.pendingInput = [];
      this.send({input, pointerReady:message.sequence});
    } else if (message.action === 'viewer-switch') {
      const target = parent.tiles().find(tile => tile.id === message.next);
      const current = this.tile || this.computer;
      const [dx, dy] = {left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1]}[message.edge] || [];
      if (!target || target.x !== current.x + dx || target.y !== current.y + dy || !(parent.viewerForTile(target.id)?.size || parent.sleepingRemotes.has(target.connectionId || target.id))) { this.send({resume: true}); return; }
      this.keyboardWanted = false;
      this.setKeyboardCapture(false);
      parent.showViewer(message.next, message.edge, this);
    } else if (message.action === 'workspace-shortcut') {
      if (message.direction === -1 || message.direction === 1) parent.workspaces?.step(this, message.direction);
      else parent.workspaces?.shortcut(this, message.number);
    } else if (message.action === 'viewer-video-visible') {
      if (typeof message.visible === 'boolean' && this.computer.backend === 'rdp')
        parent.network.setRdpVideoVisible(this.computer.id, message.visible);
    } else if (message.action === 'viewer-desktop-size') {
      if (this.computer.backend === 'rdp') parent.network.setRdpDesktopSize(this.computer.id,message.width,message.height);
    } else if (message.action === 'viewer-slide-in') {
      if (this.sourceCrop || !this.remoteActive) return;
      if (this.workspaceMode) {
        // Workspace viewers are mapped while another desktop has focus.
        // Complete their presentation independently of keyboard ownership.
        this.keyboardWanted = true;
        const scale = this.windowScale || 1;
        this.send({entered:true, viewport:{width:this.bounds.width * scale, height:this.bounds.height * scale}});
      } else if (parent.activeViewer === this) this.slide(true);
    } else if (message.action === 'viewer-slide-out') {
      if (this.sourceCrop || parent.activeViewer !== this) return;
      this.slide(false, message.force === true);
    } else if (message.action === 'viewer-entered') {
      // A delayed page acknowledgement cannot capture keys for an offscreen
      // presentation or interrupt a newer slide. Native geometry owns entry.
      if (!this.remoteActive || this.motion || !this.frame ||
          this.frame.x !== this.bounds.x || this.frame.y !== this.bounds.y) return;
      if (this.sourceCrop || parent.activeViewer !== this) return;
      if (this.workspaceMode) { this.keyboardWanted = true; this.keyboardFocused = undefined; return; }
      parent.adapter.focusRemoteWindow(this);
      this.keyboardWanted = true;
      this.keyboardFocused = undefined;
      this.send({focus: true});
      if (parent.previousViewer) { parent.previousViewer.send({conceal: true}); parent.previousViewer.hide(); parent.previousViewer.restoreSourceCrop(); parent.previousViewer = null; }
    } else if (message.action === 'viewer-hidden') {
      this.hide();
      if (parent.activeViewer === this) parent.activeViewer = null;
      this.restoreSourceCrop(); parent.refreshEdgeStrips();
      if (message.next && message.next !== 'local') parent.showViewer(message.next, message.edge);
    } else if (message.action === 'quit') parent.quit();
  }
}
