import { validEncoding } from './encoding-options.js';
import './displays.js';
import './sizing.js';
import './identity.js';
// Endpoint and placement metadata. Passwords are stored separately, bound to an endpoint.
export function validPreview(image) {
  return typeof image === 'string' && image.length <= 16000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image);
}

export function computers(value) {
  if (!Array.isArray(value) || value.length > 12) throw Error('Invalid computer layout');
  const result = [], ids = new Set(), cells = new Set(['0,0']);
  for (const item of value) {
    if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 255 || item.id === 'discovery' || item.id === 'local' || ids.has(item.id)) throw Error('Invalid computer identity');
    if (!['vnc', 'rdp', 'none'].includes(item.protocol)) throw Error('Unsupported remote protocol');
    const backend = item.protocol === 'rdp' ? 'rdp' : item.backend || 'vnc';
    if (!['vnc', 'apple', 'rdp'].includes(backend)) throw Error('Unsupported connection mode');
    const displayScales = {}, windowDisplayModes = {}, nativeResolutions = {};
    const encodings = {};
    for (const mode of ['vnc', 'apple', 'rdp']) {
      const nativeSize = item.nativeResolutions?.[mode];
      if (nativeSize && [nativeSize.width,nativeSize.height].every(value => Number.isInteger(value) && value >= 64 && value <= 8192))
        nativeResolutions[mode] = {width:nativeSize.width,height:nativeSize.height};
      const scale = item.displayScales?.[mode];
      if ([-1, 0, 1, 2].includes(scale)) displayScales[mode] = scale;
      const windowMode = item.windowDisplayModes?.[mode];
      if (['local','native','fit'].includes(windowMode)) windowDisplayModes[mode] = windowMode === 'native' ? 'local' : windowMode;
      if (validEncoding(mode, item.encodings?.[mode])) encodings[mode] = item.encodings[mode];
    }
    const username = typeof item.username === 'string' ? item.username.trim() : '';
    if (username.length > 100 || username.includes('\0')) throw Error('Invalid remote account name');
    if (typeof item.host !== 'string' || !item.host || item.host.length > 253 || /[\s\0]/.test(item.host)) throw Error('Invalid remote host');
    if (!Number.isInteger(item.port) || item.port < 1 || item.port > 65535) throw Error('Invalid remote port');
    if (![item.x, item.y].every(number => Number.isInteger(number) && Math.abs(number) <= globalThis.RelayDisplays.positionLimit)) throw Error('Invalid computer position');
    ids.add(item.id);
    let screens;
    if (item.screens !== undefined) {
      if (!Array.isArray(item.screens) || item.screens.length > 24) throw Error('Invalid saved display layout');
      const screenIds = new Set();
      screens = item.screens.map(screen => {
        const geometry = globalThis.RelayDisplays.validate([screen], 65535, 65535)[0];
        if (screenIds.has(screen.id) || !Number.isInteger(screen.number) || screen.number < 1 ||
            ![screen.column, screen.row].every(value => Number.isInteger(value) && Math.abs(value) <= globalThis.RelayDisplays.positionLimit)) throw Error('Invalid saved display placement');
        screenIds.add(screen.id);
        return {...geometry, number: screen.number, column: screen.column, row: screen.row,
          scale: [-1, 0, 1, 2].includes(screen.scale) ? screen.scale : undefined,
          hidden: screen.hidden === true, available: screen.available !== false};
      });
    }
    const resolution = item.resolution && [item.resolution.width, item.resolution.height].every(number => Number.isInteger(number) && number > 0 && number <= 65535) ? {width: item.resolution.width, height: item.resolution.height} : undefined;
    if (resolution && [item.resolution.logicalWidth, item.resolution.logicalHeight].every(number => Number.isInteger(number) && number > 0 && number <= 65535)) {
      resolution.logicalWidth = item.resolution.logicalWidth; resolution.logicalHeight = item.resolution.logicalHeight;
    }
    const cached = item.lastAddress;
    const lastAddress = cached?.host === item.host && typeof cached.address === 'string' &&
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(cached.address) && cached.address.split('.').every(part => Number(part) <= 255) &&
      Number.isSafeInteger(cached.time) && cached.time > 0
      ? {host: item.host, address: cached.address, time: cached.time} : undefined;
    const otherRdpKeys = [];
    const endpoints = new Set();
    if (backend === 'rdp') endpoints.add(item.host + ':' + item.port);
    for (const key of Array.isArray(item.otherRdpKeys) ? item.otherRdpKeys : []) {
      if (typeof key?.host !== 'string' || !key.host || key.host.length > 253 || /[\s\0]/.test(key.host) ||
          !Number.isInteger(key.port) || key.port < 1 || key.port > 65535 ||
          typeof key.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(key.fingerprint)) continue;
      const endpoint = key.host + ':' + key.port;
      if (endpoints.has(endpoint)) continue;
      endpoints.add(endpoint);
      otherRdpKeys.push({host:key.host, port:key.port, fingerprint:key.fingerprint});
    }
    const serverKey = item.serverKey?.host === item.host && item.serverKey.port === item.port && /^[a-f0-9]{64}$/.test(item.serverKey.fingerprint || '')
      ? {host: item.host, port: item.port, fingerprint: item.serverKey.fingerprint} : undefined;
    const credentials = item.credentials?.host === item.host && item.credentials.port === item.port && typeof item.credentials.username === 'boolean'
      ? {host: item.host, port: item.port, username: item.credentials.username} : undefined;
    const security = ['RSA-AES', 'RSA-AES256'].includes(item.security) ? item.security : undefined;
    const discovery = item.discovery && Number.isSafeInteger(item.discovery.seenAt) && item.discovery.seenAt > 0
      ? {seenAt: item.discovery.seenAt, complete: item.discovery.complete === true,
        displayName: typeof item.discovery.displayName === 'string' ? item.discovery.displayName.slice(0, 100) : undefined,
        nameSource: ['netbios', 'mdns'].includes(item.discovery.nameSource) ? item.discovery.nameSource : undefined,
        sharing: Array.isArray(item.discovery.sharing) ? [...new Set(item.discovery.sharing.filter(protocol => ['vnc', 'rdp'].includes(protocol)))] : []} : undefined;
    const identity = globalThis.RelayComputerIdentity.evidence(item);
    result.push({identity, audio: item.audio !== false, screens, screenLayout: item.screenLayout !== false, credentials, serverKey, otherRdpKeys, security, discovery, discovered: item.discovered === true, lastAddress, resolution, backend, username, displayScales, windowDisplayModes, nativeResolutions, encodings, id: item.id, name: String(item.name || item.host).slice(0, 100), hostname: typeof item.hostname === 'string' ? item.hostname.slice(0, 253) : item.name || item.host, manualAddress: item.manualAddress === true, host: item.host, port: item.port, protocol: item.protocol, x: item.x, y: item.y});
  }
  for (const tile of globalThis.RelayDisplays.tiles(result)) {
    const cell = `${tile.x},${tile.y}`;
    if (cells.has(cell)) throw Error('Display positions overlap');
    cells.add(cell);
  }
  return result;
}
