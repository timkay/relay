// mDNS/DNS-SD computer and sharing discovery. Request unicast replies to an
// ephemeral socket; no external tools or private-address sweeps are required.
(() => {
  const services = new Map([
    ['_rfb._tcp.local', 'vnc'], ['_rdp._tcp.local', 'rdp'],
    ['_workstation._tcp.local', 'none'], ['_device-info._tcp.local', 'none'],
    ['_smb._tcp.local', 'none'], ['_ssh._tcp.local', 'none'],
    ['_sftp-ssh._tcp.local', 'none'], ['_adisk._tcp.local', 'none'],
  ]);
  function serviceType(instance) {
    return [...services.keys()].find(service => instance.toLowerCase().endsWith('.' + service));
  }
  function nameBytes(labels) {
    const output = [];
    for (const label of labels) {
      const bytes = new TextEncoder().encode(label);
      if (!bytes.length || bytes.length > 63) throw Error('Invalid DNS label');
      output.push(bytes.length, ...bytes);
    }
    output.push(0);
    if (output.length > 255) throw Error('DNS name exceeds limit');
    return output;
  }
  class Discovery {
    static isAddress(value) {
      return typeof value === 'string' && /^(?:\d{1,3}\.){3}\d{1,3}$/.test(value) && value.split('.').every(part => Number(part) <= 255);
    }
    constructor(send, found, resolved, {presence = false, reply} = {}) {
      this.send = send; this.found = found; this.resolved = resolved;
      this.presence = presence;
      this.reply = reply;
      this.records = new Map(); this.queries = new Set(); this.hosts = new Set();
    }
    query(name, type, labels = name.split('.')) {
      if (type === 1 && /\.local$/i.test(name)) this.hosts.add(name.toLowerCase());
      const bytes = new Uint8Array([0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...nameBytes(labels), type >>> 8, type & 255, 0x80, 1]);
      this.send(bytes);
    }
    start() {
      if (this.presence) this.query('_services._dns-sd._udp.local', 12);
      for (const [service, protocol] of services) {
        if (this.presence || protocol !== 'none') this.query(service, 12);
      }
    }
    report(complete = false) {
      this.complete = this.complete || complete;
      const now = Date.now(), machines = new Map();
      for (const record of this.records.values()) {
        if (!record.instance || !record.host || !record.protocol || record.expires <= now) continue;
        if (record.host.length > 253 || /[\s\0]/.test(record.host)) continue;
        if (!this.presence && record.protocol === 'none') continue;
        const host = record.host.toLowerCase();
        let machine = machines.get(host);
        if (!machine) {
          machine = {hostname: record.host, records: []};
          machines.set(host, machine);
        }
        machine.records.push(record);
      }
      if (this.presence) for (const host of this.hosts) {
        if (this.records.get(host)?.expires > now && !machines.has(host))
          machines.set(host, {hostname: this.records.get(host).hostname || host, records: []});
      }
      for (const [host, machine] of machines) {
        const records = machine.records;
        // Computer-presence services carry the human-facing name independently
        // of a lowercased DNS hostname or a particular remote desktop service.
        const named = records.find(record => record.service === '_workstation._tcp.local') ||
          records.find(record => record.service === '_device-info._tcp.local') ||
          records.find(record => record.protocol !== 'none') || records[0];
        const displayName = named?.instance.slice(0, -(named.service.length + 1));
        const resolved = this.records.get(host);
        const address = resolved?.expires > now ? resolved.address : undefined;
        const sharing = [...new Set(records.map(record => record.protocol).filter(protocol => protocol !== 'none'))];
        const discovery = {seenAt: Math.max(resolved?.seenAt || 0, ...records.map(record => record.seenAt || 0)), complete: this.complete, sharing, displayName};
        // A machine can advertise several independent desktops. Deduplicate
        // aliases of one endpoint, never different ports on the same host.
        const endpoints = new Map();
        for (const record of records) {
          if (record.protocol === 'none' || !record.port) continue;
          const key = record.protocol + ':' + record.port;
          if (!endpoints.has(key)) endpoints.set(key, record);
        }
        for (const record of [...endpoints.values()].sort((left, right) => left.port - right.port)) {
          const relayRemote = record.profile === 'relay-android';
          const endpointName = relayRemote ? record.instance.slice(0, -(record.service.length + 1))
            : displayName || record.instance.slice(0, -(record.service.length + 1));
          this.found?.({id: record.instance.toLowerCase(), discovered: this.presence,
            name: endpointName,
            hostname: machine.hostname, address, host: this.presence ? machine.hostname : address || machine.hostname,
            port: record.port, protocol: record.protocol, backend: relayRemote || record.connection === 'apple' ? 'apple' : undefined, discovery: this.presence ? {...discovery, displayName:endpointName} : undefined});
        }
        if (this.presence && !endpoints.size) {
          this.found?.({id: host, discovered: true,
            name: displayName || machine.hostname.replace(/\.local$/i, ''), hostname: machine.hostname,
            address, host: machine.hostname, port: 5900, protocol: 'none', discovery});
        }
      }
    }
    feed(bytes, peer = false) {
      try {
        if (bytes.length < 12) return;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (!(view.getUint16(2) & 0x8000)) return;
        let offset = 12;
        const name = (start, depth = 0) => {
          if (depth > 16) throw Error('DNS pointer loop');
          const labels = []; let position = start, end = null;
          for (let count = 0; count < 128; count++) {
            if (position >= bytes.length) throw Error('Truncated DNS name');
            const length = bytes[position++];
            if (!length) return {name: labels.join('.'), labels, end: end ?? position};
            if ((length & 0xc0) === 0xc0) {
              if (position >= bytes.length) throw Error('Truncated DNS pointer');
              labels.push(...name(((length & 63) << 8) | bytes[position++], depth + 1).labels);
              return {name: labels.join('.'), labels, end: end ?? position};
            }
            if (length > 63 || position + length > bytes.length) throw Error('Invalid DNS label');
            labels.push(new TextDecoder().decode(bytes.slice(position, position + length))); position += length;
          }
          throw Error('DNS name exceeds limit');
        };
        for (let count = view.getUint16(4); count; count--) offset = name(offset).end + 4;
        const total = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
        for (let index = 0; index < total; index++) {
          const owner = name(offset); offset = owner.end;
          if (offset + 10 > bytes.length) throw Error('Truncated DNS record');
          const type = view.getUint16(offset), ttl = view.getUint32(offset + 4), length = view.getUint16(offset + 8);
          offset += 10;
          if (offset + length > bytes.length) throw Error('Truncated DNS data');
          const key = owner.name.toLowerCase();
          if (key.length > 255 || (this.records.size >= 256 && !this.records.has(key))) { offset += length; continue; }
          if (type === 12 && key === '_services._dns-sd._udp.local') {
            const service = name(offset).name.toLowerCase();
            if (services.has(service) && (this.presence || services.get(service) !== 'none') && !this.queries.has(service)) {
              this.queries.add(service); this.query(service, 12);
            }
          } else if (type === 12 && services.has(key)) {
            const parsed = name(offset), instance = parsed.name;
            const service = instance.toLowerCase();
            if (service.length > 255 || !service.endsWith('.' + key) ||
                (this.records.size >= 256 && !this.records.has(service))) { offset += length; continue; }
            if (!ttl) this.records.delete(service);
            else {
              this.records.set(service, {...this.records.get(service), instance, service: key,
                protocol: services.get(key), seenAt: Date.now(), expires: Date.now() + ttl * 1000});
              if (!this.queries.has(service)) { this.queries.add(service); this.query(instance, 33, parsed.labels); this.query(instance, 16, parsed.labels); }
            }
          } else if (type === 33 && length >= 7 && serviceType(owner.name)) {
            const target = name(offset + 6).name, service = serviceType(owner.name);
            if (!ttl) this.records.delete(key);
            else {
              this.records.set(key, {...this.records.get(key), instance: owner.name, service,
                protocol: services.get(service), host: target, port: view.getUint16(offset + 4),
                seenAt: Date.now(), expires: Date.now() + ttl * 1000});
              if (target && target.length <= 253 && !/[\s\0]/.test(target) && !this.queries.has(target)) {
                this.queries.add(target); this.query(target, 1);
              }
            }
          } else if (type === 16 && serviceType(owner.name) && ttl) {
            const attributes = {};
            for (let position = offset; position < offset + length;) {
              const size = bytes[position++];
              if (position + size > offset + length) throw Error('Truncated TXT attribute');
              const text = new TextDecoder().decode(bytes.subarray(position, position + size));
              const separator = text.indexOf('=');
              if (separator > 0) attributes[text.slice(0, separator)] = text.slice(separator + 1);
              position += size;
            }
            this.records.set(key, {...this.records.get(key), profile:attributes.profile, connection:attributes.connection});
          } else if (type === 1 && length === 4) {
            const address = [...bytes.slice(offset, offset + 4)].join('.');
            if (ttl) {
              this.records.set(key, {address, hostname: owner.name, seenAt: Date.now(), expires: Date.now() + ttl * 1000});
              this.resolved?.(owner.name, address, ttl);
            } else {
              this.records.delete(key);
              this.resolved?.(owner.name, address, 0);
            }
          }
          offset += length;
        }
        if (total > 0 && peer) this.reply?.();
        this.report();
      } catch (_) { /* Ignore malformed unsolicited LAN packets. */ }
    }
  }
  window.RelayDiscovery = Discovery;
})();
