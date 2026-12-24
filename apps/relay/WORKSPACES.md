# Workspace mode

Workspace mode presents connected remote desktops in existing local workspaces.
It is enabled by default when Relay detects working workspace control. Turn off
**Behavior → Use workspaces** to return to screen-edge switching. Preferences
are persisted by Relay in its ordinary settings store.

Tile placement remains user-controlled. Local corresponds to workspace 1.
Connected remotes directly to its right receive workspaces 2, 3, 4, and so on
from left to right. Other connected remotes receive remaining numbers, preserving
previous assignments where possible. Gray numbers identify assigned connections
that are still loading; red numbers indicate ready viewers. Workspace mode hides
screen-edge bars and centers letterboxed content. Edge mode retains its existing
edge-aligned presentation.

While a remote viewer captures the keyboard:

- Workspace switches follow the desktop's configured bindings, refreshed every
  two seconds. GNOME bindings come from GSettings; conventional Hyprland
  numbered and previous/next workspace bindings come from `hyprctl -j binds`.
- On this Ubuntu GNOME session, Super+Page Up/Page Down, Super+Alt+Left/Right,
  and Ctrl+Alt+arrows switch locally. Super+Home returns to the first workspace;
  Super+End selects the last. Super+number is local only when configured.
- Native GTK and Qt events carry their current modifier state, so a modifier
  held across a workspace/focus transition does not need to be pressed again.
- Ctrl+Shift+Escape returns to local workspace 1.
- Move-window bindings (usually adding Shift) remain remote input; Relay does
  not reassign viewer workspaces through those keys.
- Switching releases remote modifiers and keyboard capture before invoking the
  desktop integration, preventing stuck keys.

## Desktop integration

The shared controller and assignment logic live in `remote/workspaces.js` and
`remote/workspace-layout.js`. Linux selects its integration in
`workspaces/workspaces-linux.js`: Hyprland via `hyprctl`, or EWMH through the installed X11/GDK libraries.
Ubuntu GNOME uses its existing XWayland support; no wmctrl or extension is required.
The workspace count is read live to accommodate GNOME dynamic workspaces. Unsupported control is reported in Behavior;
it is not inferred from a distribution name. macOS and Windows currently retain
edge mode because they do not yet provide workspace adapters.

On Hyprland with Lua window rules, Relay installs a temporary rule before a
remote viewer maps. It places the viewer silently in its assigned workspace and
suppresses initial focus, avoiding a flash on the current desktop. Once mapped,
Relay completes placement/fullscreen and disables the temporary rule. It also
cleans up pending rules when a viewer closes or workspace mode is disabled.
These are compositor runtime commands, not edits to configuration files. The
EWMH fallback places already mapped windows and does not provide the same
pre-map flash suppression.

The main GTK window and remote viewers select their backends independently.
On Wayland the main window uses standard GTK presentation, shared with Inspector;
Qt viewers use a separate XWayland display connection. This also keeps ordinary
window styling independent of Hyprland-specific workspace support.

A connection with several display tiles currently shares one native viewer;
only one of those tiles controls its workspace placement. Independent viewers
for every display are not implemented.

## Validation

```sh
node tests/test_relay_workspaces.mjs
node tests/test_relay_workspace_ui.cjs
node tests/test_relay_workspace_input.cjs
GDK_BACKEND=wayland,x11,* .cache/development-linux/nicotine tests/relay_displays_probe.js
GDK_BACKEND=x11 .cache/development-linux/nicotine tests/relay_workspaces_probe.js
```

Browser tests require Playwright and Chromium; set `PLAYWRIGHT_MODULE` and
`CHROME` when they are not installed at the defaults. The native workspace probe
briefly opens test windows and uses workspace 99 on Hyprland. It checks initial
placement, focus preservation, fullscreen, switching, and cleanup.

Validated on Linux/Hyprland, including a native Wayland main window and a live
Qt/XWayland Apple viewer in workspace 2. Ubuntu GNOME window presentation and
separate Qt/XWayland access also pass
[container tests](../../docs/TESTING-UBUNTU.md). A native Ubuntu GNOME probe also verified moving a temporary GTK window to
workspace 2 through EWMH. Full live remote switching on GNOME, macOS, and
Windows remains unverified for these changes. A desktop
having workspaces does not by itself establish that Relay can control them.

Configured bindings for Hyprland named workspaces, Lua dispatchers, release
bindings and monitor-relative selectors are not yet supported. Local shortcut
handling is enabled only with workspace mode; Mac and Windows local workspace
integration remains unavailable. Pure binding tests and the native GNOME reader
probe live in `tests/test_relay_workspace_bindings.mjs` and
`tests/relay_workspace_bindings_probe.js`.

Remote workspaces are exclusive while workspace mode is enabled: Relay moves
unrelated windows on assigned remote workspaces back to local workspace 1,
without activating them or switching workspaces. The existing 750 ms workspace
pass performs this check. X11/XWayland transient dialogs owned by viewers remain
with their parent. Native GNOME Wayland windows are not exposed through EWMH,
so this rule cannot enforce their placement. No extra preference is added.
