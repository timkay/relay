import {editSSH} from './connections/ssh-editor.js';
import {loadProfiles,discoverProfiles,sshRoute} from './connections/ssh.js';
import { desktopPage } from './desktop-page.js';
import { ErrorWindow } from '../../js/nicotine/error-window.js';
import { keepAwakeDurations, relaySettings } from './settings.js';
import './remote/diagnostics.js';
import './remote/edge-dwell.js';
import { StallTiming } from './remote/stall-timing.js';
import { appHeaderBarDocument } from '../../js/nicotine/app-header/header.js';
import { dialogDocument } from '../../js/nicotine/dialog/document.js';
import { nativeRdpAvailable } from './rdp/javascript/transport.js';
import { rdpSupport } from './rdp/native.js';
import { rdpOptions, selectRdpOption } from './rdp/selection.js';
import { runSSHWorker } from '../../js/network/ssh/forward.js';
import { runRdpWorker } from './rdp/worker.js';
import { encodingOptions } from './remote/encoding-options.js';
import { WebViewWindow } from '../../js/nicotine/webview-window.js';
import { Storage } from '../../js/nicotine/storage.js';
import { File } from '../../js/nicotine/file.js';
import { Adapter } from './windows/desktop.js';
import { wakeForConnection } from './remote/wake.js';
import { AwakeHistory } from './remote/awake-history.js';
import { LocalDesktop } from './remote/local.js';
import { Network } from './connections/network.js';
import { RemoteWindow } from './remote/window.js';
import { ClipboardSharing } from './remote/clipboard-sharing.js';
import { CropWindows } from './remote/crop-window.js';
import { DetachedWindows } from './remote/detached-windows.js';
import { computers, validPreview } from './remote/config.js';
import { BoundedLog as ProtocolLog } from '../../js/nicotine/bounded-log.js';
import { watchApplication } from '../../js/nicotine/reload/reload.js';
import { TailscaleInventory } from './connections/tailscale.js';

export class Relay extends WebViewWindow {
  rdpAvailability() {
    const support = {...rdpSupport(), javascript:nativeRdpAvailable};
    return {...support, options:rdpOptions(support, this.adapter.rdpViewers?.())};
  }
  get backgroundOnClose() { return true; }
  get hasVisibleChildren() {
    return [...(this.viewers?.values() || [])].some(viewer => !viewer.closed && (viewer.remoteActive || viewer.sourceCrop));
  }
  constructor() {
    super({
      adapter: new Adapter(),
      id: 'relay',
      identifier: 'com.thingcontrol.relay',
      title: 'Relay',
      url: 'https://relay.nicotine.invalid/',
      page: () => {},
      documentHTML: '',
      chrome: 'custom',
      recoverWebView: true,
    });
    this.minimumWindowSize = [640, 500];
    this.state.width = 900;
    this.state.height = 700;
    this.viewers = new Map();
    this.edgeStrips = [];
    this.edgeDwell = new globalThis.RelayEdgeDwell((event, details) =>
      this.logDiagnostic?.(event, {category:'windows', ...details}));
    this.networkReachable = false;
  }
  get argumentDefinitions() {
    return {...super.argumentDefinitions, 'ssh-worker': {foreground:true}, 'rdp-worker': {value:'DESCRIPTORS', foreground:true},
      ...this.adapter.viewerArguments};
  }
  start() {
    if (this.options['qt-viewer-owner']) return this.adapter.runQtViewerOwner(this.options['qt-viewer-owner']);
    if (this.options['ssh-worker']) return runSSHWorker();
    if (this.options['rdp-worker']) return runRdpWorker(this.options['rdp-worker']);
    return super.start();
  }
  run() {
    if (this.options['self-test']) {
      this.check(computers([]).length === 0, 'Empty saved layout');
      console.log('Relay model self-test passed');
      return;
    }
    // Shared application bar: identity, layout, and native window gestures.
    const page = desktopPage(name => new File('./' + name).text());
    this.documentHTML = dialogDocument(appHeaderBarDocument(page, 'Relay', {windowControls: true}));
    this.prepare();
    this.crops = new CropWindows(this);
    this.detached = new DetachedWindows(this);
    const awakeHistoryPath = this.directory + '/awake-activity.json';
    let awakeHistory;
    try { awakeHistory = JSON.parse(this.readText(awakeHistoryPath) || '{}'); } catch (_) {}
    this.awakeHistory = new AwakeHistory(awakeHistory, entries =>
      this.writeText(awakeHistoryPath, JSON.stringify(entries) + '\n'));
    this.preferencesPath = `${this.directory}/settings.json`;
    try { this.relayPreferences = JSON.parse(this.readText(this.preferencesPath) || '{}'); }
    catch (_) { this.relayPreferences = {}; }
    try { this.sshProfiles = loadProfiles(this); }
    catch (error) { this.sshProfiles = new Map(); this.sshProfileError = error.message; }
    this.relayPreferences = {
      sshTrust: this.relayPreferences?.sshTrust || {},
      sshTunnels: Array.isArray(this.relayPreferences?.sshTunnels) ? this.relayPreferences.sshTunnels : [],
      sshEnabled: Array.isArray(this.relayPreferences?.sshEnabled) ?
        this.relayPreferences.sshEnabled.filter(host=>this.sshProfiles.has(host)) : [],
      workspaceMode: this.relayPreferences?.workspaceMode !== false, gtkAcceleration: this.relayPreferences?.gtkAcceleration !== false,
      gtkNvidiaBypass: this.relayPreferences?.gtkNvidiaBypass === true,
      qtAcceleration: this.relayPreferences?.qtAcceleration === true,
      keepRemoteAwake: this.relayPreferences?.keepRemoteAwake === true,
      keepAwakeMinutes: keepAwakeDurations.includes(this.relayPreferences?.keepAwakeMinutes) ? this.relayPreferences.keepAwakeMinutes : 0,
      localPointerDot: this.relayPreferences?.localPointerDot !== false,
      showLocalApps: this.relayPreferences?.showLocalApps !== false,
      shareClipboard: this.relayPreferences?.shareClipboard !== false,
      showClipboard: this.relayPreferences?.showClipboard !== false,
      showSentKeys: this.relayPreferences?.showSentKeys !== false,
      showAudioBuffer: this.relayPreferences?.showAudioBuffer === true,
      showEncoding: this.relayPreferences?.showEncoding === true,
      performanceLogging: this.debuggingEnabled?.() === true};
    globalThis.RelayDiagnostics.enabled = this.relayPreferences.performanceLogging;
    this.localDesktop = new LocalDesktop(this);
    this.clipboardSharing = new ClipboardSharing(this);
    this.passwordPath = `${this.directory}/passwords.json`;
    try { this.passwords = JSON.parse(this.readText(this.passwordPath) || '{}'); }
    catch (_) { this.passwords = {}; }
    if (!this.passwords || typeof this.passwords !== 'object' || Array.isArray(this.passwords)) this.passwords = {};
    this.passwords = Object.assign(Object.create(null), this.passwords);
    try { this.computers = computers(JSON.parse(this.readText(`${this.directory}/computers.json`) || '[]')); }
    catch (_) { this.computers = []; }
    this.sleepingRemotes = new Map();
    this.pendingWake = new Map();
    this.sleepPath = this.directory + '/sleeping-remotes.json';
    if (this.relayPreferences.keepRemoteAwake && this.relayPreferences.keepAwakeMinutes > 0) {
      let saved;
      try { saved = JSON.parse(this.readText(this.sleepPath) || '[]'); } catch (_) {}
      if (Array.isArray(saved)) for (const computer of this.computers) {
        if (saved.includes(computer.id) && computer.backend === 'apple' && this.savedPassword(computer))
          this.sleepingRemotes.set(computer.id, this.savedPassword(computer));
      }
    }
    this.discoveryAddresses = new Map();
    this.tailscale = new TailscaleInventory(this);
    this.removeDiscoveryDuplicates();
    this.tailscale.refresh();
    this.automaticConnections = new Set(this.computers.filter(computer => this.savedPassword(computer) !== null).map(computer => computer.id));
    this.previews = Object.create(null);
    this.previewPath = `${this.directory}/previews.json`;
    try {
      const stored = JSON.parse(this.readText(this.previewPath) || '{}');
      for (const {id} of this.tiles()) if (validPreview(stored?.[id])) this.previews[id] = stored[id];
    } catch (_) { /* Keep tiles usable when the optional preview cache is unreadable. */ }
    this.stallTiming = new StallTiming(this);
    for (const name of ['updatePreview', 'savePreviews', 'logProtocol', 'send'])
      this.stallTiming.wrap(this, name, 'app.' + name);
    this.stallTiming.wrap(this, 'handleMessage', () => 'app.message.' + (this.stallAction || 'other'));
    this.stallTiming.wrap(this.localDesktop, 'poll', 'desktop.poll');
    this.stallTiming.wrap(this.clipboardSharing, 'poll', 'clipboard.poll');
    for (const name of ['pollRemoteWindows', 'remoteKeyboardFocused', 'captureRemoteKeyboard',
      'moveRemoteWindow', 'fullscreenRemoteWindow', 'focusRemoteWindow'])
      this.stallTiming.wrap(this.adapter, name, 'windows.' + name);
    this.stallTiming.wrap(Network.prototype, 'poll', 'network.poll');
    for (const name of ['tick', 'send', 'slide', 'hide', 'setKeyboardCapture'])
      this.stallTiming.wrap(RemoteWindow.prototype, name, 'viewer.' + name);
    this.stallTiming.wrap(RemoteWindow.prototype, 'handleMessage', 'viewer.message');
    try {
      this.adapter.runWebView(this);
    } finally {
      this.closing = true;
      this.awakeHistory.flush(true);
      this.edgeDwell.cancel();
      this.clipboardSharing?.close();
      this.detached.shutdown();
      this.crops.shutdown();
      for (const viewer of this.viewers.values()) viewer.setKeyboardCapture(false);
      this.adapter.closeRelayWindows?.();
      for (const viewer of this.viewers.values()) viewer.dispose?.();
      this.workspaces?.desktop.close?.();
      this.network?.shutdown();
      this.tailscale?.close();
    }
  }
  syncPerformanceLogging() {
    const enabled = this.debuggingEnabled?.() === true;
    if (enabled === this.relayPreferences.performanceLogging) return;
    this.relayPreferences.performanceLogging = enabled;
    globalThis.RelayDiagnostics.enabled = enabled;
    for (const client of this.network?.bridge?.clients.values() || [])
      client.media?.setPerformanceLogging(enabled);
    for (const viewer of this.viewers.values()) viewer.send({performanceLogging:enabled});
    this.send({settings:this.settings()});
  }
  logProtocol(computer, summary) {
    const event = summary?.event || '';
    const category = /\b(?:key|keyboard|pointer|cursor|wheel|button|shortcut|input)\b/.test(event) ? 'input'
      : /\b(?:window|viewer|strip|geometry|screen-layout|edge)\b/.test(event) ? 'windows'
      : /\b(?:video|audio|media|frame|framebuffer|keyframe|decoder|encoding|graphics|preview|rate|receiving)\b/.test(event) ? 'media' : 'connections';
    const videoFailure = event === 'apple-video-failure-snapshot' || event === 'qt-viewer-exit-error';
    const basic = videoFailure || event === 'rdp-first-image' || /(?:error|failed|timeout)/.test(event);
    if (!basic && !this.debuggingEnabled?.(category)) return;
    if (!globalThis.RelayDiagnostics.shouldLog(summary?.event)) return;
    const entry = {time: new Date().toISOString(), computer: computer.id, host: computer.host, port: computer.port};
    for (const key of ['event', 'transport', 'edge', 'reason', 'version', 'encoding', 'authentication', 'width', 'height', 'logicalWidth', 'logicalHeight', 'scale', 'receivedBytes', 'mbps', 'averageMbps', 'fps', 'frames', 'rectangles', 'keyEvents', 'pointerEvents', 'inputDuringDecode', 'paintedPixels', 'paintX', 'paintY', 'paintWidth', 'paintHeight', 'browserFocused', 'canvasFocused', 'viewportWidth', 'viewportHeight', 'canvasX', 'canvasY', 'canvasWidth', 'canvasHeight', 'framebufferWidth', 'framebufferHeight']) {
      if (typeof summary?.[key] === 'number' || typeof summary?.[key] === 'string') entry[key] = summary[key];
    }
    Object.assign(entry, this.network?.inputSummary(computer.id));
    const {event: protocolEvent, ...details} = entry;
    this.logDiagnostic?.('relay-' + protocolEvent, {category, ...details});
    try {
      this.protocolLog ??= new ProtocolLog(`${this.directory}/vnc-protocol.log`);
      this.protocolLog.append(entry);
      if (videoFailure) {
        this.videoFailureLog ??= new ProtocolLog(`${this.directory}/video-failures.jsonl`);
        this.videoFailureLog.append(entry);
      }
    } catch (error) {
      if (!this.protocolLogError) console.log('Relay protocol log: ' + error.message);
      this.protocolLogError = true;
    }
  }
  recordDiscoveryAddress(hostName, address, ttl) {
    // The peer can have an active tunnel address and a different LAN address.
    const name = String(hostName).toLowerCase().replace(/\.$/, '');
    if (!this.computers.some(item => item.host.toLowerCase().replace(/\.$/, '') === name) ||
        !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) || !Number.isInteger(ttl)) return;
    const now = Date.now();
    for (const [host, addresses] of this.discoveryAddresses) {
      for (const [ip, expiry] of addresses) if (expiry <= now) addresses.delete(ip);
      if (!addresses.size) this.discoveryAddresses.delete(host);
    }
    const addresses = this.discoveryAddresses.get(name) || new Map();
    // Keep the most recent reply last, even when renewing an existing entry.
    addresses.delete(address);
    if (ttl > 0) addresses.set(address, now + Math.min(120, ttl) * 1000);
    this.discoveryAddresses.set(name, addresses);
    if (this.removeDiscoveryDuplicates()) this.send({remoteComputers:this.computers});
  }
  removeDiscoveryDuplicates() {
    const replacements = globalThis.RelayComputerIdentity.discoveryDuplicates(this.computers, id =>
      this.viewers.has(id) || Object.hasOwn(this.passwords, id) ||
      this.crops.records.some(record => record.computer === id), this.tailscale?.links, this.discoveryAddresses);
    if (!replacements.length) return false;
    const removed = new Set(replacements.map(item => item.previous));
    this.computers = this.computers.filter(item => !removed.has(item.id));
    this.writeText(`${this.directory}/computers.json`, JSON.stringify(this.computers) + '\n');
    return true;
  }
  savedPassword(computer) {
    const record = this.passwords[computer.id];
    if ((record?.backend || 'vnc') !== computer.backend || ['apple', 'rdp'].includes(computer.backend) && record?.username !== computer.username || computer.security && (record?.username || '') !== computer.username) return null;
    if (computer.backend === 'apple' && !record?.password) return null;
    return record && record.sshHost === computer.sshHost && record.host === computer.host && record.port === computer.port && typeof record.password === 'string' && record.password.length <= 4096 ? record.password : null;
  }
  savePasswords() {
    // Storage writes atomically with mode 0600 on POSIX; Windows inherits user-folder permissions.
    new Storage().writeText(this.passwordPath, JSON.stringify(this.passwords) + '\n');
  }
  savePreviews() {
    try { new Storage().writeText(this.previewPath, JSON.stringify(this.previews) + '\n'); }
    catch (error) { console.log('Relay could not save tile previews: ' + error.message); }
  }
  updatePreview(id, image, computer) {
    const detailed = this.relayPreferences.performanceLogging;
    const started = detailed ? performance.now() : 0, startedAt = detailed ? Date.now() : 0;
    if (!this.tiles().some(tile => tile.id === id) || !validPreview(image) || this.previews[id] === image) return;
    this.previews[id] = image;
    this.notify({remotePreview: {id, image}});
    const notified = detailed ? performance.now() : 0;
    this.savePreviews();
    const saved = detailed ? performance.now() : 0;
    if (detailed && computer) this.logProtocol(computer, {event: 'tile-preview-host-timing', reason: JSON.stringify({
      startedAt, notifyMs: notified - started, saveMs: saved - notified, totalMs: saved - started})});
  }
  notify(value) {
    if (this.closing) return;
    if (value.network?.state === 'error') {
      const viewer = this.viewers.get(value.network.id);
      if (viewer?.controlParked || viewer?.resumeMediaPending) {
        viewer.controlFailed = true;
        this.logProtocol(viewer.computer, {event:'apple-idle-control-failed',reason:value.network.detail});
        return;
      }
    }
    if (value.network?.state === 'error' && this.pendingWake.has(value.network.id)) {
      const viewer = this.viewers.get(value.network.id);
      if (viewer?.wakePresented) {
        const wake = this.pendingWake.get(value.network.id);
        if (viewer.wakeFailure || viewer.wakeCancelled) return;
        if (value.network.retryable !== false && Date.now() < wake.deadline) {
          // The Wi-Fi and screen-sharing service can return at different times.
          // Coalesce the transport failure and its socket-close notification.
          if (!wake.retryAt) {
            wake.lastError = value.network.detail;
            wake.retryAt = Date.now() + 3000;
          }
        } else viewer.showWakeFailure(value.network.detail);
        return;
      }
      // If the viewer itself could not open, use the tile's ordinary error UI.
      // A background retry must never acquire this presentation request.
      const wake = this.pendingWake.get(value.network.id);
      this.pendingWake.delete(value.network.id);
      if (wake.previous && this.activeViewer === wake.previous) {
        wake.previous.keyboardWanted = true;
        wake.previous.send({resume:true});
      }
    }
    if (value.remoteViewerProtocol) {
      const {id, encoding, implementation, pending} = value.remoteViewerProtocol;
      const viewer = this.viewers.get(id);
      if (viewer) Object.assign(viewer.layoutState, {encoding, implementation, protocolPending: pending});
    }
    if (value.remoteViewerProgress) {
      const {id, size, encoding, fallback} = value.remoteViewerProgress;
      const viewer = this.viewers.get(id);
      if (viewer) {
        Object.assign(viewer.layoutState, {size, loading: true, fallback});
        if (!viewer.layoutState.protocolPending) viewer.layoutState.encoding = encoding;
      }
    }
    if (this.evaluate) this.evaluate(`window.relayReceive(${JSON.stringify(value)});`);
  }
  send(value) {
    if (this.closing) return;
    if (value.remoteAddress) {
      const viewer = this.viewers.get(value.remoteAddress.id);
      if (viewer) viewer.layoutState.address = value.remoteAddress.address;
    }
    if (value.network && value.network.id !== 'discovery' && this.viewers.has(value.network.id)) {
      this.viewers.get(value.network.id).send(value);
      return;
    }
    if (this.evaluate) this.evaluate(`window.relayReceive(${JSON.stringify(value)});`);
  }
  confirmNetworkReachability() {
    if (this.networkReachable) return;
    this.networkReachable = true;
    this.send({networkReachable: true});
  }
  refreshEdgeStrips() {
    const signature = JSON.stringify([this.workspaces?.enabled, !!this.activeViewer, this.edgeStrips, this.edgeTargets]);
    if (signature !== this.edgeDwellSignature) {
      this.edgeDwell.cancel();
      this.edgeDwellSignature = signature;
    }
    const edges = this.workspaces?.enabled || this.activeViewer ? [] : this.edgeStrips;
    const sleepingTiles = new Set(this.tiles().filter(tile =>
      (this.sleepingRemotes?.has(tile.connectionId || tile.id) || this.waitingForWakeWindow(tile.connectionId || tile.id))).map(tile => tile.id));
    const sleeping = edges.filter(edge => sleepingTiles.has(this.edgeTargets?.[edge]));
    this.adapter.setEdgeStrips(this, edges, sleeping);
    const active = this.activeViewer;
    const coversDesktop = active && !active.partialDesktop && active.nativeVisibility !== false;
    for (const viewer of this.viewers.values()) {
      const covered = !!coversDesktop && viewer !== active;
      if (viewer.videoCovered === covered) continue;
      viewer.videoCovered = covered;
      viewer.send({coveredByRemote:covered});
    }
  }
  activateEdge(edge) {
    const offset = {left:[-1,0], right:[1,0], top:[0,-1], bottom:[0,1]}[edge];
    if (!offset || this.activeViewer) return;
    const tile = this.tiles().find(item => item.x === offset[0] && item.y === offset[1]);
    if (tile) {
      this.logProtocol(tile, {event:'edge-trigger',reason:edge});
      this.showViewer(tile.id, edge);
    }
  }
  tiles() { return globalThis.RelayDisplays.tiles(this.computers); }
  viewerForTile(id) {
    const tile = this.tiles().find(item => item.id === id);
    return tile && tile.available !== false ? this.viewers.get(tile.connectionId || id) : undefined;
  }
  updateScreens(viewer, size) {
    if (viewer.computer.backend === 'apple') return;
    const computer = this.computers.find(item => item.id === viewer.computer.id);
    if (!computer) return;
    const before = JSON.stringify([computer.screenLayout, computer.screens]);
    globalThis.RelayDisplays.update(this.computers, computer, size);
    if (before === JSON.stringify([computer.screenLayout, computer.screens])) return;
    this.writeText(`${this.directory}/computers.json`, JSON.stringify(this.computers) + '\n');
    this.logProtocol(computer, {event: 'screen-layout', width: size.width, height: size.height,
      reason: size.screens ? JSON.stringify(size.screens) : 'Server provides one combined desktop without screen boundaries.'});
    this.notify({remoteScreens: {id: computer.id, screenLayout: computer.screenLayout, screens: computer.screens}});
    this.updateViewerLayouts();
  }
  edgeTiles(tiles) {
    return tiles.filter(tile => {
      const id = tile.connectionId || tile.id;
      return tile.available !== false && (this.viewers.get(id)?.size || this.sleepingRemotes.has(id));
    });
  }
  updateViewerLayouts() {
    const tiles = this.tiles();
    const layout = {computers: [{id: 'local', name: this.localDesktop.name, x: 0, y: 0}, ...tiles],
      sleeping: tiles.filter(tile => this.sleepingRemotes.has(tile.connectionId || tile.id)).map(tile => tile.id),
      connected: this.edgeTiles(tiles).map(tile => tile.id)};
    for (const viewer of this.viewers.values()) {
      const computer = this.computers.find(computer => computer.id === viewer.computer.id) || viewer.computer;
      // A layout refresh may precede viewer-loaded. Keep the implementation
      // chosen for this live transport, while retaining Auto in saved settings.
      viewer.computer = viewer.rdpImplementation
        ? {...computer, rdpSelection:viewer.computer.rdpSelection, encodings:{...computer.encodings, rdp:viewer.rdpImplementation}}
        : computer;
      if (viewer.standby) continue;
      if (viewer.tile) viewer.tile = tiles.find(tile => tile.id === viewer.tile.id) || viewer.tile;
      viewer.send({layout, connection: viewer.computer});
    }
    this.detached.sync();
  }
  prepareSleepingWindows() {
    for (const [id, password] of this.sleepingRemotes) {
      if (this.viewers.has(id)) continue;
      const computer = this.computers.find(item => item.id === id);
      if (!computer) continue;
      try {
        const viewer = new RemoteWindow(this, computer, password, true);
        this.viewers.set(id, viewer);
        viewer.open();
      } catch (error) {
        this.closeViewer(id, false);
        this.logProtocol(computer, {event:'sleep-window-error', reason:error.message});
      }
    }
  }
  parkViewer(viewer, retainControl = false) {
    this.crops.disconnect(viewer);
    this.detached.disconnect(viewer);
    viewer.park(retainControl);
    this.sleepingRemotes.set(viewer.computer.id, viewer.password);
    this.publishSleep();
  }
  saveSleepingRemotes() {
    const ids = new Set([...this.sleepingRemotes.keys(), ...this.pendingWake.keys()]);
    this.writeText(this.sleepPath, JSON.stringify([...ids]) + '\n');
  }
  waitingForWakeWindow(id) {
    const wake = this.pendingWake?.get(id);
    return wake && !wake.painted;
  }
  sleepState() {
    return {sleepingRemotes: [...this.sleepingRemotes.keys()],
      waitingForWakeWindow: [...this.pendingWake.keys()].filter(id => this.waitingForWakeWindow(id))};
  }
  publishSleep() {
    this.saveSleepingRemotes();
    this.send(this.sleepState());
    this.refreshEdgeStrips();
    this.updateViewerLayouts();
  }
  sleepViewer(viewer) {
    const id = viewer.computer.id;
    const activity = this.awakeHistory.activity.get(id);
    if (this.viewers.get(id) !== viewer || !viewer.size || viewer.size.name === 'Relay Remote' ||
        viewer.computer.backend !== 'apple' || !this.relayPreferences.keepRemoteAwake ||
        !activity || this.relayPreferences.keepAwakeMinutes === 0 || Date.now() - activity < this.relayPreferences.keepAwakeMinutes * 60000 ||
        viewer.motion || this.activeViewer === viewer || this.pendingWake.has(id) ||
        viewer.sourceCrop && viewer.nativeVisibility !== false && !viewer.videoCovered) return;
    this.logProtocol(viewer.computer, {event:'remote-sleep',reason:'Keep-awake period expired while unused'});
    this.parkViewer(viewer, true);
  }
  wakeViewer(id, presentation) {
    if (!this.sleepingRemotes.has(id)) return;
    const password = this.sleepingRemotes.get(id);
    this.sleepingRemotes.delete(id);
    if (presentation) {
      presentation.started = Date.now();
      presentation.deadline = presentation.started + 90000;
      this.pendingWake.set(id, presentation);
      const viewer = this.viewers.get(id);
      if (viewer?.standby && viewer.pageReady) viewer.presentWake();
      if (presentation.previous) {
        presentation.previous.keyboardWanted = false;
        presentation.previous.setKeyboardCapture(false);
      }
    }
    this.publishSleep();
    this.send({wakeRemote:{id,password}});
  }
  restartApplication() {
    this.reloadMonitor ??= watchApplication(() => this.closeForReload());
    this.reloadMonitor.requested = true;
    this.closeForReload();
  }
  wakeWindowFailed(id, error, password) {
    const wake = this.pendingWake.get(id);
    if (!wake) return false;
    this.pendingWake.delete(id);
    this.sleepingRemotes.set(id, password);
    this.closeViewer(id, false);
    if (wake.previous && this.activeViewer === wake.previous) {
      wake.previous.keyboardWanted = true;
      wake.previous.send({resume:true});
    }
    this.publishSleep();
    new ErrorWindow(this.adapter, this.title, error).show(this);
    // A modal can consume the leave event that normally rearms the edge.
    this.edgeDwell.cancel();
    this.pendingEdge = null;
    this.adapter.resampleEdgePointers?.();
    return true;
  }
  cancelWake(viewer) {
    const id = viewer.computer.id;
    const wake = this.pendingWake.get(id);
    if (!wake || this.viewers.get(id) !== viewer) return;
    this.pendingWake.delete(id);
    this.logProtocol(viewer.computer, {event:'wake-cancelled',
      reason:(Date.now() - wake.started) + ' ms after activation; ' +
        (viewer.wakeFailure || wake.lastError || (viewer.resumeMediaPending ? 'waiting for retained media' : 'waiting for connection'))});
    this.parkViewer(viewer, (viewer.resumeMediaPending || viewer.controlParked) && !viewer.controlFailed);
    if (wake.previous && this.activeViewer === wake.previous) {
      wake.previous.keyboardWanted = true;
      wake.previous.send({resume:true});
      this.adapter.focusRemoteWindow(wake.previous);
    }
  }
  showViewer(id, edge, previous = null, inPlace = false) {
    const target = this.tiles().find(item => item.id === id);
    const connection = target?.connectionId || id;
    if (this.pendingWake.has(connection)) return;
    if (this.sleepingRemotes.has(connection)) {
      this.wakeViewer(connection, {id,edge,previous});
      return;
    }
    if (this.detached.show(id)) return;
    if (this.workspaces?.enabled) { this.workspaces.show(id); return; }
    const viewer = this.viewerForTile(id);
    if (!viewer?.size || this.activeViewer && this.activeViewer !== previous) return;
    // Displays on one connection reuse its decoder and native window.
    if (previous === viewer) { viewer.send({conceal: true}); viewer.hide(); }
    this.previousViewer = previous === viewer ? null : previous;
    this.activeViewer = viewer; this.refreshEdgeStrips();
    try {
      viewer.tile = target;
      viewer.show(edge, inPlace);
      this.refreshEdgeStrips();
      return inPlace;
    }
    catch (error) {
      viewer.hide(); this.activeViewer = previous; this.previousViewer = null;
      if (previous) { previous.keyboardWanted = true; previous.keyboardFocused = undefined; }
      previous?.send({resume: true}); this.refreshEdgeStrips();
      this.notify({error: error.message});
    }
  }
  closeViewer(id, notify = true) {
    this.network?.bridge?.close(id);
    const viewer = this.viewers.get(id);
    if (!viewer) { this.network?.close(id); return; }
    viewer.audioChannel?.close();
    viewer.shell?.close();
    this.crops.disconnect(viewer);
    viewer.setKeyboardCapture(false);
    this.viewers.delete(id);
    if (this.closing) { this.network?.close(id); return; }
    if (this.activeViewer === viewer) {
      this.activeViewer = null;
      if (this.previousViewer) { this.previousViewer.send({conceal: true}); this.previousViewer.hide(); this.previousViewer = null; }
      this.refreshEdgeStrips();
    }
    this.detached.disconnect(viewer);
    this.network?.close(id); viewer.closed = true; viewer.dispose?.();
    this.updateViewerLayouts();
    if (notify) this.send({remoteViewerClosed: {id}});
  }
  appSettings() { return relaySettings(this); }
  optionalComponents() {
    const freeRdp = rdpSupport();
    const tailscale = this.tailscale?.state;
    return [
      {id:'freerdp',name:'FreeRDP',status:freeRdp.available ? 'Available (' + freeRdp.version + ')'
        : nicotine.platform === 'windows' ? 'Unavailable on Windows' : freeRdp.reason},
      ...(this.adapter.optionalComponents?.() || []),
      {id:'tailscale',name:'Tailscale discovery',status:tailscale === 'ready' ? 'Available'
        : tailscale === 'failed' ? 'Unavailable' : 'Checking…'},
    ];
  }
  changeAppSetting(id, value) {
    if (id === 'ssh-tunnels') {
      this.settingsWindow?.close();
      this.reveal();
      return editSSH(this.network ??= new Network(this),{operation:'open'});
    }
    if (id.startsWith('ssh-profile-')) {
      const host = [...this.sshProfiles.keys()][Number(id.slice(12))];
      if (!host) return;
      const enabled = new Set(this.relayPreferences.sshEnabled);
      if (value) enabled.add(host);
      else enabled.delete(host);
      this.relayPreferences.sshEnabled = [...enabled];
      this.writeText(this.preferencesPath,JSON.stringify(this.relayPreferences)+'\n');
      this.sshProfiles.get(host).retryAt = 0;
      this.network ??= new Network(this);
      discoverProfiles(this.network);
      return;
    }
    if (id === 'qt-details') { this.settingsQtDetails = !this.settingsQtDetails; return; }
    this.handleMessage(JSON.stringify({action:id,enabled:value}));
  }
  settings() {
    return {
      workspaceMode: !!this.workspaces?.enabled,
      workspaceSupported: !!this.workspaces?.desktop.available,
      workspaceNote: this.workspaces?.desktop.available ? 'Super+number switches workspace. Ctrl+Shift+Escape returns to the local workspace.' : this.workspaces?.desktop.reason || 'Workspace control is unavailable on this desktop.',
      top: this.state.top,
      startup: this.login.enabled(),
      topSupported: this.windowCapabilities.alwaysOnTop,
      limitation: this.windowCapabilities.limitation,
      qtAcceleration: this.relayPreferences.qtAcceleration === true,
      gtkAcceleration: this.relayPreferences.gtkAcceleration,
      gtkNvidiaBypass: this.relayPreferences.gtkNvidiaBypass,
      keepRemoteAwake: this.relayPreferences.keepRemoteAwake,
      keepAwakeMinutes: this.relayPreferences.keepAwakeMinutes,
      localPointerDot: this.relayPreferences.localPointerDot,
      showLocalApps: this.relayPreferences.showLocalApps,
      shareClipboard: this.relayPreferences.shareClipboard,
      showClipboard: this.relayPreferences.showClipboard,
      showSentKeys: this.relayPreferences.showSentKeys,
      showAudioBuffer: this.relayPreferences.showAudioBuffer,
      showEncoding: this.relayPreferences.showEncoding,
      performanceLogging: this.relayPreferences.performanceLogging,
      gtkSupported: nicotine.platform === 'linux',
      restartRequired: nicotine.platform === 'linux' &&
        (this.relayPreferences.gtkAcceleration !== this.gtkAccelerationAtStartup ||
         this.relayPreferences.gtkNvidiaBypass !== this.gtkNvidiaBypassAtStartup),
      qt: this.adapter.qtSettings?.(),
    };
  }
  diagnosticState() {
    // Deliberate summary: credentials, preview pixels and bridge messages stay
    // out of failure reports. A live-session snapshot below has a different job.
    return {gtkAcceleration: this.gtkAccelerationAtStartup,
      gtkNvidiaBypass: this.gtkNvidiaBypassAtStartup, edgeStrips: this.edgeStrips,
      activeViewer: this.activeViewer?.computer.id,
      nativeWindowTick: this.adapter.remoteTick,
      callbackFailure: this.callbackFailure?.stack,
      clipboard: {status:this.clipboardSharing?.status, pending:!!this.clipboardSharing?.pending,
        viewer:this.clipboardSharing?.viewer?.computer.id, sentAt:this.clipboardSharing?.sentAt},
      computers: this.computers.map(({id, backend, protocol, port, x, y}) => ({id, backend, protocol, port, x, y})),
      viewers: [...this.viewers.values()].map(viewer => ({id: viewer.computer.id,
        size: viewer.size, encoding: viewer.layoutState.encoding, decoder: viewer.encodingChoice?.id,
        active: viewer.remoteActive, closed: viewer.closed, keyboardWanted:viewer.keyboardWanted,
        frame:viewer.frame, bounds:viewer.bounds, motion:viewer.motion,
        nativeFrame:viewer.windowAdapter?.frame, nativeVisible:viewer.windowAdapter?.visible,
        keyboardFocused:viewer.keyboardFocused, clipboard:viewer.clipboardStatus, rdpClipboard:viewer.rdpClipboard}))};
  }
  handleMessage(text) {
    let message;
    try {
      if (text.length > 20000) throw Error('Unexpectedly large window message');
      message = JSON.parse(text);
      // Record only known operation names, never message contents.
      this.stallAction = ['poll', 'protocol-log', 'ready', 'remote-preview', 'remote-save',
        'remote-viewer-create', 'remote-show', 'remote-write', 'remote-open'].includes(message.action)
        ? message.action : 'other';
      if (message.action !== 'poll' && message.action !== 'protocol-log') this.failureReports?.event(message.action);
      if (['ready', 'theme-background'].includes(message.action) && /^#[0-9a-f]{6}$/i.test(message.background))
        this.themeBackground = message.background;
      if (message.action === 'sshEdit') return editSSH(this.network ??= new Network(this),message);
      if (message.action === 'theme-background') return;
      if (message.action === 'ready') {
        this.network ??= new Network(this);
        discoverProfiles(this.network);
        this.localAddress = this.network.localAddress();
        const localHostname = this.localDesktop.name.replace(/\.local$/i, '') + '.local';
        const validLocalHostname = /^[a-z0-9-]+\.local$/i.test(localHostname) && localHostname.length <= 69;
        if (validLocalHostname && this.localAddress) this.network.discover('local-name');
        this.send({
          hello: true,
          networkReachable: this.networkReachable,
          rdpSupport: this.rdpAvailability(),
          encodingOptions: this.encodingOptions = encodingOptions(nicotine.platform, this.adapter.h264Options),
          remoteComputers: this.computers,
          remotePreviews: this.previews,
          remoteViewerSessions: [...this.viewers.values()].filter(viewer => !viewer.standby).map(viewer => ({...viewer.layoutState,
            id: viewer.computer.id, ready: Boolean(viewer.size), size: viewer.size || viewer.layoutState.size,
            fingerprint: viewer.computer.identity?.fingerprint,
            password: viewer.password, rdpImplementation: viewer.rdpImplementation,
            viewerBackend: viewer.viewerBackend})),
          ...this.sleepState(),
          savedConnections: [...this.automaticConnections],
          remoteViewerWindows: true,
          nativeRemotePolling: this.adapter.nativeRemotePolling === true,
          localNameProbe: validLocalHostname && this.localAddress ? {hostname: localHostname, address: this.localAddress} : undefined,
          localComputer: {name: this.localDesktop.name, hostname: this.localDesktop.name, host: this.localAddress},
          platform: nicotine.platform,
          settings: this.settings(),
        });
        // A replacement page needs the wallpaper and resolution even when the
        // desktop preferences have not changed since the previous page read them.
        this.localDesktop.path = undefined;
        this.localDesktop.resolution = undefined;
        this.localDesktop.nextPoll = 0;
      } else if (message.action === 'ui-restore-failed') {
        this.webViewRestoreFailed?.('Relay page could not apply its saved state');
      } else if (message.action === 'ui-restored') {
        this.webViewReady?.();
        this.prepareSleepingWindows();
      } else if (message.action === 'remote-awake-ready' || message.action === 'remote-user-input') {
        if (this.computers.some(computer => computer.id === message.id)) {
          if (message.action === 'remote-user-input') this.awakeHistory.input(message.id, Math.min(message.time, Date.now()));
          else this.send({remoteAwakeSince:{id:message.id,time:this.awakeHistory.connected(message.id)}});
        }
      } else if (message.action === 'poll') {
        this.awakeHistory.flush();
        this.syncPerformanceLogging();
        Native.profileFlush?.();
        this.network?.poll();
        this.tailscale?.poll();
        const now = Date.now();
        if (!this.adapter.nativeRemotePolling) {
          this.edgeDwell.tick(now);
          this.adapter.pollRemoteWindows?.(now);
          for (const viewer of this.viewers.values()) viewer.tick(now);
        }
        this.clipboardSharing?.poll(now);
        this.localDesktop.poll();
        this.send({pollComplete: true});
      } else if (message.action === 'remote-discovery-address') {
        this.recordDiscoveryAddress(message.hostName, message.address, message.ttl);
      } else if (message.action === 'remote-discovery-add') {
        const candidate = computers([message.computer])[0];
        if (candidate && candidate.discovered && this.computers.length < 12 && !this.computers.some(item => item.id === candidate.id)) {
          // Concurrent forwarded service replies can propose the same free cell.
          const taken = (x,y) => this.computers.some(item => item.x === x && item.y === y);
          if (taken(candidate.x,candidate.y)) {
            const cells = [[1,0],[-1,0],[0,-1],[0,1],[2,0],[-2,0],[0,-2],[0,2],[1,1],[-1,-1],[1,-1],[-1,1]];
            [candidate.x,candidate.y] = cells.find(([x,y])=>!taken(x,y));
          }
          this.computers.push(candidate);
          this.tailscale?.update();
          this.removeDiscoveryDuplicates();
          this.writeText(`${this.directory}/computers.json`, JSON.stringify(this.computers) + '\n');
        }
        this.send({remoteComputers:this.computers});
      } else if (message.action === 'remote-discovery-neighbor') {
        this.check(typeof message.token === 'string' && message.token.length <= 512 &&
          /^(?:\d{1,3}\.){3}\d{1,3}$/.test(message.address || '') &&
          message.address.split('.').every(part => Number(part) <= 255), 'Invalid discovery address');
        const macAddress = this.network?.neighborMac(message.address) || '';
        const candidate = message.computer && {...message.computer,
          identity:{...message.computer.identity, macAddress},
          lastAddress:{host:message.computer.host,address:message.address}};
        const existingId = candidate ? this.tailscale?.discoveryOwner(candidate) : '';
        this.send({discoveryNeighbor:{token:message.token,address:message.address,macAddress,existingId}});
      } else if (message.action === 'remote-neighbor') {
        const computer = this.computers.find(item => item.id === message.id);
        if (!computer || computer.host !== message.host ||
            !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(message.address || '')) return;
        const macAddress = this.network?.neighborMac(message.address);
        if (macAddress) this.send({remoteIdentity: {id:computer.id, host:computer.host,
          address:message.address, macAddress}});
      } else if (message.action === 'remote-save') {
        const nextComputers = computers(message.computers);
        for (const replacement of Array.isArray(message.replacements) ? message.replacements.slice(0, 12) : []) {
          const previous = this.computers.find(item => item.id === replacement.previous);
          const working = nextComputers.find(item => item.id === replacement.working);
          const viewer = working && this.viewers.get(working.id);
          const probe = this.rdpCertificateResult;
          const probed = working?.backend === 'rdp' && probe?.host === working.host &&
            probe.port === working.port && probe.fingerprint === working.identity?.fingerprint;
          if (previous && working && (viewer?.size || probed) && !nextComputers.some(item => item.id === previous.id) &&
              globalThis.RelayComputerIdentity.match(previous, working)) {
            const saved = this.passwords[previous.id];
            if (!this.passwords[working.id] && saved?.host === previous.host && saved.port === previous.port &&
                saved.username === working.username && saved.backend === working.backend &&
                globalThis.RelayComputerIdentity.match(previous, working) === 'server key') {
              this.passwords[working.id] = {...saved,host:working.host,port:working.port};
              if (this.automaticConnections.has(previous.id)) this.automaticConnections.add(working.id);
            }
            this.automaticConnections.delete(previous.id);
            this.crops.reassign(previous.id, working.id);
            this.logProtocol(working, {event:'stale-endpoint-removed',
              reason:previous.host + ':' + previous.port + ' matched by ' + globalThis.RelayComputerIdentity.match(previous, working)});
          }
        }
        for (const move of Array.isArray(message.macMoves) ? message.macMoves.slice(0,12) : []) {
          const previous = this.computers.find(item => item.id === move.id);
          const next = nextComputers.find(item => item.id === move.id);
          const mac = globalThis.RelayComputerIdentity.macAddress(move.macAddress);
          this.check(previous && next && mac &&
            globalThis.RelayComputerIdentity.evidence(previous).macAddress === mac &&
            this.network?.neighborMac(move.address) === mac &&
            previous.host === move.previousHost && next.host === move.address &&
            previous.port === next.port && previous.protocol === next.protocol &&
            previous.backend === next.backend, 'Device address change could not be verified');
          if (previous.serverKey?.host === previous.host) this.check(
            next.serverKey?.fingerprint === previous.serverKey.fingerprint &&
            next.serverKey.host === next.host, 'Device address change lost its saved server key');
          const saved = this.passwords[move.id];
          if (saved?.host === previous.host && saved.port === previous.port) saved.host = next.host;
        }
        for (const id of this.detached.retryPresentations.keys()) {
          const before = this.computers.find(item => item.id === id);
          const after = nextComputers.find(item => item.id === id);
          if (!after || before?.sshHost !== after.sshHost || before?.backend !== after.backend || before?.port !== after.port || before?.host !== after.host)
            this.detached.retryPresentations.delete(id);
        }
        this.computers = nextComputers;
        this.tailscale?.update();
        const consolidated = this.removeDiscoveryDuplicates();
        this.writeText(`${this.directory}/computers.json`, JSON.stringify(this.computers) + '\n');
        for (const id of Object.keys(this.passwords)) if (!this.computers.some(computer => computer.id === id)) delete this.passwords[id];
        this.savePasswords();
        if (message.replacements?.length) for (const viewer of this.viewers.values()) if (viewer.size) this.crops.restore(viewer);
        const removed = Object.keys(this.previews).filter(id => !this.tiles().some(tile => tile.id === id));
        for (const id of removed) delete this.previews[id];
        if (removed.length) this.savePreviews();
        this.updateViewerLayouts();
        if (consolidated) this.send({remoteComputers:this.computers});
      } else if (message.action === 'protocol-log') {
        const computer = this.computers.find(item => item.id === message.id);
        if (computer) this.logProtocol(computer, message.summary);
      } else if (message.action === 'remote-sharing-mode') {
        this.network?.readSharingGreeting(message);
      } else if (message.action === 'remote-rdp-support') {
        this.send({rdpSupport:this.rdpAvailability()});
      } else if (message.action === 'remote-rdp-certificate') {
        this.check(typeof message.request === 'string' && message.request.length < 100, 'Invalid certificate check');
        this.rdpCertificateResult = null;
        if (message.cancel === true) { this.network?.close('rdp-certificate-check'); return; }
        const support = rdpSupport();
        this.check(support.available || nativeRdpAvailable, support.reason);
        const {request, host, port} = message;
        const computer = this.computers.find(item => item.id === message.computerId);
        const sshHost = computer?.sshHost;
        let endpoint = {host,port};
        if (sshHost) {
          try { endpoint = sshRoute(this.network,{sshHost,host,port}); }
          catch (error) {
            this.send({remoteRdpCertificate:{request,host,port,detail:error.message}});
            return;
          }
        }
        this.network.probeRdpCertificate(endpoint.host, endpoint.port, result => {
          this.rdpCertificateResult = {request,host,port,sshHost,...result};
          this.send({remoteRdpCertificate:{request,host,port,...result}});
        }, !support.available && nativeRdpAvailable);
      } else if (message.action === 'remote-accept-key') {
        const computer = this.computers.find(item => item.id === message.id);
        if (message.request) {
          const result = this.rdpCertificateResult;
          this.check(computer?.backend === 'rdp' && result?.request === message.request &&
            computer.sshHost === result.sshHost && computer.host === result.host && computer.port === result.port &&
            /^[a-f0-9]{64}$/.test(result.fingerprint || ''), 'Certificate check no longer matches this address');
          this.pendingServerKeys ??= new Map();
          this.pendingServerKeys.set(computer.id, {host:result.host,port:result.port,fingerprint:result.fingerprint});
        }
        const key = this.pendingServerKeys?.get(message.id);
        this.check(computer && key && computer.host === key.host && computer.port === key.port, 'No replacement key for this address');
        if (computer.backend === 'rdp') globalThis.RelayComputerIdentity.rememberRdpKey(computer, key);
        else computer.serverKey = key;
        this.pendingServerKeys.delete(computer.id);
        this.writeText(`${this.directory}/computers.json`, JSON.stringify(this.computers) + '\n');
        this.notify({remoteKeyAccepted: {id: computer.id, serverKey: key, probe:!!message.request}});
      } else if (message.action === 'remote-password-save') {
        const computer = this.computers.find(item => item.id === message.id && ['vnc', 'rdp'].includes(item.protocol));
        this.check(computer && typeof message.password === 'string' && message.password.length <= 4096, 'Invalid saved password');
        this.check(message.remember !== true || computer.backend !== 'apple' || message.password, 'Enter the remote account password');
        if (message.remember === true) this.passwords[computer.id] = {sshHost:computer.sshHost, host: computer.host, port: computer.port, backend: computer.backend, username: computer.username, password: message.password};
        else delete this.passwords[computer.id];
        if (message.remember === true) this.automaticConnections.add(computer.id);
        else this.automaticConnections.delete(computer.id);
        this.savePasswords();
        if (this.sleepingRemotes.delete(computer.id)) this.publishSleep();
      } else if (message.action === 'remote-password-read') {
        const computer = this.computers.find(item => item.id === message.id);
        if (computer) this.send({savedPassword: {id: computer.id, backend: computer.backend, username: computer.username, password: this.savedPassword(computer), automatic: message.automatic === true}});
      } else if (message.action === 'remote-viewer-create') {
        if (this.sleepingRemotes.has(message.id)) return;
        const computer = this.computers.find(item => item.id === message.id);
        if (computer?.sshHost) sshRoute(this.network,computer);
        this.check(['vnc', 'rdp'].includes(computer?.protocol) && typeof message.password === 'string' && message.password.length <= 4096, 'Invalid VNC viewer');
        const rdpSelection = computer.backend === 'rdp'
          ? selectRdpOption(this.rdpAvailability().options, computer.encodings?.rdp) : null;
        const javascriptRdp = rdpSelection?.implementation === 'JavaScript';
        this.check(!['apple', 'rdp'].includes(computer.backend) || computer.username, 'Enter the remote account name');
        this.check(!['apple', 'rdp'].includes(computer.backend) || message.password, 'Enter the remote account password');
        const parked = this.viewers.get(computer.id);
        if (parked?.wakePresented && (parked.wakeFailure || parked.wakeCancelled)) return;
        const sameRoute = parked?.computer.host === computer.host &&
          parked.computer.port === computer.port && parked.computer.sshHost === computer.sshHost;
        if (sameRoute && parked.standby && parked.controlParked && !parked.controlFailed && parked.password === message.password &&
            parked.computer.backend === computer.backend && parked.computer.encodings?.apple === computer.encodings?.apple) {
          parked.resumeMedia();
          return;
        }
        if (!computer.sshHost) wakeForConnection(this.network, computer, this.tailscale.addresses(computer));
        if (sameRoute && parked.standby && computer.backend === 'apple' && parked.computer.encodings?.apple === computer.encodings?.apple) {
          if (!message.retry) this.tailscale?.reset(computer.id);
          if (parked.controlParked) parked.releaseControl(parked.wakePresented);
          parked.controlFailed = false;
          parked.reconnect(computer, message.password);
          return;
        }
        this.closeViewer(message.id, false);
        if (!message.retry) this.tailscale?.reset(computer.id);
        const selected = rdpSelection ? {...computer, rdpSelection,
          encodings:{...computer.encodings,rdp:rdpSelection.implementation}} : computer;
        const create = () => {
          try {
            const viewer = new RemoteWindow(this, selected, message.password);
            viewer.manualConnect = message.manual === true;
            this.viewers.set(computer.id, viewer); viewer.open();
          } catch (error) {
            if (this.wakeWindowFailed(computer.id, error, message.password)) return;
            this.closeViewer(computer.id, false);
            this.notify({network: {id: computer.id, state: 'error',
              detail: error.message, retryable: error.retryable}});
          }
        };
        // The worker or socket remains alive until its viewer attaches.
        // JavaScript RDP has a separate transport and retains its existing path.
        // An explicit wake owns a visible viewer from the start. Its loopback
        // bridge opens the remote socket. Background attempts still probe first.
        if (javascriptRdp || this.pendingWake.has(computer.id) && !message.retry) create();
        else this.network.connectViewer({...selected, password: message.password}, create);
      } else if (message.action === 'remote-show') {
        this.check(['left', 'right', 'top', 'bottom'].includes(message.edge), 'Invalid entry edge');
        this.showViewer(message.id, message.edge);
      } else if (message.action === 'network-response') {
        this.confirmNetworkReachability();
      } else if (message.action === 'remote-discover') {
        this.network ??= new Network(this);
        this.network.discover();
        this.tailscale?.refresh();
      } else if (message.action === 'remote-open') {
        const computer = this.computers.find(item => item.id === message.id);
        this.check(computer && computer.protocol === 'vnc', 'Unknown VNC computer');
        this.network ??= new Network(this);
        if (!computer.sshHost) wakeForConnection(this.network, computer, this.tailscale.addresses(computer));
        const endpoint = computer.sshHost ? sshRoute(this.network,computer) : this.tailscale.endpoint(computer);
        this.network.open(computer.id, endpoint.host, endpoint.port);
      } else if (message.action === 'remote-write') this.network?.write(message.id, message.data, message.inputType);
      else if (message.action === 'remote-close') {
        // Stop cancels the timer, not the user's last View choice. A later
        // manual Connect must also restore a window lost during an outage.
        this.detached.rememberForRetry(message.id);
        if (!message.retry) this.pendingWake.delete(message.id);
        if (this.sleepingRemotes.has(message.id)) return;
        if (message.retry !== true) {
          this.automaticConnections.delete(message.id);
        }
        this.closeViewer(message.id, message.retry !== true);
      }
      else if (message.action === 'remote-arm') {
        this.check(Array.isArray(message.edges) && message.edges.every(edge => ['left', 'right', 'top', 'bottom'].includes(edge)), 'Invalid edges');
        this.edgeStrips = message.edges;
        this.edgeTargets = Object.fromEntries(message.edges.map(edge => [edge,
          this.tiles().find(tile => tile.id === message.targets?.[edge])?.id]));
        this.refreshEdgeStrips();
      } else if (message.action === 'workspace-mode') {
        this.check(typeof message.enabled === 'boolean' && this.workspaces?.desktop.available, 'Workspace control unavailable');
        this.relayPreferences.workspaceMode = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        this.workspaces.next = 0; this.workspaces.tick(Date.now());
        this.send({settings:this.settings()});
      } else if (message.action === 'top') {
        const next = !this.state.top;
        this.setTopmost(next);
        this.state.top = next;
        this.save();
        this.send({ settings: this.settings() });
      } else if (message.action === 'startup') {
        this.login.set(!this.login.enabled());
        this.send({ settings: this.settings() });
      } else if (message.action === 'disable-qt-acceleration') {
        this.check(nicotine.platform === 'linux' && typeof message.enabled === 'boolean', 'Invalid Qt rendering preference');
        this.relayPreferences.qtAcceleration = !message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        this.send({settings: this.settings()});
      } else if (message.action === 'disable-gtk-acceleration' || message.action === 'gtk-nvidia-bypass') {
        this.check(nicotine.platform === 'linux' && typeof message.enabled === 'boolean', 'Invalid rendering preference');
        const preference = message.action === 'disable-gtk-acceleration' ? 'gtkAcceleration' : 'gtkNvidiaBypass';
        this.relayPreferences[preference] = preference === 'gtkAcceleration' ? !message.enabled : message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        this.send({settings: this.settings()});
      } else if (message.action === 'share-clipboard') {
        this.check(typeof message.enabled === 'boolean', 'Invalid clipboard preference');
        this.relayPreferences.shareClipboard = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) viewer.send({shareClipboard: message.enabled});
        this.clipboardSharing.poll(Date.now());
        this.send({settings: this.settings()});
      } else if (message.action === 'show-clipboard') {
        this.check(typeof message.enabled === 'boolean', 'Invalid clipboard display preference');
        this.relayPreferences.showClipboard = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) viewer.send({showClipboard: message.enabled});
        this.send({settings: this.settings()});
      } else if (message.action === 'show-sent-keys') {
        this.check(typeof message.enabled === 'boolean', 'Invalid key display preference');
        this.relayPreferences.showSentKeys = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) viewer.send({showSentKeys: message.enabled});
        this.send({settings: this.settings()});
      } else if (message.action === 'show-encoding') {
        this.check(typeof message.enabled === 'boolean', 'Invalid encoding display preference');
        this.relayPreferences.showEncoding = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) viewer.send({showEncoding: message.enabled});
        this.send({settings: this.settings()});
      } else if (message.action === 'show-audio-buffer') {
        this.check(typeof message.enabled === 'boolean', 'Invalid audio buffer display preference');
        this.relayPreferences.showAudioBuffer = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) viewer.send({showAudioBuffer: message.enabled});
        this.send({settings: this.settings()});
      } else if (message.action === 'show-local-apps') {
        this.check(typeof message.enabled === 'boolean', 'Invalid window stacking preference');
        this.relayPreferences.showLocalApps = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) {
          if (viewer.remoteActive && !viewer.sourceCrop && !viewer.motion)
            this.adapter.fullscreenRemoteWindow(viewer, true);
        }
        this.send({settings: this.settings()});
      } else if (message.action === 'keep-remote-awake' || message.action === 'keep-awake-minutes') {
        if (message.action === 'keep-remote-awake') {
          this.check(typeof message.enabled === 'boolean', 'Invalid keep-awake preference');
          this.relayPreferences.keepRemoteAwake = message.enabled;
        } else {
          const minutes = typeof message.enabled === 'string' && message.enabled.trim() ? Number(message.enabled) : NaN;
          this.check(keepAwakeDurations.includes(minutes), 'Invalid keep-awake duration');
          this.relayPreferences.keepAwakeMinutes = minutes;
        }
        if (!this.relayPreferences.keepRemoteAwake || this.relayPreferences.keepAwakeMinutes === 0)
          for (const id of [...this.sleepingRemotes.keys()]) this.wakeViewer(id);
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) viewer.send({keepRemoteAwake:this.relayPreferences.keepRemoteAwake, keepAwakeMinutes:this.relayPreferences.keepAwakeMinutes});
        this.send({settings: this.settings()});
      } else if (message.action === 'local-pointer-dot') {
        this.check(typeof message.enabled === 'boolean', 'Invalid pointer preference');
        this.relayPreferences.localPointerDot = message.enabled;
        new Storage().writeText(this.preferencesPath, JSON.stringify(this.relayPreferences) + '\n');
        for (const viewer of this.viewers.values()) viewer.send({localPointerDot: message.enabled});
        this.send({settings: this.settings()});
      } else if (message.action === 'restart-relay') {
        this.restartApplication();
      } else if (message.action === 'install-qt') {
        this.adapter.installQt?.(this);
      }
    } catch (error) {
      const detail = error.message || String(error);
      if (message?.action === 'ready') {
        this.failureReports?.event('ui-initialization-failed');
        this.webViewRestoreFailed?.('Relay could not initialize the replacement page');
      }
      if (message?.action === 'remote-viewer-create') {
        this.closeViewer(message.id, false);
        this.notify({network: {id: message.id, state: 'error', detail, retryable: error.retryable}});
      } else if (message?.action === 'remote-show') {
        this.activeViewer?.hide(); this.activeViewer = null; this.refreshEdgeStrips();
        this.notify({error: detail});
      } else if (['remote-open', 'remote-write'].includes(message?.action)) {
        this.network?.close(message.id);
        this.send({network: {id: message.id, state: 'error', detail}});
      } else this.send({error: detail, pollComplete: message?.action === 'poll'});
    }
  }
}
new Relay().start();
