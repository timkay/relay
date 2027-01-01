import { CropWindow } from './crop-window.js';

// A disconnected layout component presents its existing viewers as ordinary
// windows. Only presentation changes; sockets and decoders stay with the owner.
export class DetachedWindows {
  constructor(parent) {
    this.parent = parent;
    this.windows = new Map();
    this.retryPresentations = new Map();
    this.path = `${parent.directory}/detached-windows.json`;
    try { this.ids = JSON.parse(parent.readText(this.path) || '{}'); }
    catch (_) { this.ids = {}; }
    if (!this.ids || typeof this.ids !== 'object' || Array.isArray(this.ids)) this.ids = {};
    this.ids = Object.assign(Object.create(null),this.ids);
  }
  detachedTiles() {
    const tiles = this.parent.tiles();
    const attached = globalThis.RelayDisplays.attached(tiles);
    return tiles.filter(tile => !attached.has(tile.id));
  }
  region(viewer, tile) {
    const screen = tile.connectionId && viewer.computer.screens?.find(item => item.id === tile.screenId);
    return screen ? {x:screen.x,y:screen.y,width:screen.width,height:screen.height}
      : {x:0,y:0,width:viewer.size.width,height:viewer.size.height};
  }
  sync() {
    const tiles = this.parent.tiles();
    const attached = globalThis.RelayDisplays.attached(tiles);
    for (const viewer of this.parent.viewers.values()) {
      if (!viewer.size || viewer.closed) continue;
      const current = this.windows.get(viewer.computer.id);
      if (!current) {
        // A fresh connection uses its layout. A reconnect restores
        // the user's presentation, even if the route has since changed.
        if (viewer.presentationInitialized) continue;
        const id = viewer.computer.id;
        const previous = this.retryPresentations.get(id);
        let tile;
        if (!this.parent.pendingWake?.has(id)) {
          if (previous && (!viewer.remoteActive || viewer.sourceCrop)) {
            tile = tiles.find(item => item.id === previous.tile && item.available !== false);
            // A framebuffer can arrive before its screen is enumerated.
            if (!tile) continue;
          } else if (previous === undefined && !viewer.remoteActive) {
            tile = tiles.find(item => (item.connectionId || item.id) === id &&
              item.available !== false && !attached.has(item.id));
          }
        }
        this.retryPresentations.delete(id);
        viewer.presentationInitialized = true;
        if (tile) this.open(viewer, tile, previous);
        continue;
      }
      const tile = tiles.find(item => item.id === current.tile.id);
      if (!tile || tile.available === false) continue;
      current.tile = tile;
      const bounds = this.region(viewer, tile);
      const previous = current.record.bounds;
      const changed = ['x','y','width','height'].some(key => previous[key] !== bounds[key]);
      let targetSize;
      if (changed) {
        const content = current.initialContent || current.contentSize;
        if (viewer.sourceCrop === current && content && !current.scalesDesktop()) {
          const rotated = previous.width === bounds.height && previous.height === bounds.width;
          const scale = Math.min(content.width / previous.width, content.height / previous.height);
          targetSize = rotated ? {width:content.height,height:content.width}
            : {width:bounds.width * scale,height:bounds.height * scale};
        }
        current.record.bounds = bounds;
      }
      current.updateSizing(targetSize);
      viewer.send({cropSettings:current.settings()});
      this.parent.adapter.updateSourceCropSettings?.(viewer);
      if (changed && viewer.sourceCrop === current) this.present(viewer, current);
    }
  }
  present(viewer, window) {
    viewer.send({sourceCrop:{bounds:window.record.bounds,settings:window.settings(),windowed:true,customHeader:true}});
  }
  open(viewer, tile, presentation) {
    let id = this.ids[viewer.computer.id];
    if (!/^[a-f0-9]{16}$/.test(id || '')) {
      id = this.ids[viewer.computer.id] = this.parent.network.bridge.crypto.token().slice(0,16);
      this.parent.writeText(this.path, JSON.stringify(this.ids) + '\n');
    }
    const bounds = this.region(viewer, tile);
    const monitor = this.parent.adapter.prepareRemoteWindow(viewer);
    if (!viewer.bounds) viewer.bounds = monitor;
    const ratio = viewer.windowScale || 1;
    const scale = Math.min(1 / ratio, monitor.width * .8 / bounds.width, monitor.height * .8 / bounds.height);
    const record = {id,computer:viewer.computer.id,bounds,scale,windowed:true};
    const window = new CropWindow(this, viewer, record);
    window.tile = tile;
    if (viewer.sourceCrop) {
      window.previousCrop = viewer.sourceCrop;
      viewer.sourceCrop.save();
      viewer.leaveSourceCrop();
    }
    this.windows.set(viewer.computer.id, window);
    viewer.tile = tile;
    viewer.enterSourceCrop(window,presentation);
  }
  show(id) {
    const tiles = this.parent.tiles();
    const tile = tiles.find(item => item.id === id);
    const viewer = tile && this.parent.viewerForTile(id);
    if (!viewer?.size) return false;
    this.retryPresentations.delete(viewer.computer.id);
    viewer.presentationInitialized = true;
    // Only an explicit entry can switch presentation. Workspaces use the
    // saved layout, while edge navigation needs actual red or orange strips.
    const route = this.parent.workspaces?.enabled ? tiles : this.parent.edgeTiles(tiles);
    if (globalThis.RelayDisplays.attached(route).has(id)) {
      this.closeWindow(viewer.computer.id);
      return false;
    }
    let window = this.windows.get(viewer.computer.id);
    if (window && window.tile.id !== tile.id) {
      this.closeWindow(viewer.computer.id);
      window = null;
    }
    if (!window) this.open(viewer,tile);
    else if (viewer.sourceCrop !== window) viewer.enterSourceCrop(window);
    else {
      this.parent.adapter.showRemoteWindow(viewer,true);
      this.parent.adapter.focusRemoteWindow(viewer);
    }
    return true;
  }
  close(id) {
    const entry = [...this.windows].find(([,window]) => window.record.id === id);
    if (entry) this.closeWindow(entry[0]);
  }
  closeWindow(id, restore = true) {
    const window = this.windows.get(id);
    if (!window) return;
    this.windows.delete(id);
    window.save();
    window.closed = true;
    const viewer = window.owner;
    if (viewer.suspendedCrop === window) viewer.suspendedCrop = null;
    if (viewer.sourceCrop === window) viewer.leaveSourceCrop();
    window.closeWindowGeometry();
    if (restore && !viewer.remoteActive && window.previousCrop && !window.previousCrop.closed)
      viewer.enterSourceCrop(window.previousCrop);
  }
  rememberForRetry(id) {
    const viewer = this.parent.viewers.get(id);
    // A failed handshake during a retry has no presentation of its own.
    if (!viewer?.presentationInitialized || !viewer.size) return;
    const window = this.windows.get(id);
    this.retryPresentations.set(id,window && viewer.sourceCrop === window ? {
      tile:window.tile.id, minimized:!!viewer.isMinimized?.(),
      fullScreen:!!viewer.barFullScreen,
      maximized:!viewer.barFullScreen && !!this.parent.adapter.windowedRemoteMaximized?.(viewer),
    } : null);
  }
  disconnect(viewer) { this.closeWindow(viewer.computer.id,false); }
  shutdown() { for (const id of [...this.windows.keys()]) this.closeWindow(id,false); }
}
