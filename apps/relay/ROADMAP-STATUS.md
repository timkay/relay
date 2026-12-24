# Relay roadmap evidence

Reviewed October 20, 2026. Source evidence establishes implementation, not native
validation on every OS. No runtime changes, builds or deployment accompany this
audit.

| Area | Implemented | Remaining evidence or work |
| --- | --- | --- |
| Names and IP changes | `remote/desktop.js` refreshes mDNS every 30 seconds, on focus and online; saved `.local` names are queried. Discovered display names refresh; connection destinations are reported separately. POSIX DNS runs in bounded resolver workers. | Arbitrary DNS names refresh when connecting, rather than periodic background DNS refresh. |
| Stale duplicate tiles | `remote/identity.js` and `desktop.js` consolidate disconnected endpoints after verified server-key, MAC or Bonjour identity matches. Layout/preferences survive; retries stop. Empty historical identity objects no longer suppress matching saved server trust. | Do not merge conflicting verified keys, different ports/backends, or two live sessions. Unknown old tiles need manual removal. |
| IPv6 | No end-to-end support yet. | Discovery validates IPv4 and parses A records only. POSIX resolver forces AF_INET; transport uses IPv4 socket addresses, fixed 16-byte lengths and IPv4 destination formatting. Add coordinated AAAA, scoped addresses, transport/config and native tests; changing only discovery is insufficient. |
| Virtual display sizing | `remote/apple/display.js` requests equal logical/rendered dimensions; `session.js` handles resize requests and authoritative server layout metadata. Video survives geometry changes and requests fresh decoder state. | Live 4K framebuffer reception is documented. Independent live confirmation of logical 1× density remains outstanding; a requested mode does not prove acceptance. |
| Hardware decoding | Linux GStreamer capability selection, Qt viewer and shared WebCodecs paths exist. Linux has live decoding measurements and captured-stream evidence. | macOS and Windows native decoding/hardware capability evidence is still marked unverified in `remote/apple/README.md`. Packaging success is not playback verification. |

Focused checks passed: `test_relay_identity.cjs`,
`test_relay_discovery_names.cjs`, `test_relay_lan_discovery.cjs`,
`test_relay_ws_discovery.cjs`, `test_relay_displays.cjs`,
`test_relay_apple_resolution.cjs`, and `test_relay_apple_resolution_ui.cjs`.
The UI check used `PLAYWRIGHT_MODULE` pointing to the installed Playwright package
and `CHROME=/opt/google/chrome/chrome`; it validates initial monitor sizing,
resize debounce and hidden/crop exclusions, not a live remote Mac.

## Cursor disappearance: cause not established

The reported disappearance affected both Relay and Mesh, including native GTK
titlebars. Restarting both restored visibility. An earlier transparent 1×1
XFixes cursor image is inconclusive unless the pointer is confirmed over an
XWayland window: the pointer may instead have been on a native Wayland surface.

Read-only inspection found no explicit cursor-hiding call or `cursor:none` in
these apps or their shared GTK WebView adapter. Relay's GTK viewer currently
sets a named default cursor when showing a remote; this is a cursor override,
not evidence of the cause, and cannot explain Mesh's native titlebar by itself.
Shared native drawing resize cursors are in `js/nicotine/adapter-gtk.js`; that is
a different drawing adapter from the main WebView windows.

Before changing behavior, reproduce while recording pointer backend/window,
the actual GDK window cursor and inherited cursor, cursor theme/settings, and
the transition that first hides it. Compare GTK titlebar, WebView and another
XWayland application at that moment. Do not recursively override window cursors
or declare restarting a permanent fix.

## Mac Spaces boundary

The existing Objective-C ABI can call AppKit directly; no runtime change is
needed to set supported window collection behavior or observe active-Space
changes. Relay's current Mac adapter has no workspace controller.

Apple's documented [window collection behaviors](https://developer.apple.com/documentation/appkit/nswindow/collectionbehavior-swift.struct)
allow a window to join all Spaces, participate in Spaces, or move to the active
Space when activated. They do not provide a numbered-Space assignment operation.
Full-screen windows can use system-managed full-screen Spaces, but that differs
from assigning ordinary remote windows to numbered desktop workspaces.

Exact Linux-style enumeration, creation and assignment would require a separate
design using user-mediated Mission Control/Accessibility automation or private
WindowServer APIs. The former needs permission and is interaction-dependent;
the latter is unsupported and version-sensitive. Do not represent the public
AppKit window flags as implemented numbered-workspace control.
