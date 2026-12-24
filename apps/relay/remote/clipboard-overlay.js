// A bounded view of the latest shared text, held only in this viewer's memory.
(() => {
  class ClipboardOverlay {
    constructor(bounds = () => null) {
      this.bounds = bounds;
      this.sharing = true;
      this.element = document.createElement('div');
      this.element.className = 'relay-clipboard-overlay';
      this.element.setAttribute('aria-label', 'Shared clipboard');
      Object.assign(this.element.style, {position:'fixed', right:'12px', bottom:'12px',
        zIndex:'7', pointerEvents:'none', padding:'7px 10px', borderRadius:'6px',
        background:'#111c', color:'#fff', font:'13px/1.5 monospace', whiteSpace:'pre-wrap',
        overflowWrap:'anywhere', width:'320px', maxWidth:'calc(100vw - 24px)',
        maxHeight:'140px', overflow:'hidden'});
      this.element.hidden = true;
      globalThis.RelayOverlayStack.add(this.element, 2);
      this.render();
    }
    enable(value) { this.element.hidden = !value; this.position(); }
    share(value) { this.error = false; this.sharing = value; if (!value) this.preview = null; this.render(); }
    update(preview) {
      if (!this.sharing || (typeof preview?.text !== 'string' && !globalThis.NicotineClipboardImage?.valid(preview?.image))) return;
      this.preview = {...preview, ...(typeof preview.text === 'string' ? {text:preview.text.slice(0,512)} : {})};
      this.render();
    }
    sent(preview) {
      if (preview !== this.preview || preview?.direction !== 'queued') return;
      preview.direction = 'sent';
      this.render();
    }
    failed(preview = this.preview) {
      if (preview !== this.preview) return;
      this.preview = null;
      this.error = true;
      this.render();
    }
    render() {
      let text = 'Shared clipboard';
      if (!this.sharing) text += ' · Disabled';
      else if (this.preview) {
        const value = this.preview;
        if (value.direction === 'received') text += ' · Remote → local';
        else text += value.direction === 'sent' ? ' · Local → remote (sent)' : ' · Local → remote (queued)';
        text += '\n' + (value.image ? `Image · ${value.width} × ${value.height}` : value.text === '' ? '(empty)' : value.text);
        if (value.truncated) text += '\n… (preview truncated)';
        this.error = false;
      } else text += this.error ? '\nTransfer failed' : '\nWaiting for shared text…';
      this.element.textContent = text;
      if (this.sharing && this.preview?.image) {
        const image = this.preview.image, pixels = globalThis.NicotineClipboardImage.decode(image);
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        canvas.style.display = 'block'; canvas.style.marginTop = '4px';
        canvas.setAttribute('aria-label', 'Shared image preview');
        canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels), image.width, image.height), 0, 0);
        this.element.append(canvas);
      }
      this.position();
    }
    position() {
      globalThis.RelayOverlayStack.position(this.bounds());
    }
  }
  globalThis.RelayClipboardOverlay = ClipboardOverlay;
})();
