import {Java} from '../../../js/jni/java.js';

const NONBLOCK_CLOEXEC = 0x80800;
// Native interop accepts ArrayBuffers and pointers, not typed-array views.
// Preserve a view's byte offset without copying partial TCP/media payloads.
const pointer = bytes => Native.pointer(Native.address(bytes.buffer) + BigInt(bytes.byteOffset));
function address(host, port) {
    const bytes = new Uint8Array(16), view = new DataView(bytes.buffer);
    view.setUint16(0, 2, true); view.setUint16(2, port);
    if (host) {
        const parts = host.split('.').map(Number);
        if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255))
            throw Error('Invalid IPv4 peer');
        bytes.set(parts, 4);
    }
    return bytes.buffer;
}

class Transport {
    constructor(network, fd, peer) {
        this.network = network; this.fd = fd; this.peer = peer;
        this.authenticationDeadline = Date.now() + 15000;
        this.chunks = []; this.offset = this.available = 0; this.writes = []; this.writeBytes = 0;
        this.media = {open:callback => this.openMedia(callback)};
    }
    read(count) {
        if (!Number.isSafeInteger(count) || count < 0 || count > 1048576) return Promise.reject(Error('Invalid network read size'));
        if (this.closed) return Promise.reject(Error('Viewer connection closed'));
        if (this.pending) return Promise.reject(Error('Overlapping network reads'));
        return new Promise((resolve, reject) => { this.pending = {count, resolve, reject}; this.deliver(); });
    }
    deliver() {
        if (!this.pending || this.available < this.pending.count) return;
        const {count, resolve} = this.pending, output = new Uint8Array(count);
        this.pending = null;
        let offset = 0;
        while (offset < count) {
            const chunk = this.chunks[0], length = Math.min(count - offset, chunk.length - this.offset);
            output.set(chunk.subarray(this.offset, this.offset + length), offset);
            this.offset += length; offset += length;
            if (this.offset === chunk.length) { this.chunks.shift(); this.offset = 0; }
        }
        this.available -= count; resolve(output);
    }
    write(bytes) {
        if (this.closed) return Promise.reject(Error('Viewer connection closed'));
        if (this.writeBytes + bytes.length > 1048576) return Promise.reject(Error('Viewer write queue exceeds limit'));
        return new Promise((resolve, reject) => {
            this.writes.push({bytes:bytes.slice(), offset:0, resolve, reject}); this.writeBytes += bytes.length;
            this.flush();
        });
    }
    flush() {
        const io = this.network;
        while (!this.closed && this.writes.length) {
            const item = this.writes[0], bytes = item.bytes.subarray(item.offset);
            const count = Number(io.libc.i64.send(this.fd, pointer(bytes), BigInt(bytes.length), 0x4000));
            if (count < 0) {
                if (io.wouldBlock()) return;
                this.close(Error('Viewer network write failed')); return;
            }
            if (!count) { this.close(); return; }
            item.offset += count; this.writeBytes -= count;
            if (item.offset === item.bytes.length) { this.writes.shift(); item.resolve(); }
        }
    }
    poll() {
        const io = this.network;
        if (this.authenticationDeadline && Date.now() >= this.authenticationDeadline) {
            this.close(Error('Viewer authentication timed out')); return;
        }
        this.flush();
        for (let index = 0; !this.closed && index < 16; index++) {
            const buffer = new Uint8Array(65536);
            const count = Number(io.libc.i64.recv(this.fd, buffer.buffer, BigInt(buffer.length), 0));
            if (count < 0) {
                if (io.wouldBlock()) break;
                this.close(Error('Viewer network read failed')); break;
            }
            if (!count) { this.close(); break; }
            this.available += count;
            if (this.available > 8 * 1048576) { this.close(Error('Viewer read queue exceeds limit')); break; }
            this.chunks.push(buffer.subarray(0, count)); this.deliver();
        }
        this.datagrams?.poll();
    }
    openMedia(callback) {
        if (this.datagrams) throw Error('Viewer media already open');
        this.datagrams = new Datagrams(this.network, this.peer, callback);
        return this.datagrams;
    }
    setAuthenticated() { this.authenticationDeadline = 0; }
    close(error = Error('Viewer connection closed')) {
        if (this.closed) return;
        this.closed = true; this.network.libc.close(this.fd); this.network.peers.delete(this);
        this.pending?.reject(error); this.pending = null;
        for (const item of this.writes) item.reject(error);
        this.writes = []; this.chunks = []; this.available = this.writeBytes = 0;
        this.datagrams?.close();
    }
}

class Datagrams {
    constructor(network, peer, callback) {
        this.network = network; this.peer = peer; this.callback = callback;
        this.destination = address(peer, network.port + 1); this.queue = []; this.queuedBytes = 0;
        this.video = network.socket(2, network.port + 1);
        try { this.feedback = network.socket(2, network.port); }
        catch (error) { network.libc.close(this.video); throw error; }
    }
    send(bytes) {
        if (this.closed) return Promise.reject(Error('Viewer media closed'));
        if (this.queuedBytes + bytes.length > 4 * 1048576) return Promise.reject(Error('Viewer media queue exceeds limit'));
        return new Promise((resolve, reject) => {
            this.queue.push({bytes, resolve, reject}); this.queuedBytes += bytes.length;
            this.flush();
        });
    }
    flush() {
        const io = this.network;
        while (!this.closed && this.queue.length) {
            const item = this.queue[0];
            const count = Number(io.libc.i64.sendto(this.video, pointer(item.bytes), BigInt(item.bytes.length),
                0x4000, this.destination, 16));
            if (count < 0 && io.wouldBlock()) return;
            this.queue.shift(); this.queuedBytes -= item.bytes.length;
            if (count !== item.bytes.length) item.reject(Error('Viewer media write failed'));
            else item.resolve();
        }
    }
    poll() {
        if (this.closed) return;
        this.flush();
        for (let index = 0; index < 32; index++) {
            const bytes = new Uint8Array(65536), sender = new Uint8Array(16), length = new Uint32Array([16]);
            const count = Number(this.network.libc.i64.recvfrom(this.feedback, bytes.buffer, BigInt(bytes.length),
                0, sender.buffer, length.buffer));
            if (count < 0) {
                if (this.network.wouldBlock()) return;
                throw Error('Viewer feedback read failed');
            }
            if ([...sender.subarray(4, 8)].join('.') === this.peer) this.callback(bytes.slice(0, count));
        }
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        this.network.libc.close(this.video); this.network.libc.close(this.feedback);
        for (const item of this.queue) item.reject(Error('Viewer media closed'));
        this.queue = []; this.queuedBytes = 0;
    }
}

export class Network {
    constructor({port, onConnection, onError, onStop, onDeviceInfo}) {
        if (!Number.isInteger(port) || port < 1 || port > 65534) throw Error('Invalid sharing port');
        this.libc = Native.library('libc.so'); this.port = port;
        this.onConnection = onConnection; this.onError = onError; this.peers = new Set();
        this.onStop = onStop;
        this.onDeviceInfo = onDeviceInfo;
        if (onStop) {
            this.stdinText = '';
            this.stdinFlags = this.libc.fcntl.variadic(2)(0, 3, 0);
            if (this.stdinFlags < 0 || this.libc.fcntl.variadic(2)(0, 4, this.stdinFlags | 2048))
                throw Error('Cannot watch sharing control input');
        }
        this.listener = this.socket(1, port);
        if (this.libc.listen(this.listener, 4)) { this.close(); throw Error('Cannot listen for viewers'); }
    }
    wouldBlock() {
        const error = new Int32Array(1);
        this.libc.ptr.memcpy(error.buffer, this.libc.ptr.__errno(), 4n);
        return error[0] === 11 || error[0] === 4;
    }
    socket(kind, port) {
        const fd = this.libc.socket(2, kind | NONBLOCK_CLOEXEC, 0);
        if (fd < 0) throw Error('Cannot open sharing socket');
        try {
            const one = new Int32Array([1]);
            if (this.libc.setsockopt(fd, 1, 2, one.buffer, 4) || this.libc.bind(fd, address(null, port), 16))
                throw Error('Cannot bind sharing port ' + port);
            return fd;
        } catch (error) { this.libc.close(fd); throw error; }
    }
    poll() {
        if (this.closed) return;
        this.pollCommands();
        if (this.closed) return;
        for (let index = 0; index < 4; index++) {
            const peer = new Uint8Array(16), length = new Uint32Array([16]);
            const fd = this.libc.accept4(this.listener, peer.buffer, length.buffer, NONBLOCK_CLOEXEC);
            if (fd < 0) {
                if (this.wouldBlock()) break;
                throw Error('Cannot accept viewer');
            }
            const one = new Int32Array([1]);
            this.libc.setsockopt(fd, 6, 1, one.buffer, 4);
            const transport = new Transport(this, fd, [...peer.subarray(4, 8)].join('.'));
            this.peers.add(transport);
            try { this.onConnection(transport); }
            catch (error) { transport.close(); this.onError?.(error); }
        }
        for (const transport of this.peers) {
            try { transport.poll(); }
            catch (error) { transport.close(error); this.onError?.(error); }
        }
    }
    pollCommands() {
        if (!this.onStop || this.stdinEnded) return;
        for (let index = 0; index < 4; index++) {
            const bytes = new Uint8Array(4096);
            const count = Number(this.libc.i64.read(0, bytes.buffer, 4096n));
            if (count < 0) {
                if (this.wouldBlock()) return;
                throw Error('Cannot read sharing control input');
            }
            if (!count) { this.stdinEnded = true; this.onStop(); return; }
            this.stdinText += String.fromCharCode(...bytes.subarray(0, count));
            if (this.stdinText.length > 4096) throw Error('Sharing command exceeds limit');
            let end;
            while ((end = this.stdinText.indexOf('\n')) >= 0) {
                const command = this.stdinText.slice(0, end).trim();
                this.stdinText = this.stdinText.slice(end + 1);
                if (command === 'stop') { this.stdinEnded = true; this.onStop(); return; }
                if (command.startsWith('device-info ')) this.onDeviceInfo?.(JSON.parse(command.slice(12)));
            }
        }
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        for (const transport of this.peers) transport.close();
        if (this.listener !== undefined) this.libc.close(this.listener);
        if (this.stdinFlags !== undefined) this.libc.fcntl.variadic(2)(0, 4, this.stdinFlags);
    }
}

// JDK-compatible Inflater supplied by Android; no optional compression library.
export function inflate(bytes, maximum, syncFlush = false) {
    const type = Java.type('java/util/zip/Inflater'), inflater = type.constructor('()V')();
    const input = Java.array('[B', Array.from(bytes, byte => byte > 127 ? byte - 256 : byte));
    const output = Java.array('[B', new Array(8192).fill(0));
    const chunks = []; let total = 0;
    try {
        type.method('setInput', '([B)V')(inflater, input);
        while (!type.method('finished', '()Z')(inflater)) {
            const count = type.method('inflate', '([B)I')(inflater, output);
            if (!count && syncFlush && type.method('needsInput', '()Z')(inflater)) break;
            if (!count) throw Error('Truncated or unsupported compressed media offer');
            total += count;
            if (total > maximum) throw Error('Inflated media offer exceeds limit');
            chunks.push(Uint8Array.from(Java.elements('[B', output).slice(0, count), byte => byte & 255));
        }
        const result = new Uint8Array(total); let offset = 0;
        for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
        return result;
    } finally {
        type.method('end', '()V')(inflater);
        Java.release(output); Java.release(input); Java.release(inflater);
    }
}
