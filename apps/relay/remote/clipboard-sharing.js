import { Clipboard } from '../../../js/nicotine/clipboard/adapter.js';
import './clipboard-transfer.js';
import '../../../js/nicotine/clipboard/image.js';
import '../../../js/nicotine/clipboard/encoded-image.js';

// Only the foreground remote shares text. Background sessions neither replace
// the local clipboard nor receive text copied while another remote is active.
export class ClipboardSharing {
  constructor(app, clipboard = null) {
    this.app = app;
    this.clipboard = clipboard;
    this.generation = 0;
    this.status = 'idle';
    this.sender = new globalThis.RelayClipboardTransfer.Sender(part => this.viewer?.send({clipboard:part}));
  }
  selected() {
    if (this.closed || this.app.relayPreferences.shareClipboard === false) return null;
    const active = this.app.activeViewer;
    if (active?.remoteActive && active.size && !active.closed) {
      if (!active.motion && active.keyboardWanted && !this.app.adapter.remoteKeyboardFocused(active)) return null;
      return active;
    }
    for (const viewer of this.app.viewers.values()) {
      if (viewer.sourceCrop && viewer.size && !viewer.closed &&
          this.app.adapter.remoteKeyboardFocused(viewer)) return viewer;
    }
    return null;
  }
  backend() { return this.clipboard ||= new Clipboard(); }
  error() {
    // Never include clipboard text or native exception details in logs.
    if (!this.reportedError) this.app.notify({error: 'Clipboard sharing is unavailable. Try copying again.'});
    this.reportedError = true;
  }
  preview(viewer, text, direction) {
    if (text?.format) {
      // Do not send a second full-size file just to display a diagnostic preview.
      viewer.send({clipboardPreview:{text:`Image · ${text.width} × ${text.height} · ${text.format.toUpperCase()}`, direction}});
      return;
    }
    if (typeof text !== 'string') {
      const helper = globalThis.NicotineClipboardImage, pixels = helper.decode(text);
      const scale = Math.min(1, 80 / text.width, 40 / text.height);
      const width = Math.max(1, Math.round(text.width * scale)), height = Math.max(1, Math.round(text.height * scale));
      const thumbnail = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const source = (Math.floor(y / scale) * text.width + Math.floor(x / scale)) * 4;
        thumbnail.set(pixels.subarray(source, source + 4), (y * width + x) * 4);
      }
      viewer.send({clipboardPreview:{image:helper.image(width, height, thumbnail), direction,
        width:text.width, height:text.height}});
      return;
    }
    // The overlay needs only a small preview, not another full clipboard copy.
    const lines = text.split('\n', 5);
    const preview = lines.slice(0,4).join('\n').slice(0,512);
    viewer.send({clipboardPreview:{text:preview, direction, truncated:preview.length < text.length}});
  }
  poll(now) {
    const viewer = this.selected();
    if (!viewer) this.status = 'no eligible active viewer';
    const changed = viewer !== this.viewer;
    if (changed) { this.sender.reset(); this.viewer = viewer; this.generation++; this.lastSent = undefined; this.needsSnapshot = true; }
    // Entering a desktop forces a clipboard snapshot. Image conversion runs
    // on the native UI thread, so start it only after window motion finishes.
    if (!viewer || viewer.motion || this.pending || (!this.needsSnapshot && now < (this.nextRead || 0))) return;
    this.nextRead = now + 1000;
    const generation = this.generation;
    const force = this.needsSnapshot;
    this.needsSnapshot = false;
    this.pending = true;
    this.status = 'reading local clipboard';
    try {
      const backend = viewer.computer?.backend;
      const images = backend === 'apple' || backend === 'rdp' && viewer.computer.encodings?.rdp !== 'JavaScript';
      const read = images && this.backend().readContent ? 'readContent' : 'read';
      this.backend()[read]((error, text) => {
        this.pending = false;
        if (this.closed || generation !== this.generation || viewer !== this.selected()) {
          this.status = 'read discarded after viewer change';
          this.needsSnapshot = true;
          return;
        }
        if (error) { this.status = 'local clipboard read failed'; this.error(); return; }
        if (text === null || text === this.lastSent || !globalThis.RelayClipboardTransfer.valid(text)) {
          this.status = text === null ? 'no new local text' : 'unchanged or unsupported text';
          return;
        }
        this.reportedError = false;
        this.lastSent = text;
        this.status = 'sent to viewer';
        this.sentAt = Date.now();
        this.preview(viewer, text, 'queued');
        this.sender.submit(text);
      }, force, backend === 'apple');
    } catch (_) { this.pending = false; this.error(); }
  }
  receive(viewer, part) {
    viewer.clipboardTransfer ||= new globalThis.RelayClipboardTransfer();
    if (viewer !== this.selected()) {
      if (part?.first) this.app.logProtocol?.(viewer.computer,
        {event:'clipboard-receive', reason:'ignored outside active remote'});
      viewer.clipboardTransfer.reset(); return;
    }
    const offset = part?.first ? 0 : viewer.clipboardTransfer.length || 0;
    const accepted = viewer.clipboardTransfer.receive(part, text => {
      this.generation++; // Discard any local read begun before the remote copy.
      try {
        if (typeof text !== 'string') this.backend().writeImage(text);
        else this.backend().write(text);
        this.preview(viewer, text, 'received');
        this.viewer = viewer;
        this.needsSnapshot = false;
        this.lastSent = text;
        this.reportedError = false;
        this.app.logProtocol?.(viewer.computer, {event:'clipboard-receive', reason:'written to local clipboard'});
      } catch (_) { this.error(); }
    });
    if (accepted && part?.image) viewer.send({clipboardAck:{id:part.id, offset:offset + part.pixels.length}});
  }
  acknowledge(viewer, ack) { if (viewer === this.viewer && viewer === this.selected()) this.sender.acknowledge(ack); }
  close() { this.closed = true; this.generation++; this.clipboard?.close(); }
}
