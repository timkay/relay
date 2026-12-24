// NeatVNC RSA-AES (5) and RSA-AES256 (129), including encrypted RFB records.
// The existing RFB parser, DES authentication and Apple subclass stay intact.
(() => {
  const {join, number, equal, digest, RSAKey, EAX} = window.RelayVNCAuth;
  class RSAConnection {
    constructor(remote, type, options) {
      this.remote = remote; this.type = type; this.options = options;
      this.rawSend = remote.send;
      this.chunks = []; this.bytes = 0;
      this.outgoing = Promise.resolve(); this.outgoingBytes = 0;
      this.plain = new Uint8Array(0);
    }
    feed(bytes) {
      if (this.closed) return;
      // The bridge grants 4 MiB of credit and can finish one socket read past
      // that boundary. Keep that small allowance without granting new credit
      // for encrypted bytes that are still waiting for decryption.
      if (this.bytes + bytes.length > 4 * 1024 * 1024 + 65536) throw Error('RSA-AES input queue exceeds limit');
      this.chunks.push(bytes); this.bytes += bytes.length;
      if (this.waiting && this.bytes >= this.waiting.length) {
        const waiting = this.waiting; this.waiting = null;
        waiting.resolve(this.take(waiting.length));
      }
    }
    take(length) {
      const bytes = new Uint8Array(length);
      let offset = 0;
      while (offset < length) {
        const chunk = this.chunks[0], size = Math.min(length - offset, chunk.length);
        bytes.set(chunk.subarray(0, size), offset); offset += size;
        if (size === chunk.length) this.chunks.shift(); else this.chunks[0] = chunk.subarray(size);
      }
      this.bytes -= length;
      this.remote.drain?.();
      return bytes;
    }
    read(length) {
      if (this.closed) return Promise.reject(Error('RSA-AES connection closed'));
      if (this.bytes >= length) return Promise.resolve(this.take(length));
      return new Promise((resolve, reject) => { this.waiting = {length, resolve, reject}; });
    }
    async record() {
      const header = await this.read(2);
      const length = new DataView(header.buffer).getUint16(0);
      return this.incomingCipher.decrypt(header, await this.read(length + 16));
    }
    async readSecure(length) {
      while (this.plain.length < length) this.plain = join(this.plain, await this.record());
      const message = this.plain.slice(0, length); this.plain = this.plain.slice(length);
      return message;
    }
    send(bytes) {
      if (this.closed) return Promise.reject(Error('RSA-AES connection closed'));
      if (this.outgoingBytes + bytes.length > 1048576) throw Error('RSA-AES outgoing queue exceeds limit');
      this.outgoingBytes += bytes.length;
      const pending = this.outgoing.then(async () => {
        // Stay below NeatVNC's receive-buffer size, including record overhead.
        for (let offset = 0; offset < bytes.length; offset += 4096) {
          const message = await this.outgoingCipher.encrypt(bytes.subarray(offset, offset + 4096));
          if (this.closed) return;
          this.rawSend(message);
        }
      }).finally(() => { this.outgoingBytes -= bytes.length; });
      this.outgoing = pending.catch(error => { if (!this.closed) this.remote.fail(error.message); });
      return pending;
    }
    stage(name) {
      this.handshakeStage = name;
      this.remote.log?.({event: 'rsa-handshake', reason: name});
    }
    async start() {
      try {
        this.stage('Waiting for server public key');
        const bits = new DataView((await this.read(4)).buffer).getUint32(0);
        if (bits < 2048 || bits > 8192 || bits % 8) throw Error('RSA-AES server key must be 2048–8192 bits');
        const size = bits / 8, publicParts = await this.read(size * 2);
        const server = new RSAKey(publicParts.slice(0, size), publicParts.slice(size));
        const fingerprintBytes = await digest('SHA-256', server.publicBytes);
        this.fingerprint = [...fingerprintBytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
        if (this.options.serverFingerprint && this.options.serverFingerprint !== this.fingerprint) {
          this.options.serverKeyChanged?.(this.fingerprint);
          throw Error('The server key changed. Accept the new key if you reconfigured this computer.');
        }
        this.stage('Generating ephemeral client key');
        const client = this.clientKey = await RSAKey.create();
        if (this.closed) return;
        this.stage('Sending client public key and random challenge');
        this.rawSend(client.publicBytes);
        const length = this.type === 129 ? 32 : 16, hash = this.type === 129 ? 'SHA-256' : 'SHA-1';
        const clientRandom = crypto.getRandomValues(new Uint8Array(length));
        const encryptedRandom = server.encrypt(clientRandom);
        this.rawSend(join(number(BigInt(encryptedRandom.length), 2), encryptedRandom));
        this.stage('Waiting for server random challenge');
        const challengeSize = new DataView((await this.read(2)).buffer).getUint16(0);
        if (challengeSize !== client.size) throw Error('Invalid RSA-AES server challenge size');
        const serverRandom = client.decrypt(await this.read(challengeSize));
        client.close();
        if (serverRandom.length !== length) throw Error('Invalid RSA-AES server random size');
        const [outgoingKey, incomingKey] = await Promise.all([
          digest(hash, join(serverRandom, clientRandom)), digest(hash, join(clientRandom, serverRandom))]);
        [this.outgoingCipher, this.incomingCipher] = await Promise.all([
          EAX.create(outgoingKey.slice(0, length)), EAX.create(incomingKey.slice(0, length))]);
        outgoingKey.fill(0); incomingKey.fill(0); serverRandom.fill(0); clientRandom.fill(0);
        this.remote.send = bytes => this.send(bytes);
        const [clientHash, serverHash] = await Promise.all([
          digest(hash, join(client.publicBytes, server.publicBytes)),
          digest(hash, join(server.publicBytes, client.publicBytes))]);
        this.stage('Exchanging authenticated key hashes');
        await this.send(clientHash);
        if (!equal(await this.readSecure(serverHash.length), serverHash)) throw Error('RSA-AES server handshake verification failed');
        this.stage('Waiting for credentials subtype');
        const subtype = (await this.readSecure(1))[0];
        if (![1, 2].includes(subtype)) throw Error('Unsupported RSA-AES credentials subtype');
        this.options.credentialsRequired?.(subtype === 1);
        if (subtype === 1 && !this.options.username)
          throw Error('This VNC server requests a username and password. Enter the username configured on the remote computer.');
        const username = new TextEncoder().encode(subtype === 1 ? this.options.username || '' : '');
        const password = new TextEncoder().encode(this.remote.password || '');
        if (username.length > 255 || password.length > 255) throw Error('RSA-AES credentials exceed 255 UTF-8 bytes');
        const credentials = join(new Uint8Array([username.length]), username, new Uint8Array([password.length]), password);
        this.stage('Sending encrypted credentials');
        await this.send(credentials);
        credentials.fill(0); password.fill(0); this.remote.password = '';
        if (this.closed) return;
        this.stage('Waiting for authentication result');
        this.remote.state = 'result';
        if (this.plain.length) { this.deliver(this.plain); this.plain = new Uint8Array(0); }
        while (!this.closed) this.deliver(await this.record());
      } catch (error) { if (!this.closed) this.remote.fail(error.message); }
    }
    deliver(bytes) {
      if (!this.closed) this.remote.feedPlain(bytes);
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.waiting?.reject(Error('RSA-AES connection closed')); this.waiting = null;
      this.chunks = []; this.bytes = 0; this.plain = new Uint8Array(0);
      this.clientKey?.close(); this.incomingCipher?.close(); this.outgoingCipher?.close();
    }
  }
  class RSARFB extends window.RelayRFB {
    get acceptedTransportBytes() {
      return this.rsa ? this.transportBytes - this.rsa.bytes : this.receivedBytes;
    }
    constructor(options) {
      super(options); this.rsaOptions = options;
      this.parserHistory = [];
    }
    recordParserPosition() {
      const bytes = this.buffer, position = this.receivedBytes - bytes.length;
      if (!this.rsa || this.state !== 'messages' && this.state !== 'rectangles') return;
      if (!bytes.length || this.lastParserPosition === position) return;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let item;
      if (this.state === 'messages') {
        if (bytes[0] === 0 && bytes.length < 4 || bytes[0] === 3 && bytes.length < 8) return;
        item = {position, message: bytes[0]};
        if (bytes[0] === 0) item.rectangles = view.getUint16(2);
        if (bytes[0] === 3) item.clipboardBytes = view.getUint32(4);
      } else {
        if (bytes.length < 12) return;
        const encoding = view.getInt32(8);
        if (encoding === 16 && bytes.length < 16) return;
        item = {position, x: view.getUint16(0), y: view.getUint16(2),
          width: view.getUint16(4), height: view.getUint16(6), encoding,
          remaining: this.rectangles};
        if (encoding === 16) item.compressedBytes = view.getUint32(12);
      }
      this.lastParserPosition = position;
      this.parserHistory.push(item);
      if (this.parserHistory.length > 16) this.parserHistory.shift();
    }
    feed(bytes) {
      // ZRLE resumes parsing with an empty feed after asynchronous inflation.
      // That is a plaintext parser wake-up, not another encrypted record.
      if (!this.rsa || !bytes.length) { super.feed(bytes); return; }
      if (this.state === 'closed') return;
      this.transportBytes += bytes.length;
      try { this.rsa.feed(bytes); this.drain?.(); } catch (error) { this.fail(error.message); }
    }
    feedPlain(bytes) { super.feed(bytes); }
    step() {
      if (this.state === 'rsa-handshake') return false;
      if (this.state === 'security' && this.minor !== 3) {
        const bytes = this.buffer, count = bytes[0];
        if (count && bytes.length >= count + 1) {
          const types = bytes.subarray(1, count + 1);
          // Preserve the existing choices for legacy servers, including Macs.
          if (!types.includes(2) && !types.includes(1) && (types.includes(129) || types.includes(5))) {
            const type = types.includes(129) ? 129 : 5;
            this.take(count + 1); this.send(new Uint8Array([type]));
            this.authentication = type === 129 ? 'RSA-AES256' : 'RSA-AES';
            this.summary('authentication'); this.state = 'rsa-handshake';
            this.transportBytes = this.receivedBytes;
            this.rsa = new RSAConnection(this, type, this.rsaOptions);
            if (this.buffer.length) this.rsa.feed(this.take(this.buffer.length));
            this.rsa.start();
            return false;
          }
        }
      }
      this.recordParserPosition();
      const authenticationResult = this.rsa && this.state === 'result';
      const result = super.step();
      if (authenticationResult && this.state === 'init') {
        this.rsa.stage('Authentication succeeded');
        this.rsaOptions.serverVerified?.(this.rsa.fingerprint, this.authentication);
      }
      return result;
    }
    fail(message) {
      if (this.rsa && this.connected) this.log?.({event: 'vnc-parser-error', reason: JSON.stringify({
        message, state: this.state, receivedBytes: this.receivedBytes, queuedBytes: this.buffer.length,
        remainingRectangles: this.rectangles, headers: this.parserHistory})});
      if (this.rsa && /invalid username or password/i.test(message))
        message = 'Login rejected: check the VNC server’s configured username and password. These may differ from your computer login.';
      this.rsa?.close(); super.fail(message);
    }
    close() { super.close(); this.rsa?.close(); }
  }
  window.RelayRSARFB = RSARFB;
})();
