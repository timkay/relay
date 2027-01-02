// Identity evidence is independent of IP addresses and human-facing names.
// MACs describe local neighbors, not authentication or permission to reuse keys.
(() => {
  const host = value => typeof value === 'string' ? value.toLowerCase().replace(/\.$/, '') : '';
  function macAddress(value) {
    if (typeof value !== 'string' || !/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(value)) return '';
    const mac = value.toLowerCase();
    return mac !== '00:00:00:00:00:00' && !(parseInt(mac.slice(0, 2), 16) & 1) ? mac : '';
  }
  function evidence(computer) {
    const saved = computer.identity || {};
    const result = {};
    if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(saved.deviceId || '')) result.deviceId=saved.deviceId.toLowerCase();
    const mac = macAddress(saved.macAddress);
    if (mac) result.macAddress = mac;
    if (saved.keyChecked === true) result.keyChecked = true;
    if (/^[a-f0-9]{64}$/.test(saved.fingerprint || '')) result.fingerprint = saved.fingerprint;
    const service = host(saved.service || (!computer.manualAddress ? computer.id : ''));
    if (service.length <= 255 && /\._(?:rfb|rdp)\._tcp\.local$/.test(service)) result.service = service;
    const hostname = host(saved.hostname || (!computer.manualAddress && (computer.discovered || result.service) ? computer.hostname : ''));
    if (hostname.length <= 253 && /^[a-z0-9_.-]+\.local$/.test(hostname)) result.hostname = hostname;
    return result;
  }
  function sameEndpoint(key, host, port) {
    return key?.host === host && key.port === port;
  }
  // Newest first, with an independent five-key limit for each address.
  function rdpKeys(computer) {
    const keys = [], seen = new Map();
    const saved = Array.isArray(computer.rdpKeys) ? computer.rdpKeys : [];
    const legacy = computer.backend === 'rdp' && computer.serverKey?.host === computer.host
      ? computer.serverKey : null;
    for (const key of [legacy, ...saved]) {
      const address = host(key?.host);
      if (!address || address.length > 253 || /[\s\0]/.test(address) ||
          typeof key.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(key.fingerprint)) continue;
      if (!seen.has(address)) seen.set(address, new Set());
      const pins = seen.get(address);
      if (pins.size >= 5 || pins.has(key.fingerprint)) continue;
      pins.add(key.fingerprint);
      keys.push({host:address, fingerprint:key.fingerprint});
    }
    return keys;
  }
  function rdpFingerprints(computer, address) {
    return computer ? rdpKeys(computer).filter(key => key.host === host(address)).map(key => key.fingerprint) : [];
  }
  function rememberRdpKey(computer, key) {
    computer.rdpKeys = rdpKeys({rdpKeys:[key, ...rdpKeys(computer)]});
    if (computer.backend === 'rdp') delete computer.serverKey;
  }
  function rdpServerKey(computer, endpoint = computer) {
    const fingerprints = rdpFingerprints(computer, computer.host);
    if (fingerprints.length) return {host:endpoint.host, port:endpoint.port, fingerprint:fingerprints[0], fingerprints};
  }
  function selectEndpoint(computer, host, port, backend) {
    if (computer.backend === 'rdp') computer.rdpKeys = rdpKeys(computer);
    if (backend === 'rdp' || computer.backend === 'rdp' || !sameEndpoint(computer.serverKey, host, port))
      delete computer.serverKey;
    Object.assign(computer, {host, port, backend});
  }
  function historicalKey(computer) {
    // Old layouts may contain identity: {} after a configuration round trip.
    // Keep endpoint-bound historical trust separate from handshake evidence.
    // RDP requires its saved TLS certificate on every connection. Older native
    // workers omitted that verified fingerprint from the ready notification.
    if (computer.identity?.fingerprint || computer.identity?.keyChecked && computer.backend !== 'rdp') return '';
    if (computer.backend === 'rdp') return rdpFingerprints(computer, computer.host)[0] || '';
    const key = computer.serverKey;
    return key?.host === computer.host && key.port === computer.port &&
      /^[a-f0-9]{64}$/.test(key.fingerprint || '') ? key.fingerprint : '';
  }
  function match(left, right) {
    if (left.sshHost !== right.sshHost || left === right || left.protocol !== right.protocol || left.port !== right.port ||
        (left.backend || left.protocol) !== (right.backend || right.protocol)) return '';
    if (left.backend === 'rdp' && left.username && right.username && left.username !== right.username) return '';
    const a = evidence(left), b = evidence(right);
    if (a.deviceId && b.deviceId && a.deviceId!==b.deviceId) return '';
    if (a.deviceId && a.deviceId===b.deviceId) return 'Remote device identity';
    if (a.fingerprint && !b.fingerprint && a.fingerprint === historicalKey(right) ||
        b.fingerprint && !a.fingerprint && b.fingerprint === historicalKey(left)) return 'server key';
    // Different authenticated servers must never be combined by a reused name
    // or a shared/proxied MAC address.
    if ((a.fingerprint || b.fingerprint) && a.fingerprint !== b.fingerprint) return '';
    if (a.fingerprint && a.fingerprint === b.fingerprint) return 'server key';
    if (a.macAddress && a.macAddress === b.macAddress) return 'MAC address';
    if (a.service && a.service === b.service) return 'Bonjour service';
    return '';
  }
  function macConflict(left, right) {
    const a = macAddress(left.identity?.macAddress), b = macAddress(right.identity?.macAddress);
    return !!a && !!b && a !== b;
  }
  function discoveryMatch(previous, discovered) {
    const a = evidence(previous), b = evidence(discovered);
    if (!a.macAddress || a.macAddress !== b.macAddress || discoveryConflict(previous, discovered)) return false;
    return previous.protocol === 'none' || discovered.protocol === 'none' ||
      previous.protocol === discovered.protocol && previous.port === discovered.port;
  }
  function discoveryConflict(left, right) {
    if (left.sshHost !== right.sshHost) return true;
    const a = evidence(left), b = evidence(right);
    const keyA = a.fingerprint || historicalKey(left), keyB = b.fingerprint || historicalKey(right);
    return macConflict(left, right) || !!(a.deviceId && b.deviceId && a.deviceId !== b.deviceId) ||
      !!(keyA && keyB && keyA !== keyB);
  }
  function configured(computer) {
    return computer.discovered !== true || computer.manualAddress === true ||
      !!(computer.identity?.keyChecked || computer.identity?.fingerprint || computer.identity?.deviceId ||
        computer.serverKey || computer.rdpKeys?.length || computer.credentials || computer.username || computer.screens?.length);
  }
  function discoveryEndpointMatch(previous, discovered, addresses) {
    // A LAN probe stores an address as its endpoint and the discovered DNS
    // name separately. Both describe the saved named endpoint, even when its
    // last connection used Tailscale. Never merge two configured connections
    // or use a display name to transfer credentials to a numeric endpoint.
    if (configured(discovered) || discoveryConflict(previous, discovered) ||
        previous.protocol !== discovered.protocol || previous.port !== discovered.port ||
        (previous.backend || previous.protocol) !== (discovered.backend || discovered.protocol)) return false;
    const endpoint = host(previous.host), address = host(discovered.host);
    if (!/^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/.test(endpoint) || /^[\d.]+$/.test(endpoint)) return false;
    return endpoint === address ||
      /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) && (endpoint === evidence(discovered).hostname || addresses?.get(endpoint)?.get(address) > Date.now());
  }
  function discoveryDuplicates(computers, protectedId, links = {}, addresses) {
    // Discard only discovery records, never a separately configured connection.
    // A MAC correlates advertisements; it does not authorize transferring trust.
    const protectedComputer = computer => configured(computer) || protectedId(computer.id);
    const preferred = [...computers].sort((a, b) =>
      Number(protectedComputer(b)) - Number(protectedComputer(a)) ||
      Number(b.protocol !== 'none') - Number(a.protocol !== 'none'));
    const kept = [], replacements = [];
    for (const computer of preferred) {
      // A presence-only advertisement cannot choose between distinct services.
      const peer = item => {
        const link = links[item.id];
        return link && link.source !== 'hostname' && link.host === item.host && link.port === item.port &&
          link.backend === (item.backend || item.protocol) ? link.peer : '';
      };
      const matches = kept.filter(item => {
        if (discoveryMatch(item, computer)) return true;
        // Discovery may report generic VNC before identifying Apple's backend.
        // Only discard an unconfigured advertisement, never another saved choice.
        if (discoveryConflict(item, computer) || item.protocol !== computer.protocol ||
            item.port !== computer.port) return false;
        // A renamed Bonjour service can advertise the exact DNS endpoint we
        // already connect to. Its old advertised identity.hostname is history;
        // use the current configured host, not a display name or an old IP.
        // This only discards an unconfigured advertisement below. It does not
        // establish device identity or move credentials to another endpoint.
        if (discoveryEndpointMatch(item, computer, addresses)) return true;
        return !!(peer(item) && peer(item) === peer(computer));
      });
      if (!protectedComputer(computer) && matches.length === 1)
        replacements.push({previous:computer.id, working:matches[0].id});
      else kept.push(computer);
    }
    return replacements;
  }
  function applyDiscoveryBackend(previous, discovered) {
    // Advertisements may arrive before a probe identifies Apple's greeting.
    // Encodings are saved with a user's connection choice, even before login.
    if (discovered.backend !== 'apple' || configured(previous) || Object.keys(previous.encodings || {}).length)
      return false;
    previous.backend = 'apple';
    return true;
  }
  function moveEndpoint(computer, address) {
    // Retain the device's ID, preferences and expected key. A changed address
    // does not authorize a newly advertised server key.
    const previousHost = computer.host;
    const numeric = /^(?:\d{1,3}\.){3}\d{1,3}$/;
    if (!numeric.test(address) || !numeric.test(previousHost) || previousHost === address) return null;
    computer.host = address;
    for (const name of ['serverKey', 'credentials']) {
      const record = computer[name];
      if (record?.host === previousHost && record.port === computer.port)
        computer[name] = {...record, host:address};
    }
    computer.lastAddress = {host:address, address, time:Date.now()};
    return {id:computer.id, previousHost, host:address, address, port:computer.port,
      macAddress:macAddress(computer.identity?.macAddress)};
  }
  function connected(computer, mac, fingerprint) {
    const identity = evidence(computer);
    // A new handshake must establish its own evidence. An old MAC/key saved
    // for this IP must not identify a different machine that now owns the IP.
    delete identity.macAddress;
    delete identity.fingerprint;
    identity.keyChecked = true;
    const confirmedMac = macAddress(mac);
    if (confirmedMac) identity.macAddress = confirmedMac;
    if (/^[a-f0-9]{64}$/.test(fingerprint || '')) identity.fingerprint = fingerprint;
    computer.identity = identity;
  }
  function certificateDuplicates(computers, working, fingerprint) {
    if (working.backend !== 'rdp' || !/^[a-f0-9]{64}$/.test(fingerprint || '')) return [];
    const verified = {...working, identity:{...working.identity, fingerprint}};
    return computers.filter(item => item.id !== working.id && host(item.host) !== host(working.host) &&
      rdpFingerprints(item, item.host).includes(fingerprint) && match(item, verified) === 'server key' &&
      (!item.username || !working.username || item.username === working.username));
  }
  function preservePreferences(previous, working) {
    // Connection endpoint, backend, credentials and server trust stay with the
    // working session. Preserve the older tile's layout and user preferences.
    for (const key of ['x', 'y', 'audio', 'screenLayout', 'displayScales', 'localFactors', 'windowDisplayModes', 'encodings'])
      if (previous[key] !== undefined) working[key] = JSON.parse(JSON.stringify(previous[key]));
    if (working.screens && previous.screens) for (const screen of working.screens) {
      const saved = previous.screens.find(item => item.id === screen.id || item.number === screen.number);
      if (!saved) continue;
      for (const key of ['column', 'row', 'scale', 'hidden']) {
        if (key === 'hidden' && previous.screens.every(item => item.hidden)) continue;
        if (saved[key] !== undefined) screen[key] = saved[key];
      }
    }
  }
  function stale(computers, working, isConnected) {
    if (!isConnected(working.id)) return [];
    return computers.filter(item => item.id !== working.id && !isConnected(item.id) && match(item, working));
  }
  globalThis.RelayComputerIdentity = {rdpKeys, rdpFingerprints, rememberRdpKey, rdpServerKey, selectEndpoint, macAddress, evidence, match, macConflict, discoveryConflict, discoveryMatch, discoveryEndpointMatch, discoveryDuplicates, certificateDuplicates, applyDiscoveryBackend, moveEndpoint, connected, preservePreferences, stale};
})();
