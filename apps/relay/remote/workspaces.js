import {workspaceAssignments} from './workspace-layout.js';

export class Workspaces {
  constructor(app, desktop) {
    this.app = app; this.desktop = desktop;
    this.assignments = {}; this.next = 0;
  }
  get enabled() { return this.desktop.available && this.app.relayPreferences.workspaceMode !== false; }
  tick(now) {
    if (now < this.next) return;
    this.next = now + 750;
    const app = this.app;
    try {
      for (const viewer of this.desktop.pendingRules?.keys() || [])
        if (viewer.closed) this.desktop.placed(viewer);
      const enabled = this.enabled;
      if (this.wasEnabled && !enabled) {
        for (const viewer of app.viewers.values()) if (viewer.workspaceMode) {
          viewer.hide();
          this.desktop.placed?.(viewer);
          viewer.workspaceMode = false; viewer.workspacePlaced = null;
          viewer.send({workspaceMode:false, conceal:true});
        }
        app.activeViewer = null;
      }
      this.wasEnabled = enabled;
      app.refreshEdgeStrips();
      if (!enabled) { this.publish({}); return; }
      const tiles = app.tiles().filter(tile => tile.available !== false && (app.viewerForTile(tile.id)?.established || app.sleepingRemotes?.has(tile.connectionId || tile.id) || app.pendingWake?.has(tile.connectionId || tile.id)));
      this.assignments = workspaceAssignments(tiles, this.assignments, this.desktop.limit);
      this.publish(this.assignments);
      if (this.desktop.bindings && now >= (this.bindingsNext || 0)) {
        this.bindings = this.desktop.bindings.read();
        this.bindingsNext = now + 2000;
      }
      const windows = this.desktop.windows();
      const local = windows.find(w => w.pid === app.libc.getpid() && w.title === app.title);
      if (local && !this.localPlaced) { this.desktop.move(local.id, 1); this.localPlaced = true; }
      for (const tile of tiles) {
        const viewer = app.viewerForTile(tile.id), number = this.assignments[tile.id];
        if (!number || !viewer?.size || viewer.sourceCrop) continue;
        // A connection with multiple display tiles currently shares one viewer.
        if (viewer.workspaceTile && viewer.workspaceTile !== tile.id) continue;
        viewer.workspaceTile = tile.id;
        const bindingState = JSON.stringify(this.bindings);
        if (this.bindings !== undefined && viewer.workspaceBindingState !== bindingState) {
          viewer.send({workspaceBindings:this.bindings});
          viewer.workspaceBindingState = bindingState;
        }
        if (!viewer.workspaceMode) {
          this.desktop.prepare?.(viewer, number);
          viewer.workspaceMode = true; viewer.tile = tile;
          viewer.send({workspaceMode:true}); viewer.show('right');
          viewer.keyboardWanted = true;
        }
        const pid = viewer.windowAdapter?.process?.viewerPid;
        const window = windows.find(w => pid ? w.pid === pid : w.pid === app.libc.getpid() && w.title === viewer.title);
        if (!window) continue;
        viewer.workspaceWindow = window.id;
        if (viewer.workspacePlaced !== number || window.workspace !== number) {
          this.desktop.move(window.id, number); viewer.workspacePlaced = number;
          if (this.desktop.kind === 'ewmh') continue; // Reveal only after the desktop confirms placement.
        }
        this.desktop.placed?.(viewer, window.id);
        if (app.adapter.remoteKeyboardFocused(viewer)) app.activeViewer = viewer;
        else if (app.activeViewer === viewer) app.activeViewer = null;
      }
      // Assigned remote workspaces are reserved for viewers and their dialogs.
      // Move other windows silently; never activate them or switch desktops.
      const reserved = new Set(Object.entries(this.assignments)
        .filter(([id]) => id !== 'local').map(([, number]) => number));
      const allowed = new Set([...app.viewers.values()]
        .filter(viewer => viewer.workspaceMode && !viewer.closed)
        .map(viewer => viewer.workspaceWindow).filter(Boolean));
      // Transient ownership can be a chain (dialog of a dialog).
      let changed = true;
      while (changed) {
        changed = false;
        for (const window of windows) if (!allowed.has(window.id) && allowed.has(window.parent)) {
          allowed.add(window.id); changed = true;
        }
      }
      for (const window of windows)
        if (reserved.has(window.workspace) && !allowed.has(window.id)) this.desktop.move(window.id, 1);

    } catch (error) {
      this.next = now + 5000;
      app.notify({error:'Workspaces: ' + error.message});
    }
  }
  publish(assignments) {
    const state = {enabled:this.enabled, assignments};
    const text = JSON.stringify(state);
    if (text === this.lastState) return;
    this.lastState = text;
    this.app.send({workspaceState:state});
  }
  show(id) {
    const number = this.assignments[id];
    if (number) this.desktop.switch(number);
  }
  step(viewer, direction) {
    const current = this.assignments[viewer.workspaceTile] || viewer.workspacePlaced;
    if (!Number.isInteger(current) || ![-1, 1].includes(direction)) return;
    this.shortcut(viewer, Math.max(1, Math.min(this.desktop.limit, current + direction)));
  }
  shortcut(viewer, number) {
    if (!this.enabled || !Number.isInteger(number) || number < 1 || number > this.desktop.limit) return;
    viewer.setKeyboardCapture(false);
    this.desktop.switch(number);
    viewer.keyboardFocused = undefined;
  }
}
