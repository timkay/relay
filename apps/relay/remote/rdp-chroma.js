(function () {
  'use strict';
  // MS-RDPEGFX 3.3.8.3.1–3: full-range BT.709 and AVC444 view combination.
  // https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpegfx/781406c3-5e24-4f2b-b6ff-42b76bf64f6d
  // Canvas retains rendered pixels. Keep only the main I420 reference needed
  // by later chroma-only updates, never another full RGB or YUV444 framebuffer.
  const clamp = value => Math.max(0, Math.min(255, value));
  function integer(value, minimum, maximum, name) {
    if (!Number.isInteger(value) || value < minimum || value > maximum)
      throw Error('Invalid RDP chroma ' + name);
    return value;
  }
  function planes(frame, width, height) {
    if (!frame || frame.width !== width || frame.height !== height ||
        !(frame.data instanceof Uint8Array) || !Array.isArray(frame.layout) ||
        !['I420','NV12'].includes(frame.format)) throw Error('Invalid RDP chroma planes');
    const top = integer(frame.top ?? 0,0,height - 1,'band top');
    const bandRows = integer(frame.rows ?? height,1,height - top,'band rows');
    if (top % 16 || bandRows % 16) throw Error('RDP chroma band must align to 16');
    const interleaved = frame.format === 'NV12';
    if (frame.layout.length !== (interleaved ? 2 : 3)) throw Error('Invalid RDP chroma plane count');
    const layout = frame.layout.map((part, index) => {
      const columns = index === 0 || interleaved ? width : width / 2;
      const rows = index === 0 ? bandRows : bandRows / 2;
      const offset = integer(part.offset, 0, frame.data.length, 'plane offset');
      const stride = integer(part.stride, columns, frame.data.length, 'plane stride');
      if (offset + (rows - 1) * stride + columns > frame.data.length)
        throw Error('Truncated RDP chroma plane');
      return {offset,stride};
    });
    return {
      covers:rect => {
        if (Math.floor(rect.top / 16) * 16 < top || Math.ceil(rect.bottom / 16) * 16 > top + bandRows)
          throw Error('RDP chroma region outside decoded band');
      },
      y:(x,y) => frame.data[layout[0].offset + (y - top) * layout[0].stride + x],
      uv:(component,x,y) => {
        const part = layout[interleaved ? 1 : component + 1];
        return frame.data[part.offset + (y - top / 2) * part.stride + (interleaved ? x * 2 + component : x)];
      },
    };
  }
  function rgb(output, at, y, u, v) {
    u -= 128; v -= 128;
    output[at] = clamp((256 * y + 403 * v) >> 8);
    output[at + 1] = clamp((256 * y - 48 * u - 120 * v) >> 8);
    output[at + 2] = clamp((256 * y + 475 * u) >> 8);
    output[at + 3] = 255;
  }
  class RelayRdpChroma {
    constructor(width, height) {
      integer(width,16,4096,'width'); integer(height,16,4096,'height');
      if (width % 16 || height % 16) throw Error('RDP chroma dimensions must align to 16');
      this.width = width; this.height = height;
      const pixels = width * height;
      this.main = new Uint8Array(pixels * 3 / 2);
      this.y = this.main.subarray(0,pixels);
      this.u = this.main.subarray(pixels,pixels * 5 / 4);
      this.v = this.main.subarray(pixels * 5 / 4);
      this.valid = new Uint8Array(pixels / 256);
    }
    rectangle(rect) {
      if (!rect) throw Error('Missing RDP chroma rectangle');
      integer(rect.left,0,this.width - 1,'left'); integer(rect.top,0,this.height - 1,'top');
      integer(rect.right,rect.left + 1,this.width,'right');
      integer(rect.bottom,rect.top + 1,this.height,'bottom');
      return rect;
    }
    applyMain(frame, regions) {
      const source = planes(frame,this.width,this.height);
      if (!Array.isArray(regions)) throw Error('Invalid RDP chroma regions');
      // Validate all rectangles before changing the reference.
      for (const rect of regions) { this.rectangle(rect); source.covers(rect); }
      for (const rect of regions) {
        const left = Math.floor(rect.left / 16) * 16, top = Math.floor(rect.top / 16) * 16;
        const right = Math.ceil(rect.right / 16) * 16, bottom = Math.ceil(rect.bottom / 16) * 16;
        for (let y = top; y < bottom; y++) {
          for (let x = left; x < right; x++) this.y[y * this.width + x] = source.y(x,y);
        }
        for (let y = top / 2; y < bottom / 2; y++) {
          for (let x = left / 2; x < right / 2; x++) {
            const at = y * (this.width / 2) + x;
            this.u[at] = source.uv(0,x,y); this.v[at] = source.uv(1,x,y);
          }
        }
        for (let y = top / 16; y < bottom / 16; y++)
          this.valid.fill(1,y * (this.width / 16) + left / 16,y * (this.width / 16) + right / 16);
      }
    }
    ready(rect) {
      this.rectangle(rect);
      for (let y = Math.floor(rect.top / 16); y < Math.ceil(rect.bottom / 16); y++)
        for (let x = Math.floor(rect.left / 16); x < Math.ceil(rect.right / 16); x++)
          if (!this.valid[y * (this.width / 16) + x]) throw Error('RDP chroma update has no main reference');
    }
    renderMain(rect) {
      this.ready(rect);
      const output = new Uint8ClampedArray((rect.right - rect.left) * (rect.bottom - rect.top) * 4);
      let at = 0;
      for (let y = rect.top; y < rect.bottom; y++) {
        for (let x = rect.left; x < rect.right; x++,at += 4) {
          const chroma = Math.floor(y / 2) * (this.width / 2) + Math.floor(x / 2);
          rgb(output,at,this.y[y * this.width + x],this.u[chroma],this.v[chroma]);
        }
      }
      return output;
    }
    renderAux(frame, rect, version = 2) {
      this.ready(rect);
      const source = planes(frame,this.width,this.height);
      source.covers(rect);
      if (version !== 1 && version !== 2) throw Error('Unsupported RDP chroma version');
      const outputWidth = rect.right - rect.left;
      const output = new Uint8ClampedArray(outputWidth * (rect.bottom - rect.top) * 4);
      // Recover one 2x2 chroma group before applying the region mask. All
      // groups are independent, so no full-frame conversion buffer is needed.
      const u = new Uint8Array(4), v = new Uint8Array(4);
      for (let y = rect.top & ~1; y < rect.bottom; y += 2) {
        for (let x = rect.left & ~1; x < rect.right; x += 2) {
          for (let component = 0; component < 2; component++) {
            const values = component === 0 ? u : v;
            if (version === 2) {
              const packedX = x / 2 + component * (this.width / 2);
              values[1] = source.y(packedX,y);
              values[3] = source.y(packedX,y + 1);
              values[2] = source.uv((x / 2) % 2,Math.floor(x / 4) + component * (this.width / 4),y / 2);
            } else {
              const packedY = Math.floor(y / 16) * 16 + (y % 16) / 2 + component * 8;
              values[1] = source.uv(component,x / 2,y / 2);
              values[2] = source.y(x,packedY);
              values[3] = source.y(x + 1,packedY);
            }
            const main = (component === 0 ? this.u : this.v)[(y / 2) * (this.width / 2) + x / 2];
            values[0] = clamp(4 * main - values[1] - values[2] - values[3]);
          }
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
            const px = x + dx, py = y + dy;
            if (px < rect.left || px >= rect.right || py < rect.top || py >= rect.bottom) continue;
            const at = ((py - rect.top) * outputWidth + px - rect.left) * 4;
            rgb(output,at,this.y[py * this.width + px],u[dy * 2 + dx],v[dy * 2 + dx]);
          }
        }
      }
      return output;
    }
  }
  window.RelayRdpChroma = RelayRdpChroma;
})();
