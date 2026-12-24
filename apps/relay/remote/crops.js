// Crop bounds are framebuffer pixels. Window size only changes local scale.
(() => {
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

  function rectangle(start, end, bounds) {
    const left = clamp(Math.floor(Math.min(start.x, end.x)), bounds.x, bounds.x + bounds.width);
    const top = clamp(Math.floor(Math.min(start.y, end.y)), bounds.y, bounds.y + bounds.height);
    const right = clamp(Math.ceil(Math.max(start.x, end.x)), bounds.x, bounds.x + bounds.width);
    const bottom = clamp(Math.ceil(Math.max(start.y, end.y)), bounds.y, bounds.y + bounds.height);
    return {x: left, y: top, width: right - left, height: bottom - top};
  }

  function placement(crop, width, height) {
    const scale = Math.min(width / crop.width, height / crop.height);
    return {x: (width - crop.width * scale) / 2, y: (height - crop.height * scale) / 2,
      width: crop.width * scale, height: crop.height * scale, scale};
  }

  function pointer(crop, frame, x, y) {
    return {x: crop.x + clamp(Math.floor((x - frame.x) / frame.scale), 0, crop.width - 1),
      y: crop.y + clamp(Math.floor((y - frame.y) / frame.scale), 0, crop.height - 1)};
  }

  function hyper(event) {
    return event.ctrlKey && event.altKey && event.shiftKey && event.metaKey;
  }

  // The owner installs these handlers before forwarding input to RFB. Selection
  // uses the existing decoder canvas, even if only one display is visible.
  class Selection {
    constructor(canvas, bounds, complete, release) {
      this.canvas = canvas;
      this.bounds = bounds;
      this.complete = complete;
      this.release = release;
      this.overlay = document.createElement('div');
      this.overlay.setAttribute('aria-hidden', 'true');
      Object.assign(this.overlay.style, {position: 'fixed', pointerEvents: 'none', zIndex: '10',
        border: '1px solid #fff', outline: '1px solid #245ea8', background: '#4285f426', display: 'none'});
      document.body.append(this.overlay);
    }
    point(event) {
      const frame = this.canvas.getBoundingClientRect();
      return {x: (event.clientX - frame.left) * this.canvas.width / frame.width,
        y: (event.clientY - frame.top) * this.canvas.height / frame.height};
    }
    arm() { this.armed = true; this.canvas.style.cursor = 'crosshair'; }
    cancel() {
      const drag = this.drag;
      this.drag = null; this.armed = false;
      if (drag && this.canvas.hasPointerCapture(drag.id)) this.canvas.releasePointerCapture(drag.id);
      this.overlay.style.display = 'none'; this.canvas.style.cursor = '';
    }
    key(event) {
      this.hyperHeld = hyper(event);
      if (hyper(event)) this.chord = true;
      if (!this.armed && !this.drag && !this.chord) return false;
      event.preventDefault(); event.stopImmediatePropagation();
      // Release modifiers already forwarded while the chord was being pressed.
      this.release();
      if (event.key === 'Escape' && event.type === 'keydown') this.cancel();
      if (!event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) this.chord = false;
      return true;
    }
    event(event, capture = true) {
      if (!this.drag) {
        if (event.type !== 'pointerdown' || event.button !== 0 || !this.armed && !this.hyperHeld && !hyper(event)) return false;
        const bounds = this.bounds();
        if (!bounds) return false;
        const start = this.point(event);
        if (start.x < bounds.x || start.y < bounds.y || start.x >= bounds.x + bounds.width || start.y >= bounds.y + bounds.height) return false;
        this.release();
        this.drag = {id: event.pointerId, start, bounds};
        if (capture) this.canvas.setPointerCapture(event.pointerId);
      }
      if (event.pointerId !== this.drag.id) return false;
      event.preventDefault(); event.stopImmediatePropagation();
      const crop = rectangle(this.drag.start, this.point(event), this.drag.bounds);
      const frame = this.canvas.getBoundingClientRect();
      Object.assign(this.overlay.style, {display: 'block', left: frame.left + crop.x * frame.width / this.canvas.width + 'px',
        top: frame.top + crop.y * frame.height / this.canvas.height + 'px',
        width: crop.width * frame.width / this.canvas.width + 'px', height: crop.height * frame.height / this.canvas.height + 'px'});
      if (event.type === 'pointerup') {
        this.cancel();
        if (crop.width > 1 && crop.height > 1) this.complete(crop);
      } else if (event.type === 'pointercancel' || event.type === 'lostpointercapture') this.cancel();
      return true;
    }
    dispose() { this.cancel(); this.overlay.remove(); }
  }
  window.RelayCrops = {rectangle, placement, pointer, hyper, Selection};
})();
