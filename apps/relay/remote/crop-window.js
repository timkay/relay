import { WebViewWindow } from '../../../js/nicotine/webview-window.js';
import { Adapter } from '../windows/desktop.js';
import './sizing.js';

let nextCropWindow = 10000;

// Crop records own remote bounds; the framework owns each window's geometry.
export class CropWindows {
  constructor(parent) {
    this.parent = parent;
    this.path = `${parent.directory}/crops.json`;
    this.windows = new Map();
    try {
      const saved = JSON.parse(parent.readText(this.path) || '[]');
      this.records = Array.isArray(saved) ? saved.filter(record => this.valid(record)).slice(0, 16) : [];
    } catch (_) { this.records = []; }
  }
  valid(record) {
    const bounds = record?.bounds;
    return /^[a-f0-9]{16}$/.test(record?.id || '') && typeof record.computer === 'string' &&
      bounds && ['x','y','width','height'].every(key => Number.isInteger(bounds[key])) &&
      bounds.x >= 0 && bounds.y >= 0 && bounds.width >= 2 && bounds.height >= 2 &&
      bounds.x + bounds.width <= 65535 && bounds.y + bounds.height <= 65535 &&
      bounds.width * bounds.height <= 16 * 1024 * 1024;
  }
  save() { this.parent.writeText(this.path, JSON.stringify(this.records) + '\n'); }
  reassign(previous, working) {
    // Saved crop geometry follows a confirmed computer identity. Its own ID
    // and window preferences remain stable; credentials are not involved.
    let changed = false;
    for (const record of this.records) if (record.computer === previous) {
      this.close(record.id, false);
      record.computer = working;
      changed = true;
    }
    if (changed) this.save();
  }
  create(viewer, bounds, scale = 1, position) {
    this.parent.check(Number.isFinite(scale) && scale > 0 && scale <= 8, 'Invalid crop scale');
    const record = {id: this.parent.network.bridge.crypto.token().slice(0, 16), computer: viewer.computer.id, bounds, scale};
    this.parent.check(this.valid(record) && this.records.length < 16 &&
      bounds.x + bounds.width <= viewer.size.width && bounds.y + bounds.height <= viewer.size.height,
      'Crop must fit the remote desktop; at most 16 crops and 16 million pixels per crop.');
    let screenPosition;
    if (position) {
      this.parent.check(['x', 'y', 'width', 'height'].every(key => Number.isFinite(position[key])) &&
        position.width > 0 && position.height > 0 && position.width <= 32768 && position.height <= 32768 &&
        position.x >= 0 && position.y >= 0 && position.x < position.width && position.y < position.height,
        'Invalid crop selection position');
      const frame = viewer.frame || viewer.bounds;
      this.parent.check(frame, 'The remote desktop must be visible to place a new crop');
      // Convert browser viewport coordinates into native screen coordinates,
      // preserving display scaling, canvas offsets and multi-monitor origins.
      screenPosition = {x: Math.round(frame.x + position.x * frame.width / position.width),
        y: Math.round(frame.y + position.y * frame.height / position.height)};
    }
    // Each remote owns one saved crop. A new selection replaces its old crop.
    for (const old of [...this.records]) {
      if (old.computer === record.computer) this.close(old.id);
    }
    this.records.push(record); this.save();
    this.open(viewer, record, screenPosition);
  }
  restore(viewer) {
    for (const record of this.records) {
      if (record.computer !== viewer.computer.id || this.windows.has(record.id)) continue;
      if (!viewer.sourceCrop) this.open(viewer, record);
    }
  }
  open(viewer, record, position) {
    const crop = new CropWindow(this, viewer, record, position);
    this.windows.set(record.id, crop);
    try {
      viewer.enterSourceCrop(crop);
    }
    catch (error) { this.close(record.id, false); throw error; }
  }
  close(id, forget = true) {
    const crop = this.windows.get(id);
    if (crop) {
      this.windows.delete(id); crop.closed = true;
      if (!this.parent.closing && !crop.owner.closed) crop.owner.send({cropClose:id});
      crop.source?.close(); crop.sink?.close();
      if (crop.owner.suspendedCrop === crop) {
        this.parent.adapter.closeSuspendedCrop?.(crop.owner, crop);
        crop.owner.suspendedCrop = null;
      }
      if (crop.owner.sourceCrop === crop) crop.owner.leaveSourceCrop();
      crop.dispose?.(); crop.closeWindowGeometry();
    }
    if (forget) { this.records = this.records.filter(record => record.id !== id); this.save(); }
  }
  disconnect(viewer) {
    for (const [id, crop] of this.windows) if (crop.owner === viewer) this.close(id, false);
  }
  shutdown() { for (const id of this.windows.keys()) this.close(id, false); }
}

export class CropWindow extends WebViewWindow {
  constructor(manager, owner, record, position) {
    const parent = manager.parent;
    const adapter = new Adapter();
    adapter.nextWindow = ++nextCropWindow;
    super({adapter, id:'relay-crop-' + record.id, identifier:'com.thingcontrol.relay.crop.' + record.id,
      title:'Relay · ' + owner.computer.name + (record.windowed ? '' : ' · Crop'), url:parent.network.bridge.origin + '/',
      documentHTML:'', page:()=>{}, decorated:true, reload:false, profile:true, parent,
      aspectRatio:record.bounds.width / record.bounds.height});
    this.manager = manager; this.parent = parent; this.owner = owner; this.record = record;
    this.computer = owner.computer; this.cropWindow = true; this.sessionMode = true; this.cascade = !position;
    this.initialPosition = position;
    this.aspectRatio = this.followsWindow() ? null : record.bounds.width / record.bounds.height;
    this.libc = parent.libc; this.kernel = parent.kernel; this.windows = parent.windows;
    this.configRoot = parent.configRoot; this.login = parent.login;
    this.directory = `${parent.directory}/${record.windowed ? 'windows' : 'crops'}/${record.id}`;
    this.mkdir(this.directory);
    const scale = Number.isFinite(record.scale) && record.scale > 0 && record.scale <= 8 ? record.scale : 1;
    this.initialContent = {width:Math.max(1, Math.round(record.bounds.width * scale)),
      height:Math.max(1, Math.round(record.bounds.height * scale))};
    this.state.width = this.initialContent.width;
    this.state.height = this.initialContent.height;
    if (position) { this.state.x = position.x; this.state.y = position.y; }
    this.state.compact = true;
    this.minimumWindowSize = [80,60];
    try {
      const saved = JSON.parse(this.readText(`${this.directory}/window.json`) || '{}');
      if (['width','height'].every(key => Number.isInteger(saved[key]) && saved[key] >= 60 && saved[key] <= 8192)) {
        this.state.width=saved.width; this.state.height=saved.height;
        // Saved dimensions may describe a different display orientation.
        // Fit within them instead of turning a landscape width into a tall,
        // off-screen portrait window.
        if (record.windowed) {
          // Saved geometry is a native frame. Each adapter removes its own
          // toolbar/frame insets before restoring the content viewport.
          this.initialContent=null;
        } else if (this.aspectRatio) {
          const width=Math.min(saved.width,saved.height*this.aspectRatio);
          this.initialContent={width:Math.round(width),height:Math.round(width/this.aspectRatio)};
        } else this.initialContent={width:saved.width,height:saved.height};
      }
      for (const key of ['x','y']) if (Number.isInteger(saved[key]) && Math.abs(saved[key]) < 100000) this.state[key] = saved[key];
      if (typeof saved.top === 'boolean') this.state.top = saved.top;
    } catch (_) { /* Invalid geometry uses the crop's initial size. */ }
    this.browserProfile.prepare(this);
    this.onClosed = () => {
      if (record.windowed && parent.backgroundOnClose && this.owner.minimize) this.owner.minimize();
      else manager.close(record.id);
    };
    this.quitSession = () => parent.quit();
    this.sessionTick = () => {};
    this.setKeyboardCapture = () => {};

  }
  save() {
    super.save();
    if (this.owner?.sourceCrop === this && !this.initialContent) this.refreshSettings();
  }
  send(value) { this.evaluate?.(`window.relayCropReceive(${JSON.stringify(value)})`); }
  handleMessage(text) {
    if (this.closed || typeof text !== 'string' || text.length > 20000) return;
    const message = JSON.parse(text);
    if (message.action === 'crop-viewport') this.fitContent(message.viewport);
    else if (message.action === 'window-display-state' && this.record.windowed) this.displayState(message);
    else if (message.action === 'close') this.onClosed();
    else if (message.action === 'native-size') this.nativeSize();
    else if (message.action === 'display-mode' && this.record.windowed) this.setDisplayMode(message.mode, message.factor);
    else if (message.action === 'quit') this.parent.quit();
    else if (message.action === 'top') {
      this.state.top = !this.state.top;
      this.owner.setTopmost(this.state.top);
      this.save(); this.send({settings:this.settings()});
      this.parent.adapter.updateSourceCropSettings?.(this.owner);
    } else if (message.action === 'startup') {
      this.login.set(!this.login.enabled()); this.send({settings:this.settings()});
      this.parent.adapter.updateSourceCropSettings?.(this.owner);
    }
  }
  nativeSize() {
    if (this.record.windowed) {
      const settings = this.settings();
      if (!settings.nativeSizeVisible) return;
    }
    const ratio = this.pixelRatio || this.owner.windowScale || 1;
    const bounds = this.record.bounds;
    const position = !this.record.windowed && this.fullDesktopPosition();
    if (position) {
      // Reset the image origin, not the toolbar origin. Each native adapter
      // applies its measured chrome offset through the normal crop placement.
      this.initialPosition = position;
      this.initialContent = {width:Math.round(bounds.width / ratio),height:Math.round(bounds.height / ratio)};
      this.initialResizeRequested = false;
      this.parent.adapter.sourceCropWindow(this.owner,true);
      this.fitContent(this.contentSize || this.initialContent);
    } else this.resizeContent(bounds.width / ratio,bounds.height / ratio);

  }
  fullDesktopPosition() {
    const viewer = this.owner, monitor = viewer.monitorBounds || viewer.bounds;
    const region = viewer.tile?.connectionId
      ? viewer.computer.screens?.find(screen => screen.id === viewer.tile.screenId)
      : viewer.size && {x:0,y:0,...viewer.size};
    if (!monitor || !region) return null;
    const desktop = viewer.desktopBounds(monitor);
    let scale = Math.min(desktop.width/region.width,desktop.height/region.height);
    scale = Math.min(scale, globalThis.RelaySizing.scale(viewer.tile || viewer.computer, region,
      desktop, viewer.windowScale || this.pixelRatio || 1));
    const spareX = desktop.width-region.width*scale, spareY = desktop.height-region.height*scale;
    const x = viewer.entry === 'left' ? 0 : viewer.entry === 'right' ? spareX : spareX/2;
    const y = viewer.entry === 'top' ? 0 : viewer.entry === 'bottom' ? spareY : spareY/2;
    return {x:Math.round(desktop.x+x+(this.record.bounds.x-region.x)*scale),
      y:Math.round(desktop.y+y+(this.record.bounds.y-region.y)*scale)};
  }
  setDisplayMode(mode, factor) {
    if (!['local','fit'].includes(mode)) return;
    if (!this.record.windowed) return;
    // RDP's live connection is a copy with its resolved decoder choice.
    // Persist the user's choice on the saved computer, then refresh that copy.
    const computer = this.parent.computers.find(item => item.id === this.owner.computer.id);
    if (!computer) return;
    const backend = this.owner.computer.backend;
    if (factor !== undefined) {
      if (mode !== 'local' || !globalThis.RelaySizing.localFactors.includes(factor)) return;
      computer.localFactors = {...computer.localFactors,[backend]:factor};
    }
    computer.windowDisplayModes = {...computer.windowDisplayModes,[backend]:mode};
    this.parent.writeText(`${this.parent.directory}/computers.json`,JSON.stringify(this.parent.computers) + '\n');
    this.displayResult = null;
    this.parent.updateViewerLayouts();
    this.owner.send({windowDisplayReset:true});
    this.parent.notify({remoteDisplayMode:{id:computer.id,backend,mode,factor}});
  }
  scalesDesktop() {
    const computer = this.owner.computer;
    return this.record.windowed === true && ['apple','rdp'].includes(computer.backend) &&
      this.owner.size?.name !== 'Relay Remote';
  }
  followsWindow() {
    const computer = this.owner.computer;
    return this.scalesDesktop() && globalThis.RelaySizing.windowMode(computer) === 'local' &&
      this.displayResult?.mode !== 'fit' &&
      (computer.backend !== 'rdp' || computer.encodings?.rdp !== 'JavaScript' || this.owner.rdpDisplayAvailable === true);
  }
  displayState(result) {
    if (!['local','fit'].includes(result.mode)) return;
    this.displayResult = {mode:result.mode,matched:result.matched === true,reason:String(result.reason || '')};
    this.updateSizing();
    this.refreshSettings();
  }
  refreshSettings() {
    const settings = this.settings(), signature = JSON.stringify(settings);
    if (signature === this.settingsSignature) return;
    this.settingsSignature = signature;
    this.send({settings});
    this.parent.adapter.updateSourceCropSettings?.(this.owner);
  }
  updateSizing(targetSize) {
    // Local permits any shape while the server matches it. Fit keeps the
    // current desktop proportions and preserves the user's chosen width.
    const ratio = this.followsWindow() ? null : this.record.bounds.width / this.record.bounds.height;
    if (this.aspectRatio === ratio && !targetSize) return;
    this.aspectRatio = ratio;
    if (this.owner.sourceCrop === this) {
      this.owner.aspectRatio = ratio;
      if (!targetSize && this.parent.adapter.windowedRemoteMaximized?.(this.owner)) return;
      const content = this.initialContent || this.contentSize;
      if (targetSize) this.resizeContent(targetSize.width, targetSize.height);
      else if (content) this.resizeContent(content.width, ratio ? content.width / ratio : content.height);
    }
  }

  resizeContent(width, height) {
    this.initialContent = {width:Math.round(width),height:Math.round(height)};
    this.initialResizeRequested = false;
    this.fitContent(this.contentSize || this.initialContent);
  }
  settings() {
    return {top:this.state.top, topSupported:this.windowCapabilities.alwaysOnTop, startup:this.login.enabled(),
      nativeSizeInTitlebar:this.owner.windowAdapter?.cropNativeSizeControl === true,
      cropNativeSizeDisabled:this.atNativePlacement(),
      displayMode:this.followsWindow() ? 'local' : 'fit', fitAvailable:true,
      viewportReady:!this.initialContent,
      displayReason:this.displayResult?.reason || '',
      nativeSizeVisible:this.record.windowed && this.nativeSizeUseful()};
  }
  atNativePlacement() {
    if (this.record.windowed || this.initialContent) return false;
    const viewport = this.lastViewport || this.contentSize;
    const origin = this.parent.adapter.cropContentOrigin?.(this.owner);
    const target = this.fullDesktopPosition();
    if (!viewport || !origin || !target) return false;
    const ratio = this.pixelRatio || this.owner.windowScale || 1;
    return Math.abs(viewport.width - this.record.bounds.width / ratio) <= 1 &&
      Math.abs(viewport.height - this.record.bounds.height / ratio) <= 1 &&
      Math.abs(origin.x-target.x) <= 1 && Math.abs(origin.y-target.y) <= 1;
  }
  nativeSizeUseful() {
    // Local is already resizing the desktop to this window. In Fit, only
    // offer 1:1 once a measured viewport shows that resizing would help.
    if (this.followsWindow() || !this.nativeSizeFits()) return false;
    const viewport = this.lastViewport || this.contentSize;
    if (!viewport) return false;
    const ratio = this.pixelRatio || this.owner.windowScale || 1;
    return Math.abs(this.record.bounds.width / ratio - viewport.width) > 1 ||
      Math.abs(this.record.bounds.height / ratio - viewport.height) > 1;
  }
  nativeSizeFits() {
    const available = this.parent.adapter.remoteContentWorkArea?.(this.owner);
    if (!available) return false;
    const ratio = this.pixelRatio || this.owner.windowScale || 1;
    return this.record.bounds.width / ratio <= available.width &&
      this.record.bounds.height / ratio <= available.height;
  }
  fitContent(viewport) {
    if (!viewport || !['width','height'].every(key => Number.isFinite(viewport[key]) && viewport[key] > 0 && viewport[key] <= 32768)) return;
    this.lastViewport = viewport;
    this.owner.windowAdapter?.cropContentReady?.();
    this.pixelRatio = viewport.pixelRatio || this.pixelRatio || 1;
    // Respect the native work area when maximized. A corrective aspect resize
    // can extend below the Dock and lose AppKit's restore frame. Qt also
    // constrains its own resize gestures before reporting the viewport.
    if (!this.initialContent && (this.parent.adapter.windowedRemoteMaximized?.(this.owner) ||
        this.owner.windowAdapter?.constrainsAspectRatio && this.initialResizeRequested)) {
      this.contentSize = {width:viewport.width,height:viewport.height};
      this.owner.contentSize = this.contentSize;
      if (this.record) this.refreshSettings();
      return;
    }
    let desired = this.initialContent;
    if (desired) {
      // The decoder still reports its desktop viewport while native chrome and
      // the crop frame are changing. Those reports are not user resizes. Keep
      // the requested content size until the WebView actually reaches it.
      if (!this.initialResizeRequested) {
        this.initialResizeRequested = true;
        this.contentSize = desired;
        this.owner.contentSize = desired;
        desired = this.initialContent = this.parent.adapter.resizeCropContent(
          this.owner, desired.width, desired.height, viewport) || desired;
      }
      if (Math.abs(viewport.width-desired.width)>1 || Math.abs(viewport.height-desired.height)>1) return;
      this.initialContent = null;
    }
    if (this.initialPosition)
      this.parent.adapter.finishCropPlacement?.(this.owner);
    const first = !this.contentSize;
    const previous = this.contentSize || viewport;
    const [width,height] = desired ? [desired.width,desired.height] : !this.aspectRatio ? [viewport.width,viewport.height] : this.fitVideoFrame(
      viewport.width,viewport.height,previous.width,previous.height,0,0,this.aspectRatio);
    this.contentSize={width,height};
    this.owner.contentSize = this.contentSize;
    if (first || Math.abs(width-viewport.width)>1 || Math.abs(height-viewport.height)>1)
      this.parent.adapter.resizeCropContent(this.owner,width,height,viewport);
    if (this.record) this.refreshSettings();
  }
  confirmContentSize(width, height) {
    if (!this.initialContent || !this.initialResizeRequested ||
        ![width,height].every(value => Number.isInteger(value) && value > 0 && value <= 32768)) return;
    // Qt may fit a large crop inside the available desktop. Its applied size,
    // not a stale browser resize event, is the target to acknowledge.
    this.initialContent = {width,height};
    if (this.lastViewport) this.fitContent(this.lastViewport);
  }
}
