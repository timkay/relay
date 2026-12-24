import { utf8 } from '../../../js/nicotine/text.js';

// Preserve GDK's error policy, including its scoped error traps. An unexpected
// BadAtom otherwise exits before JavaScript can record the native caller.
export function installX11ErrorTrace(app) {
  const x = Native.library('libX11.so.6'), c = Native.library('libc.so.6');
  let previous;
  const callback = Native.callback.i32(null, null, (display, event) => {
    try {
      // XErrorEvent on Linux LP64: resource at 16, serial at 24, codes at 32.
      const bytes = new ArrayBuffer(40), fields = new DataView(bytes);
      c.ptr.memcpy(bytes,event,40n);
      if (fields.getUint8(32) === 5) {
        const addresses = new BigUint64Array(32);
        const count = c.backtrace(addresses.buffer,addresses.length);
        const symbols = c.ptr.backtrace_symbols(addresses.buffer,count);
        const frames = [];
        if (!Native.isNull(symbols)) {
          try {
            const strings = new BigUint64Array(count);
            c.ptr.memcpy(strings.buffer,symbols,BigInt(strings.byteLength));
            for (const address of strings) {
              const pointer = Native.pointer(address);
              const length = Math.min(2048,Number(c.u64.strlen(pointer)));
              const text = new ArrayBuffer(length);
              c.ptr.memcpy(text,pointer,BigInt(length));
              frames.push(utf8(text));
            }
          } finally { c.void.free(symbols); }
        }
        app.logDiagnostic('x11-bad-atom', {category:'windows',
          resource:fields.getBigUint64(16,true).toString(), serial:fields.getBigUint64(24,true).toString(),
          request:fields.getUint8(33), minor:fields.getUint8(34), frames});
      }
    } catch (error) {
      console.error('Relay X11 error trace: ' + error.message);
    }
    return previous(display,event);
  });
  previous = Native.function(x.ptr.XSetErrorHandler(callback));
  // The owning app keeps this callback alive through window cleanup and exec.
  return callback;
}
