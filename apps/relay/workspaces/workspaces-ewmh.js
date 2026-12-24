import {utf8} from '../../../js/nicotine/text.js';

// GNOME/Mutter and other EWMH desktops already expose these operations through
// X11/XWayland. Use their installed GDK/Xlib libraries, not a wmctrl process.
export class EwmhWorkspaces {
  constructor(app) {
    this.c = app.libc;
    this.x = Native.library('libX11.so.6');
    this.gdk = Native.library('libgdk-3.so.0');
    this.objects = Native.library('libgobject-2.0.so.0');
    this.display = this.gdk.ptr.gdk_display_open(app.environment('DISPLAY'));
    if (Native.isNull(this.display)) throw Error('Cannot open the desktop X11/XWayland display.');
    if (!this.objects.str.g_type_name_from_instance(this.display).includes('X11')) {
      this.close(); throw Error('Workspace control needs the existing X11/XWayland display.');
    }
    this.xdisplay = this.gdk.ptr.gdk_x11_display_get_xdisplay(this.display);
    this.root = this.x.u64.XDefaultRootWindow(this.xdisplay);
    this.atoms = new Map();
    const supported = new Set(this.property(this.root, '_NET_SUPPORTED', 32));
    this.available = ['_NET_CLIENT_LIST', '_NET_WM_DESKTOP', '_NET_CURRENT_DESKTOP', '_NET_NUMBER_OF_DESKTOPS']
      .every(name => supported.has(this.atom(name)));
    this.reason = this.available ? '' : 'The desktop does not expose workspace placement through X11/XWayland.';
  }
  atom(name) {
    if (!this.atoms.has(name)) this.atoms.set(name, this.x.u64.XInternAtom(this.xdisplay, name, 0));
    return this.atoms.get(name);
  }
  trap(action) {
    this.gdk.void.gdk_x11_display_error_trap_push(this.display);
    try { return action(); }
    finally { this.gdk.void.gdk_x11_display_error_trap_pop_ignored(this.display); }
  }
  property(window, name, expectedFormat) {
    return this.trap(() => {
      const type = new BigUint64Array(1), format = new Int32Array(1);
      const count = new BigUint64Array(1), remaining = new BigUint64Array(1), data = new BigUint64Array(1);
      const status = this.x.XGetWindowProperty(this.xdisplay, window, this.atom(name), 0n, 4096n,
        0, 0n, type.buffer, format.buffer, count.buffer, remaining.buffer, data.buffer);
      if (!data[0]) return expectedFormat === 8 ? '' : [];
      const pointer = Native.pointer(data[0]);
      try {
        if (status || format[0] !== expectedFormat || count[0] > 4096n || remaining[0])
          return expectedFormat === 8 ? '' : [];
        // Xlib expands format-32 properties into native longs on LP64.
        const values = expectedFormat === 32 ? new BigUint64Array(Number(count[0])) : new Uint8Array(Number(count[0]));
        this.c.ptr.memcpy(values.buffer, pointer, BigInt(values.byteLength));
        return expectedFormat === 32 ? Array.from(values) : utf8(values.buffer).replace(/\0.*$/, '');
      } finally { this.x.XFree(pointer); }
    });
  }
  get limit() { return Number(this.property(this.root, '_NET_NUMBER_OF_DESKTOPS', 32)[0] || 1n); }
  windows() {
    return this.property(this.root, '_NET_CLIENT_LIST', 32).map(window => ({
      id:'0x' + window.toString(16),
      pid:Number(this.property(window, '_NET_WM_PID', 32)[0] || 0n),
      parent:'0x' + (this.property(window, 'WM_TRANSIENT_FOR', 32)[0] || 0n).toString(16),
      title:this.property(window, '_NET_WM_NAME', 8) || this.property(window, 'WM_NAME', 8),
      workspace:Number(this.property(window, '_NET_WM_DESKTOP', 32)[0] ?? 0xffffffffn) + 1,
    }));
  }
  message(window, name, values) {
    this.trap(() => {
      const event = new ArrayBuffer(192), view = new DataView(event);
      view.setInt32(0, 33, true); // ClientMessage, XClientMessageEvent on Linux LP64.
      view.setBigUint64(24, Native.address(this.xdisplay), true);
      view.setBigUint64(32, window, true);
      view.setBigUint64(40, this.atom(name), true);
      view.setInt32(48, 32, true);
      values.forEach((value, index) => view.setBigInt64(56 + index * 8, BigInt(value), true));
      if (!this.x.XSendEvent(this.xdisplay, this.root, 0, 0x180000n, event)) throw Error('Cannot request workspace placement.');
      this.x.XFlush(this.xdisplay);
    });
  }
  prepare(viewer, number) {
    viewer.workspaceRevealed = false;
    const adapter = viewer.windowAdapter;
    let xid = adapter?.native?.xid;
    if (!xid && viewer.window && !viewer.nativeWayland) {
      const gtk = Native.library('libgtk-3.so.0');
      gtk.void.gtk_widget_realize(viewer.window);
      const surface = gtk.ptr.gtk_widget_get_window(viewer.window);
      if (!Native.isNull(surface)) xid = this.gdk.u64.gdk_x11_window_get_xid(surface);
    }
    if (xid) this.trap(() => {
      // A background remap must not activate the viewer on its old workspace.
      // Set the initial desktop and suppress focus before the map request.
      for (const [name, value] of [['_NET_WM_DESKTOP', number - 1], ['_NET_WM_USER_TIME', 0]])
        this.x.XChangeProperty(this.xdisplay, xid, this.atom(name), 6n, 32, 0,
          new BigUint64Array([BigInt(value)]).buffer, 1);
      this.x.XFlush(this.xdisplay);
    });
    if (adapter?.window) adapter.window({opaque:false});
    else if (viewer.window) Native.library('libgtk-3.so.0').void.gtk_widget_set_opacity(viewer.window, 0.0);
  }
  placed(viewer) {
    if (viewer.workspaceRevealed === true) return;
    viewer.workspaceRevealed = true;
    if (viewer.windowAdapter?.window) viewer.windowAdapter.window({opaque:true});
    else if (viewer.window) Native.library('libgtk-3.so.0').void.gtk_widget_set_opacity(viewer.window, 1.0);
  }
  move(window, number) { this.message(BigInt(window), '_NET_WM_DESKTOP', [number - 1, 2]); }
  switch(number) { this.message(this.root, '_NET_CURRENT_DESKTOP', [number - 1, 0]); }
  close() {
    if (this.display && !Native.isNull(this.display)) this.gdk.void.gdk_display_close(this.display);
    this.display = null;
  }
}
