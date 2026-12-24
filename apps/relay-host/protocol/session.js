import {clipboardTransfer, clipboardText, clipboardPacket} from './clipboard.js';
import {join, number, field, Fields, text, equal} from './bytes.js';
import {Records} from './records.js';
import {mediaOffer} from './media-offer.js';
import {VideoPackets} from './rtp.js';

export function layout(width, height) {
    return join(Uint8Array.of(0, 0, 0, 1), number(0, 2), number(0, 2),
        number(width, 2), number(height, 2), number(0x451, 4), number(10, 2), number(5, 2),
        number(width, 2), number(height, 2), number(width, 2), number(height, 2));
}
export function messageLength(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    switch (bytes[0]) {
        case 0: return 20;
        case 2: {
            if (bytes.length < 4) return null;
            const count = view.getUint16(2);
            if (count > 128) throw Error('Too many viewer encodings');
            return 4 + count * 4;
        }
        case 3: case 8: return 10;
        case 4: case 0x0b: case 0x15: return 8;
        case 5: return 6;
        case 0x0a: case 0x22: return 4;
        case 0x1c: case 0x1d: return bytes.length < 4 ? null : 4 + view.getUint16(2);
        default: throw Error('Unsupported viewer control message: ' + bytes[0]);
    }
}

// One authenticated viewer. The adapter owns socket readiness, MediaCodec and
// Android input injection; it calls resize()/resumeMirror() for display events.
// Every callback is serialized before touching its direction's crypto state.
export class HostSession {
    constructor({openClipboard, authentication, crypto, inflate, transport, media, encoder, input, width, height, status, deviceInfo}) {
        Object.assign(this, {openClipboard, authentication, crypto, inflate, transport, mediaAdapter:media, encoderAdapter:encoder,
            input, width, height, status, deviceInfo});
        this.outgoing = Promise.resolve(); this.pictures = Promise.resolve(); this.feedback = Promise.resolve();
        this.changes = Promise.resolve(); this.lastSync = 0; this.videoVisible = true;
    }
    async run(activate) {
        try {
            this.status?.('Authenticating a Relay viewer…');
            this.records = await Records.create(this.crypto, await this.authentication.authenticate(this.transport));
            if ((await this.transport.read(1))[0] !== 0xc1) throw Error('Missing viewer initialization');
            const name = text('Relay Remote [video-pause=1]');
            await this.transport.write(join(number(this.width, 2), number(this.height, 2),
                Uint8Array.of(32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0), field(name, 4)));
            if (!equal(await this.transport.read(2), Uint8Array.of(0x21, 0))) throw Error('Invalid viewer descriptor');
            const size = new Fields(await this.transport.read(2)).number(2);
            if (size < 1 || size > 4096) throw Error('Invalid viewer descriptor size');
            await this.transport.read(size);
            if ((await this.transport.read(12))[0] !== 0x12) throw Error('Missing encryption negotiation');
            await this.transport.write(join(Uint8Array.of(0, 0, 0, 1), number(0, 8), number(0x44f, 4), this.records.setup));
            if (!equal(await this.transport.read(8), Uint8Array.of(0x12, 0, 0, 2, 0, 1, 0, 0)))
                throw Error('Invalid encryption acknowledgement');
            await activate();
            this.transport.setAuthenticated?.();
            this.protocolReady = true;
            if (this.pendingLayout) {
                this.pendingLayout = false;
                await this.send(layout(this.width, this.height));
            }
            let pending = new Uint8Array(0), transfer = null;
            while (!this.closed) {
                const size = new Fields(await this.transport.read(2)).number(2);
                const body = await this.records.decode(await this.transport.read(size));
                if (pending.length + body.length > 131072) throw Error('Control message exceeds limit');
                pending = join(pending, body);
                while (pending.length) {
                    if (transfer) {
                        const count = Math.min(transfer.remaining, pending.length);
                        if (transfer.bytes) transfer.bytes.set(pending.subarray(0, count), transfer.bytes.length - transfer.remaining);
                        pending = pending.subarray(count);
                        transfer.remaining -= count;
                        if (!transfer.remaining) {
                            if (transfer.bytes) this.receiveClipboard(transfer);
                            transfer = null;
                        }
                        continue;
                    }
                    if (pending[0] === 0x1f) {
                        if (pending.length < 16) break;
                        transfer = clipboardTransfer(pending, !!this.clipboard);
                        if (!transfer.remaining) transfer = null;
                        pending = pending.subarray(16);
                        continue;
                    }
                    const length = messageLength(pending);
                    if (length === null || pending.length < length) break;
                    await this.control(pending.subarray(0, length));
                    pending = pending.subarray(length);
                }
            }
        } finally { await this.close(); }
    }
    send(body) {
        this.outgoing = this.outgoing.then(async () => {
            for (let offset = 0; offset < body.length; offset += 65498)
                await this.transport.write(await this.records.encode(body.subarray(offset, offset + 65498)));
        });
        return this.outgoing;
    }
    async preempt() {
        if (this.protocolReady && this.preemptionWanted && !this.closed) {
            // The recipient advertised support; older viewers see an ordinary close.
            await this.send(join(Uint8Array.of(0,0,0,1), number(0,8), number(0x54435052,4)));
        }
    }
    setClipboard(enabled) {
        if (enabled === !!this.clipboard) return;
        const previous = this.clipboard;
        this.clipboard = null;
        this.lastText = null;
        try {
            previous?.close();
            if (enabled && !this.closed) {
                const active = this.openClipboard?.(() => {
                    if (active === this.clipboard) this.sendClipboard();
                });
                this.clipboard = active;
            }
        } catch { this.status?.('Clipboard sharing unavailable'); }
    }
    sendClipboard() {
        if (!this.clipboard || this.closed) return;
        try {
            const value = this.clipboard.read();
            if (value === this.lastText) return;
            const packet = clipboardPacket(value);
            if (!packet) return;
            this.lastText = value;
            this.send(packet).catch(error => this.fail(error));
        } catch { this.status?.('Could not read clipboard'); }
    }
    receiveClipboard(transfer) {
        if (!this.clipboard || this.closed) return;
        try {
            const value = clipboardText(transfer, this.inflate);
            if (value === null || value === this.lastText) return;
            this.lastText = value;
            this.clipboard.write(value);
        } catch {
            this.lastText = null;
            this.status?.('Could not receive clipboard text');
        }
    }
    async control(message) {
        if (message[0] === 0x15) return this.setClipboard(message[3] === 1);
        if (message[0] === 0x0b) return this.sendClipboard();
        if (message[0] === 2) {
            const view=new DataView(message.buffer,message.byteOffset,message.length);
            for (let at=4;at+4<=message.length;at+=4) {
                if (view.getUint32(at)===0x54434944) this.deviceInfoWanted=true;
                if (view.getUint32(at)===0x54435052) this.preemptionWanted=true;
            }
            await this.sendDeviceInfo();
        } else if (message[0] === 0x22) {
            if (message[1] !== 1 || message[2] > 1 || message[3] !== 0)
                throw Error('Invalid video visibility control');
            await this.setVideoVisible(message[2] === 1);
        } else if (message[0] === 0x1d) await this.send(layout(this.width, this.height));
        else if (message[0] === 0x1c) {
            try { await this.change(() => this.negotiateVideo(message)); }
            finally { message.fill(0); }
        } else if (this.offer && message[0] === 4) await this.input.key(message);
        else if (this.offer && message[0] === 5) await this.input.pointer(message);
    }
    async negotiateVideo(message) {
        // A new receiver starts with rollover count zero. Drain the old
        // stream before replacing its keys and packet counters together.
        const state = await VideoPackets.state(this.crypto);
        const next = await mediaOffer(this.crypto, this.inflate, message);
        if (this.offer) {
            try {
                await this.stopVideo();
                await this.releaseOffer();
            } catch (error) {
                for (const keys of Object.values(next)) keys.close();
                throw error;
            }
        }
        this.offer = next;
        this.videoState = state;
        this.lastSync = 0;
        if (!this.media) {
            this.media = await this.mediaAdapter.open(bytes => {
                const receivedOffer = this.offer;
                if (!receivedOffer || this.closed) return;
                this.feedback = this.feedback.then(() => this.receiveFeedback(bytes, receivedOffer));
                this.feedback.catch(error => this.fail(error));
            });
        }
        if (this.videoVisible && !this.closed) await this.startVideo();
    }
    async releaseOffer() {
        const previous = this.offer;
        this.offer = null;
        try { await this.feedback; }
        finally {
            if (previous) for (const keys of Object.values(previous)) keys.close();
        }
    }
    async sendDeviceInfo() {
        if (!this.deviceInfoWanted || !this.deviceInfo || this.closed) return;
        const serialized=JSON.stringify({...this.deviceInfo(), mediaRenewal:true});
        if (serialized===this.lastDeviceInfo) return;
        this.lastDeviceInfo=serialized;
        const payload=text(serialized);
        if (payload.length>4096) throw Error('Device identity exceeds limit');
        await this.send(join(Uint8Array.of(0,0,0,1),number(0,8),number(0x54434944,4),field(payload,4)));
    }
    async startVideo() {
        const packets = new VideoPackets(this.offer, bytes => this.media.send(bytes), this.videoState);
        this.packets = packets;
        this.encoder = await this.encoderAdapter.start({width:this.width, height:this.height,
            frame:(bytes, presentationTimeUs, configuration = false) => {
                if (this.closed || this.packets !== packets) return;
                // MediaCodec owns its buffer only until the adapter callback
                // returns. Retain this access unit until its ordered send ends.
                const copy = bytes.slice();
                this.pictures = this.pictures.then(() => {
                    if (!this.closed) return packets.picture(copy, presentationTimeUs, configuration);
                }).catch(error => this.fail(error));
                // A send failure belongs to this viewer. Capture.poll awaits
                // this promise; rejecting it would kill the listening helper
                // and make cleanup await the same failed picture again.
                return this.pictures;
            }});
        await this.encoder.requestSyncFrame();
        this.status?.('Streaming');
    }
    setVideoVisible(visible) {
        return this.change(async () => {
            if (this.videoVisible === visible) return;
            this.videoVisible = visible;
            if (!visible) {
                // The encoder's close releases its surface, not the display or
                // authenticated session. Input and control remain available.
                await this.stopVideo();
                this.status?.('Streaming paused');
            } else if (this.offer) await this.startVideo();
        });
    }
    async receiveFeedback(bytes, offer) {
        const body = await offer.feedback.readRtcp(bytes);
        if (!body || this.offer !== offer || this.closed) return;
        const view = new DataView(body.buffer, body.byteOffset, body.length);
        for (let offset = 0; offset + 4 <= body.length;) {
            const length = (view.getUint16(offset + 2) + 1) * 4;
            if (length < 4 || offset + length > body.length) return;
            const now = Date.now();
            if (body[offset + 1] === 206 && now - this.lastSync >= 250) {
                this.lastSync = now; await this.encoder?.requestSyncFrame();
            }
            offset += length;
        }
    }
    resize(width, height) {
        return this.change(async () => {
            if (this.width === width && this.height === height) return;
            if (!this.protocolReady) {
                this.width = width; this.height = height; this.pendingLayout = true;
                await this.input.resize?.(width, height);
                return;
            }
            await this.stopVideo();
            this.width = width; this.height = height;
            await this.input.resize?.(width, height);
            await this.send(layout(width, height));
            if (this.offer && this.videoVisible) await this.startVideo();
        });
    }
    resumeMirror() {
        return this.change(async () => {
            if (!this.encoder) return;
            await this.stopVideo(); await this.startVideo();
        });
    }
    change(action) {
        this.changes = this.changes.then(() => { if (!this.closed) return action(); });
        return this.changes;
    }
    async stopVideo() {
        this.packets = null;
        await this.encoder?.close(); this.encoder = null;
        await this.pictures;
    }
    fail(error) {
        this.status?.('Viewer disconnected: ' + error.message);
        this.transport.close();
    }
    close() {
        if (!this.closing) {
            this.closed = true;
            this.setClipboard(false);
            this.closing = this.dispose();
        }
        return this.closing;
    }
    async dispose() {
        try {
            // An in-progress start/resize must release its encoder before the
            // transport and keys are disposed. Queued changes see closed=true.
            try { await this.changes; } finally { await this.stopVideo(); }
        }
        finally {
            await this.media?.close(); await this.input.close();
            this.records?.close();
            try { await this.releaseOffer(); }
            finally { this.transport.close(); }
        }
    }
}
