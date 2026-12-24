import {WorkspaceBindings} from './workspace-bindings-linux.js';
import {nativeArguments} from '../../../js/nicotine/process.js';
import {utf8} from '../../../js/nicotine/text.js';
import {EwmhWorkspaces} from './workspaces-ewmh.js';

// Desktop commands receive separate argv values, never interpolated shell code.
export class WorkspaceDesktop {
  constructor(app) {
    this.app = app;
    this.c = app.libc;
    this.g = Native.library('libglib-2.0.so.0');
    this.available = false;
    this.reason = 'Workspace control is unavailable on this desktop.';
    this.workspaceLimit = 99;
    this.pendingRules = new Map();
    this.nextRule = 0;
    if (app.environment('HYPRLAND_INSTANCE_SIGNATURE') && this.program('hyprctl')) {
      this.kind = 'hyprland';
      // hyprctl prints valid help with exit status 1 on some versions.
      this.lua = this.run(['hyprctl', '--help'], [0, 1]).includes('eval <code>');
      this.available = Array.isArray(JSON.parse(this.run(['hyprctl', '-j', 'clients'])));
    } else if (app.environment('DISPLAY')) {
      this.kind = 'ewmh';
      this.ewmh = new EwmhWorkspaces(app);
      this.available = this.ewmh.available;
      this.reason = this.ewmh.reason;
    }
    this.bindings = new WorkspaceBindings(app, this);
  }
  get limit() { return this.ewmh ? this.ewmh.limit : this.workspaceLimit; }
  close() { this.bindings?.close(); this.ewmh?.close(); }
  program(name) {
    const value = this.g.ptr.g_find_program_in_path(name);
    if (Native.isNull(value)) return false;
    this.g.void.g_free(value); return true;
  }
  run(args, accepted = [0]) {
    const argv = nativeArguments(['timeout', '1s', ...args]);
    const output = new BigUint64Array(1), status = new Int32Array(1);
    if (!this.g.g_spawn_sync(null, argv.pointers.buffer, null, 4 | 16,
      undefined, null, output.buffer, null, status.buffer, null)) throw Error('Cannot run workspace command');
    const pointer = Native.pointer(output[0]);
    try {
      const length = Number(this.c.u64.strlen(pointer));
      if (length > 2097152) throw Error('Workspace response exceeds limit');
      const bytes = new ArrayBuffer(length);
      this.c.ptr.memcpy(bytes, pointer, BigInt(length));
      const text = utf8(bytes);
      if (!accepted.includes(status[0] >> 8) || (status[0] & 255))
        throw Error(`${args[0]} ${args[1]} failed (${status[0]}): ${text.trim()}`);
      return text;
    } finally { this.g.void.g_free(pointer); }
  }
  windows() {
    if (this.kind === 'hyprland') return JSON.parse(this.run(['hyprctl', '-j', 'clients']))
      .filter(w => w.mapped).map(w => ({id:w.address, pid:w.pid, title:w.title, workspace:w.workspace.id}));
    return this.ewmh.windows();
  }
  prepare(viewer, number) {
    if (this.kind === 'ewmh') { this.ewmh.prepare(viewer, number); return; }
    if (!this.lua) return;
    if (!Number.isInteger(number) || number < 1 || number > this.limit)
      throw Error('Invalid workspace destination');
    // The initial map must land on its destination, before it can paint or focus.
    // Match the exact title; remote names are data, never Lua or regex source.
    const title = '^' + viewer.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
    const name = `nicotine-relay-${this.c.getpid()}-${++this.nextRule}`;
    const rule = `name=${JSON.stringify(name)},match={title=${JSON.stringify(title)}},workspace="${number} silent",no_initial_focus=true`;
    this.run(['hyprctl', 'eval', `hl.window_rule({${rule}})`]);
    this.pendingRules.set(viewer, rule);
  }
  placed(viewer, window = null) {
    if (this.kind === 'ewmh') { this.ewmh.placed(viewer); return; }
    const rule = this.pendingRules.get(viewer);
    if (!rule) return;
    if (window && /^0x[\da-f]+$/i.test(window))
      this.run(['hyprctl', 'dispatch', `hl.dsp.window.fullscreen({window="address:${window}",mode="fullscreen",action="set"})`]);
    this.run(['hyprctl', 'eval', `hl.window_rule({${rule},enabled=false})`]);
    this.pendingRules.delete(viewer);
  }
  move(window, number) {
    if (!/^0x[\da-f]+$/i.test(window) || !Number.isInteger(number) || number < 1 || number > this.limit)
      throw Error('Invalid workspace destination');
    if (this.kind === 'hyprland') {
      if (this.lua) this.run(['hyprctl', 'dispatch', `hl.dsp.window.move({window="address:${window}",workspace="${number}",follow=false})`]);
      else this.run(['hyprctl', 'dispatch', 'movetoworkspacesilent', `${number},address:${window}`]);
    } else this.ewmh.move(window, number);
  }
  switch(number) {
    if (!Number.isInteger(number) || number < 1 || number > this.limit) throw Error('Invalid workspace number');
    if (this.kind === 'hyprland') this.run(this.lua
      ? ['hyprctl', 'dispatch', `hl.dsp.focus({workspace="${number}"})`]
      : ['hyprctl', 'dispatch', 'workspace', String(number)]);
    else this.ewmh.switch(number);
  }
}
