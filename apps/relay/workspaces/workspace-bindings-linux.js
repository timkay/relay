// Read the desktop's configured shortcuts; remote input must not invent local
// shortcuts that the user has assigned to something else.
export function workspaceAction(name, limit) {
  const direction = /^(?:switch-to-workspace-)?(left|right|up|down)$/.exec(name)?.[1];
  if (direction) return {direction:['left', 'up'].includes(direction) ? -1 : 1};
  if (name === 'switch-to-workspace-last') return {number:limit};
  const number = /^switch-to-workspace-(\d+)$/.exec(name)?.[1];
  return number ? {number:Number(number)} : null;
}

export function hyprlandWorkspaceAction(binding) {
  if (binding.dispatcher !== 'workspace' || binding.release || binding.mouse) return null;
  const argument = String(binding.arg || '').trim();
  if (/^[1-9]\d*$/.test(argument)) return {number:Number(argument)};
  if (/^[+-]1$/.test(argument)) return {direction:Number(argument)};
  // Named workspaces, monitor-relative selectors, and Lua dispatchers cannot
  // be represented as Relay's numbered workspace destination.
  return null;
}

export class WorkspaceBindings {
  constructor(app, desktop) {
    this.desktop = desktop;
    this.glib = Native.library('libglib-2.0.so.0');
    this.gdk = Native.library('libgdk-3.so.0');
    if (desktop.kind === 'hyprland') { this.kind = 'hyprland'; return; }
    if (!/(?:^|:)GNOME(?:$|:)/i.test(app.environment('XDG_CURRENT_DESKTOP') || '')) return;
    this.gio = Native.library('libgio-2.0.so.0');
    const source = this.gio.ptr.g_settings_schema_source_get_default();
    if (Native.isNull(source)) return;
    const schema = this.gio.ptr.g_settings_schema_source_lookup(source, 'org.gnome.desktop.wm.keybindings', 1);
    if (Native.isNull(schema)) return;
    this.gio.void.g_settings_schema_unref(schema);
    this.settings = this.gio.ptr.g_settings_new('org.gnome.desktop.wm.keybindings');
    this.gtk = Native.library('libgtk-3.so.0');
    this.kind = 'gnome';
  }

  read() {
    if (this.kind === 'hyprland') return this.hyprland();
    if (this.kind !== 'gnome') return [];
    const bindings = [];
    const names = ['left', 'right', 'up', 'down', 'last', ...Array.from({length:12}, (_, i) => String(i + 1))];
    for (const suffix of names) {
      const name = 'switch-to-workspace-' + suffix;
      const value = this.gio.ptr.g_settings_get_value(this.settings, name);
      try {
        const count = Number(this.glib.u64.g_variant_n_children(value));
        for (let index = 0; index < count; index++) {
          const child = this.glib.ptr.g_variant_get_child_value(value, BigInt(index));
          try {
            const accelerator = this.glib.str.g_variant_get_string(child, null);
            const key = new Uint32Array(1), mask = new Uint32Array(1);
            this.gtk.void.gtk_accelerator_parse(accelerator, key.buffer, mask.buffer);
            const supportedMask = 1 | 4 | 8 | 64 | (1 << 26) | (1 << 28);
            if (!key[0] || (mask[0] & ~supportedMask)) continue;
            bindings.push({symbol:this.gdk.u32.gdk_keyval_to_lower(key[0]),
              ctrlKey:!!(mask[0] & 4), altKey:!!(mask[0] & 8), shiftKey:!!(mask[0] & 1),
              metaKey:!!(mask[0] & (64 | (1 << 26) | (1 << 28))),
              ...workspaceAction(name, this.desktop.limit)});
          } finally { this.glib.void.g_variant_unref(child); }
        }
      } finally { this.glib.void.g_variant_unref(value); }
    }
    return bindings;
  }

  hyprland() {
    const bindings = [];
    const configured = JSON.parse(this.desktop.run(['hyprctl', '-j', 'binds']));
    for (const binding of configured) {
      const action = hyprlandWorkspaceAction(binding);
      if (!action || !binding.key || binding.key.startsWith('code:')) continue;
      const symbol = this.gdk.u32.gdk_keyval_from_name(binding.key);
      if (!symbol) continue;
      const mask = binding.modmask || 0;
      if (mask & ~(1 | 4 | 8 | 64)) continue;
      bindings.push({symbol:this.gdk.u32.gdk_keyval_to_lower(symbol),
        ctrlKey:!!(mask & 4), altKey:!!(mask & 8), shiftKey:!!(mask & 1),
        metaKey:!!(mask & 64), ...action});
    }
    // Lua callbacks expose neither their workspace destination nor, for code
    // bindings, the key. Unknown bindings must not masquerade as an explicitly
    // empty shortcut set and disable the workspace escape fallback.
    return !bindings.length && configured.some(binding => binding.dispatcher === '__lua') ? null : bindings;
  }

  close() {
    if (this.settings) Native.library('libgobject-2.0.so.0').void.g_object_unref(this.settings);
    this.settings = null;
  }
}
