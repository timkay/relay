import { prepareKeyboardPriority } from '../../../js/nicotine/input/keyboard-priority-x11.js';
import { utf8 } from '../../../js/nicotine/text.js';

// The QML child owns its window. GDK wraps that child's XID so the existing
// GTK event loop can capture keys and place the window without global hooks.
export class QtX11Window {
  constructor(viewer, host, title) {
    this.viewer = viewer;
    this.host = host;
    this.title = title;
    this.gdk = host.gdk;
    this.libc = viewer.libc;
    this.x = Native.library('libX11.so.6');
    this.display = host.x11Display();
    this.xdisplay = this.gdk.ptr.gdk_x11_display_get_xdisplay(this.display);
    this.root = this.x.u64.XDefaultRootWindow(this.xdisplay);
    this.xid = 0n;
    this.surface = null;
  }
  trap(action) {
    this.gdk.void.gdk_x11_display_error_trap_push(this.display);
    try { return action(); }
    finally { this.gdk.void.gdk_x11_display_error_trap_pop_ignored(this.display); }
  }
  property(window, name, count, expectedFormat = 32) {
    const atom = this.x.u64.XInternAtom(this.xdisplay, name, 1);
    if (!atom) return [];
    const type = new BigUint64Array(1), format = new Int32Array(1);
    const length = new BigUint64Array(1), remaining = new BigUint64Array(1), data = new BigUint64Array(1);
    const result = this.x.XGetWindowProperty(this.xdisplay, window, atom, 0n, BigInt(count), 0, 0n,
      type.buffer, format.buffer, length.buffer, remaining.buffer, data.buffer);
    if (!data[0]) return [];
    const pointer = Native.pointer(data[0]);
    try {
      if (result || format[0] !== expectedFormat || length[0] > BigInt(count)) return [];
      const values = expectedFormat === 32 ? new BigUint64Array(Number(length[0])) : new Uint8Array(Number(length[0]));
      this.libc.ptr.memcpy(values.buffer, pointer, BigInt(values.byteLength));
      return expectedFormat === 32 ? Array.from(values) : utf8(values.buffer).replace(/\0.*$/, '');
    } finally { this.x.XFree(pointer); }
  }
  attach(pid, placementChanged) {
    if (this.xid) return true;
    return this.trap(() => {
      const windows = this.property(this.root, '_NET_CLIENT_LIST', 4096);
      this.xid = windows.find(id => this.property(id, '_NET_WM_PID', 1)[0] === BigInt(pid) &&
        (!this.title || this.property(id, '_NET_WM_NAME', 4096, 8) === this.title)) || 0n;
      if (!this.xid) return false;
      this.surface = this.gdk.ptr.gdk_x11_window_foreign_new_for_display(this.display, this.xid);
      if (Native.isNull(this.surface)) { this.xid = 0n; return false; }
      // Background reconnects may remap this ordinary window. A zero user
      // time tells the window manager that mapping it was not a user action.
      this.backgroundMap();
      if (placementChanged) {
        const events = this.gdk.gdk_window_get_events(this.surface);
        this.gdk.void.gdk_window_set_events(this.surface, events | (1 << 15)); // GDK_STRUCTURE_MASK
      }
      this.filter = Native.callback.i32(null, null, null, this.viewer.guarded(event => {
        if (placementChanged && this.viewer.wakePresented) {
          const eventType = new Int32Array(1);
          this.libc.ptr.memcpy(eventType.buffer, event, 4n);
          if (eventType[0] === 19 || eventType[0] === 22) placementChanged(); // MapNotify or ConfigureNotify
        }
        if (!this.viewer.keyboardCaptured) return 0;
        // XKeyEvent on LP64: window at 32, modifier state at 80, keycode at 84.
        const bytes = new ArrayBuffer(96);
        this.libc.ptr.memcpy(bytes, event, 96n);
        const fields = new DataView(bytes), type = fields.getInt32(0, true);
        if (fields.getBigUint64(32, true) !== this.xid || (type !== 2 && type !== 3)) return 0;
        const symbol = new BigUint64Array(1);
        this.x.XLookupString(bytes, new ArrayBuffer(64), 64, symbol.buffer, null);
        const value = Number(symbol[0]), state = fields.getUint32(80, true);
        this.viewer.queueInput({symbol: value, code: 'x:' + fields.getUint32(84, true), down: type === 2, modifiers:state,
          escape: type === 2 && value === 0xff1b && (state & 5) === 5});
        return 2; // GDK_FILTER_REMOVE: the remote consumes captured keys.
      }, 0));
      this.gdk.void.gdk_window_add_filter(this.surface, this.filter, null);
      // Let the compositor process this before capture at the end of the slide.
      prepareKeyboardPriority(this.x, this.xdisplay, this.xid, 'com.thingcontrol.relay.remote', 'NicotineRelayRemote');
      this.allowGrab(true);
      return true;
    });
  }
  backgroundMap() {
    if (!this.surface || Native.isNull(this.surface)) return;
    this.gdk.void.gdk_x11_window_set_user_time(this.surface, 0);
    // Qt may keep its user-time property on a separate helper window; the
    // window manager consults that helper in preference to the top-level.
    const helper = this.property(this.xid, '_NET_WM_USER_TIME_WINDOW', 1)[0];
    if (helper) this.trap(() => {
      const atom = this.x.u64.XInternAtom(this.xdisplay, '_NET_WM_USER_TIME', 0);
      this.x.XChangeProperty(this.xdisplay, helper, atom, 6n, 32, 0, new BigUint64Array([0n]).buffer, 1);
      this.x.XFlush(this.xdisplay);
    });
  }
  mapDesktop(wakeFullscreen) {
    // Qt still receives the visibility change to keep its internal state in
    // sync. Map now so Chromium handling that message cannot delay edge entry.
    this.trap(() => {
      // A withdrawn window has no window manager to handle a fullscreen
      // message. Advertise its initial state before mapping, as required by
      // EWMH. The managed-window path still handles an already visible shell.
      if (wakeFullscreen && !this.property(this.xid, 'WM_STATE', 2)[0]) {
        this.type(true);
        const atom = name => this.x.u64.XInternAtom(this.xdisplay, name, 0);
        const state = new Set(this.property(this.xid, '_NET_WM_STATE', 64));
        state.add(atom('_NET_WM_STATE_FULLSCREEN'));
        state.add(atom('_NET_WM_STATE_ABOVE'));
        this.x.XChangeProperty(this.xdisplay, this.xid, atom('_NET_WM_STATE'), 4n, 32, 0,
          new BigUint64Array(state).buffer, state.size);
      }
      this.x.XMapWindow(this.xdisplay, this.xid);
      this.x.XFlush(this.xdisplay);
    });
  }
  move(frame, scale) {
    if (!this.xid) return;
    this.trap(() => {
      this.x.XMoveResizeWindow(this.xdisplay, this.xid, Math.round(frame.x * scale), Math.round(frame.y * scale),
        Math.round(frame.width * scale), Math.round(frame.height * scale));
      this.x.XFlush(this.xdisplay);
    });
  }
  matchesFrame(frame, scale) {
    if (!this.xid || !frame) return false;
    return this.trap(() => {
      const x = new Int32Array(1), y = new Int32Array(1), child = new BigUint64Array(1);
      if (!this.x.XTranslateCoordinates(this.xdisplay, this.xid, this.root, 0, 0, x.buffer, y.buffer, child.buffer)) return false;
      const width = new Uint32Array(1), height = new Uint32Array(1), border = new Uint32Array(1), depth = new Uint32Array(1);
      const relativeX = new Int32Array(1), relativeY = new Int32Array(1);
      if (!this.x.XGetGeometry(this.xdisplay, this.xid, child.buffer, relativeX.buffer, relativeY.buffer,
          width.buffer, height.buffer, border.buffer, depth.buffer)) return false;
      return x[0] === Math.round(frame.x * scale) && y[0] === Math.round(frame.y * scale) &&
        width[0] === Math.round(frame.width * scale) && height[0] === Math.round(frame.height * scale);
    });
  }
  type(fullscreen) {
    if (!this.xid) return;
    this.trap(() => {
      const atom = this.x.u64.XInternAtom(this.xdisplay, '_NET_WM_WINDOW_TYPE', 0);
      const type = this.x.u64.XInternAtom(this.xdisplay, fullscreen ? '_NET_WM_WINDOW_TYPE_NORMAL' : '_NET_WM_WINDOW_TYPE_DOCK', 0);
      this.x.XChangeProperty(this.xdisplay, this.xid, atom, 4n, 32, 0, new BigUint64Array([type]).buffer, 1);
      this.x.XFlush(this.xdisplay);
    });
  }
  allowGrab(active) {
    const message = new ArrayBuffer(192), fields = new DataView(message);
    fields.setInt32(0, 33, true);
    fields.setBigUint64(24, Native.address(this.xdisplay), true);
    fields.setBigUint64(32, this.xid, true);
    fields.setBigUint64(40, this.x.u64.XInternAtom(this.xdisplay, '_XWAYLAND_MAY_GRAB_KEYBOARD', 0), true);
    fields.setInt32(48, 32, true);
    fields.setBigInt64(56, active ? 1n : 0n, true);
    this.x.XSendEvent(this.xdisplay, this.root, 0, 0x180000n, message);
    this.x.XFlush(this.xdisplay);
  }
  fullscreen(active) { this.setState('_NET_WM_STATE_FULLSCREEN', active); }
  isFullscreen() {
    if (!this.xid) return false;
    const fullscreen = this.x.u64.XInternAtom(this.xdisplay, '_NET_WM_STATE_FULLSCREEN', 1);
    return !!fullscreen && this.property(this.xid, '_NET_WM_STATE', 64).includes(fullscreen);
  }
  coverLocalApps(active) {
    this.setState('_NET_WM_STATE_ABOVE', active);
    if (active && this.xid) this.trap(() => { this.x.XRaiseWindow(this.xdisplay, this.xid); this.x.XFlush(this.xdisplay); });
  }
  setState(name, active) {
    if (!this.xid) return;
    this.trap(() => {
      const message = new ArrayBuffer(192), fields = new DataView(message);
      fields.setInt32(0, 33, true);
      fields.setBigUint64(24, Native.address(this.xdisplay), true);
      fields.setBigUint64(32, this.xid, true);
      fields.setBigUint64(40, this.x.u64.XInternAtom(this.xdisplay, '_NET_WM_STATE', 0), true);
      fields.setInt32(48, 32, true);
      fields.setBigInt64(56, active ? 1n : 0n, true);
      fields.setBigUint64(64, this.x.u64.XInternAtom(this.xdisplay, name, 0), true);
      fields.setBigInt64(80, 1n, true);
      this.x.XSendEvent(this.xdisplay, this.root, 0, 0x180000n, message);
      this.x.XFlush(this.xdisplay);
    });
  }
  focus() {
    if (!this.xid) return;
    this.trap(() => {
      this.x.XSetInputFocus(this.xdisplay, this.xid, 2, 0n);
      this.x.XFlush(this.xdisplay);
    });
  }
  focused() {
    if (!this.xid) return false;
    return this.trap(() => {
      const focus = new BigUint64Array(1), revert = new Int32Array(1);
      this.x.XGetInputFocus(this.xdisplay, focus.buffer, revert.buffer);
      return focus[0] === this.xid;
    });
  }
  capture(active) {
    if (!this.xid) return false;
    return this.trap(() => {
      if (!active) {
        if (this.captured) this.x.XUngrabKeyboard(this.xdisplay, 0n);
        this.captured = false;
        return false;
      }
      // A core keyboard grab delivers XKeyEvents to the filter above. A GDK
      // seat grab would deliver XI2 GenericEvents with a different event layout.
      this.captured = this.x.XGrabKeyboard(this.xdisplay, this.xid, 0, 1, 1, 0n) === 0;
      return this.captured;
    });
  }
  pointer(message, frame, scale) {
    if (!this.xid) return;
    this.trap(() => {
      const x = new Int32Array(1), y = new Int32Array(1), child = new BigUint64Array(1);
      if (!this.x.XTranslateCoordinates(this.xdisplay, this.xid, this.root, 0, 0, x.buffer, y.buffer, child.buffer)) return;
      this.x.XWarpPointer(this.xdisplay, 0n, this.root, 0, 0, 0, 0,
        x[0] + message.x, y[0] + message.y);
      this.x.XFlush(this.xdisplay);
    });
  }
  close() {
    if (!this.xid) return;
    this.capture(false);
    this.gdk.void.gdk_window_remove_filter(this.surface, this.filter, null);
    this.host.objects.void.g_object_unref(this.surface);
    this.surface = null;
    this.xid = 0n;
  }
}
