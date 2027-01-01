# Relay remote desktop components

Relay 0.1.146 fixes Windows Super-drag input. The Windows key mapping remains
Super_L/Super_R. Before forwarding a Windows viewer's mouse press, the browser
asks the host to drain queued native keys; pointer events wait for that reply,
with consecutive motion events coalesced and a bounded queue. This lets a
pending Super press reach the remote before the mouse button. Hyper selection
still consumes its chord locally. Focus loss, capture release and leaving the
viewer discard deferred input.

All browser viewers (dedicated, embedded, and crop) map DOM left/middle/right
buttons to RFB masks 1/2/4. Previously middle and right were reversed, so an
Omarchy Super-right drag arrived as Super-middle. This shared mapping applies
to every supported OS.

Windows validation: `python -m unittest tests.test_relay_pointer_windows`
uses real WebView2 and the production native input-drain handler, with synthetic
pointer events and queued Windows key mappings. It checks Super before left,
right and middle presses, button/key release, and local-only Hyper cropping.
`node tests/test_relay_crops.cjs` also passes. No input is injected into the
user's desktop or remote host. Physical Windows-key capture and live Omarchy
move/resize still need user confirmation; macOS/Linux were not executed.

The browser page owns RFB parsing, desktop drawing and screen layout. It retains
the native framebuffer, shrinking only its displayed size when needed to fit
the local viewport. Mouse coordinates map through the displayed canvas bounds.
Native transport adapters open user-selected TCP connections, local mDNS
discovery sockets, and Nicotine's loopback-only WebSocket listener. No remote
code is loaded or evaluated.

`displays.js` is shared readable JavaScript loaded by the native connection owner
and browser pages. It validates VNC screen rectangles, derives display tiles from
saved endpoints, and keeps server pixel coordinates separate from tile positions.
`rfb.js` requests and parses ExtendedDesktopSize when this component is available.
`config.js` persists per-screen placement, visibility, availability and scaling.
The native host keeps credentials and transport keyed by endpoint, while navigation
and previews use display tile IDs. `viewer.js` clips the existing full framebuffer
canvas to the selected screen; its unchanged full-canvas input mapping includes
the screen offset. Each connection keeps one decoder and native viewer. Switching
between its screens reuses that viewer. The 192 × 108 preview canvas is reused to
sample each screen; the combined framebuffer is not copied into per-screen buffers.
The Linux build is deployed. Native macOS/Windows validation is deferred.

Linux optionally hosts an Apple H.264 viewer in installed Qt WebEngine, selected
through the existing `WebViewWindow` adapter model. `window-channel.js` supplies
its bounded, capability-bound loopback control channel; video and remote input
keep their existing binary sockets. The Qt choice appears first in the menu,
disabled with a reason until its launcher/modules are confirmed. Auto skips
disabled choices; an implementation failure uses the existing fallback sequence.
The layout UI remains in GTK/WebKit. The tile protocol tooltip retains the
selected implementation description, matching the dropdown.

`discovery.js` reports service hostnames and IPv4 addresses separately and
discards expired/withdrawn A records. `desktop.js` queries saved `.local` names
and advertised services at startup, every 30 seconds, and after focus/network
recovery; Connect also queries its `.local` name. The JavaScript native transport
reports the numeric address from each existing OS resolution before TCP connect,
without another lookup. The UI prefers that connection destination over mDNS,
keeps names as named connection targets, and stores a bounded `lastAddress`
record (host, address, timestamp) in each saved computer. It shows the cached IP
when offline and its last-resolution time on hover. Other DNS names refresh on
connection, and transport/discovery remain IPv4-only.

`keyboard.js` shares RFB key mapping and matching key-down/key-up identities
between both viewers. It covers Windows/Super (Command on Mac), left/right
modifiers, navigation, function, lock and available media keys, and suppresses
browser shortcut defaults during remote viewing. Losing focus or leaving a
remote releases its held keys. `window.js` coordinates Nicotine's native capture
with each OS adapter and batches at most 256 pending native input events for the next
20 ms host poll. Native Ctrl+Shift+Escape or an overflowing queue returns locally;
typed key values are not written to protocol logs or saved state. Linux input grabs,
Windows focused-window hooks and macOS AppKit key equivalents are app-owned.
GTK forwards right-button transitions before WebKit default handling, in the
same ordered queue as keys. The user confirmed Super+right-drag on Pinky with
Relay 0.1.120. Right-button diagnostics report native modifier flags and whether
Super is held in outgoing RFB state. Windows/macOS capture remains unverified;
OS-reserved shortcuts can remain local.

`preview.js` samples the existing decoded canvas at most once every ten
seconds, after a painted frame. It keeps one additional 192 × 108 canvas,
preserves the source aspect ratio with letterboxing, and publishes only changed
JPEGs bounded to 16,000 data-URL characters. Capture failures leave the last
preview intact and do not stop input or rendering. Closing the connection stops
sampling. It requests no extra framebuffer updates or remote connections.
The layout skips identical images and decodes each replacement before drawing
onto a persistent tile-sized canvas. The existing pixels remain visible during
decode; no CSS background replacement, canvas resize or intermediate clear is
needed. Late decode results for superseded images or removed tiles are ignored.

Nicotine's remote viewer passes thumbnails through its native script bridge to
the layout window. Relay validates and persists thumbnails in `previews.json`,
retains them after disconnect, restores them on launch, and prunes them
when a computer is removed. No desktop
capture API, permission or new native dependency is needed on any OS.

The connection dialog remembers encoding preferences per computer and mode.
Edge and windowed display preferences are independent. Relay saves both per
protocol in `computers.json`. Edge `displayScales` uses 0 for Local, 1 and 2
for explicit Native reductions and -1 for Fit. Local requests the monitor's
backing size divided by the selected factor where supported. A smaller desktop expands proportionally to the
first screen boundary. Larger images follow the Native reduction rules in
[SPEC.md](../SPEC.md). Fit always scales the existing image to fit.

Windowed `windowDisplayModes` defaults to Local. The request excludes the
toolbar. Hold Local or use the connection dialog to set `localFactors` per
backend. The five divisors range from 2× to 1× in 0.25 steps. An absent
factor follows the display scale for RDP and uses 1× for Apple. Fit and
Native ignore this setting. Native RDP needs the server's Display Control channel.
When Local is unavailable or times out, Relay indicates Fit and keeps the
Local preference for reconnect. Maximizing fits the picture inside the system
work area. Pixel crops and mobile zoom and pan are independent.

Run `tests/relay_edge_sizing.js` with the desktop development runtime to check
landscape and portrait placement and pointer mapping. On macOS,
`build/macos/nicotine tests/relay_window_macos.js --fg` reports native window
button and restore checks in the terminal using an isolated local page.
On a test desktop, run `tests/relay_window_maximize.js` with the Linux or
Windows development runtime to check system maximize, Fit and restore.

RDP offers **Auto**, **Native RDP** and **FreeRDP** on Linux, macOS and
Windows. Auto prefers Native RDP and falls back to installed FreeRDP if
Native RDP is unavailable. An explicit FreeRDP selection stays on FreeRDP.
Unavailable choices remain visible and disabled.

For a fixed 4K desktop, **Fit** keeps the entire desktop visible. If the
server supports resizing, windowed **Local** lets the remote draw a smaller
desktop with larger text. On a Retina display, a 1000 × 700 point window
with a 40 point toolbar requests a 1000 × 660 RDP desktop. See the
[Mac release checks](../../../docs/RELAY-RDP-VALIDATION.md#relay-01615-on-macos)
for the difference between GNOME Desktop Sharing and Remote Login.

Apple Auto tries the listed H.264 implementations, then Zlib, then HEVC.
Repeated H.264 entries have hover descriptions identifying their decoder.
An explicit selection becomes the first attempt; failures try the remaining
listed implementations without cycling. A fresh Connect resets those failures.
Linux lists installed GStreamer factories, excluding system-disabled experimental
factories. Each remote WebView receives its selected factory ranks at startup;
launches are serialized until the child loads, then the parent's environment is
restored. Existing viewers retain their decoder. macOS/Windows expose WebCodecs
hardware/software preferences, which are hints rather than proof of a particular
engine. Native execution on those platforms is deferred. Ordinary VNC Auto
prefers ZRLE, Hextile and Raw. An encoding change automatically replaces an active connection using
its in-memory credentials and closes the dialog. An existing automatic retry
is restarted with the new choice and also closes the dialog; a disconnected
computer only saves the choice and keeps it open. Port and
encoding controls have hover titles and accessible names without extra visible
labels; the dialog width is unchanged. VNC's server may use mandatory Raw
fallback even when a compressed encoding is explicitly selected.

Nicotine's QuickJS-owned bridge lives in
[`js/nicotine/websocket/`](../../../js/nicotine/websocket/README.md), with its
server, framing, native handshake primitives, socket operations and OS socket
notifications. Relay's `connections/websocket.js` supplies destination, media
and diagnostic callbacks; `media-socket.js` retains Apple-specific UDP setup. It binds an OS-assigned port on `127.0.0.1`. Each
viewer receives a random 256-bit URL token for one saved destination. Requests
must match that token, local Host header, and the local viewer Origin (or the
opaque origin used by WebView2's in-memory document). Closing the viewer revokes
the route. The browser cannot supply a different destination in its request.

Binary WebSocket messages carry the VNC bytes in each direction. Small text
messages acknowledge accepted byte counts locally and are never forwarded to
VNC. Outstanding browser data is bounded to about 4 MiB; reads pause while the
viewer asynchronously decodes a compressed rectangle. Partial native writes
retain their buffers and offsets. Server frame headers occupy space reserved
before each socket read, avoiding a payload copy for WebSocket framing.
Incoming client frames support masking, fragmentation and control messages,
with bounded headers/messages. This reusable transport serves private app-authorized endpoints rather than
a public WebSocket service or an arbitrary-destination proxy.

Linux uses GLib descriptor sources; macOS uses CFFileDescriptor run-loop
sources; Windows uses WSAAsyncSelect on an app-owned message window. Callbacks
run on the GUI thread and drain bounded batches, then rearm. The periodic UI
poll remains as housekeeping, rather than the sole receive trigger. No native
worker calls into QuickJS from another thread.

The dedicated viewer uses a loopback HTTP base URL for its local HTML and opens
the corresponding binary WebSocket. It still uses the native script bridge for
small window commands, saved credentials and diagnostics.

The optional [Apple connection mode](apple/README.md) runs its account handshake
and encrypted record layer in the same dedicated viewer. It reuses the RFB
canvas/input code and binary transport, requesting a 3840 × 2160 virtual display
at 1×. Acknowledgements count consumed wire bytes while encrypted records are
decoded; the ordinary VNC parser continues to acknowledge received VNC bytes.
Account authentication and the server-granted display still need live confirmation.
The Windows Apple viewer uses a private, uncached HTTP page route on the same
loopback listener to make Web Crypto available; that page contains app source,
and account credentials still arrive through the native message bridge.

ZRLE tiles decode directly into a single rectangle image, uploaded to the canvas
when complete. This avoids allocating temporary tile images and copying every
tile row into another buffer.

Protocol/API references: [RFC 6455](https://datatracker.ietf.org/doc/html/rfc6455),
[GLib checksum](https://docs.gtk.org/glib/func.compute_checksum_for_data.html),
[Windows BCryptHash](https://learn.microsoft.com/en-us/windows/win32/api/bcrypt/nf-bcrypt-bcrypthash),
[WSAAsyncSelect](https://learn.microsoft.com/en-us/windows/win32/api/winsock2/nf-winsock2-wsaasyncselect).

des.js is derived from noVNC v1.6.0 core/crypto/des.js, retaining its complete
copyright/license notice. The only changes remove ES module exports for local
page embedding and expose DESECBCipher as window.RelayDES. Upstream source:
https://github.com/novnc/noVNC/blob/v1.6.0/core/crypto/des.js

Traditional VNC authentication does not encrypt the desktop or input stream.
Passwords may be remembered separately from saved computer layouts; see the
app README for storage details.

`protocol-log.js` appends only new, allowlisted summaries on the networking
thread. At 128 KB it rotates to `vnc-protocol.log.previous`, retaining at most
two bounded files. New files are private; logging errors do not stop a connection.
No keystrokes, credentials or desktop pixels enter these ordinary logs.

### WayVNC encrypted transport

`vnc-auth/` wraps the standard RFB client for RSA-AES security types 5 and 129.
It decrypts authenticated records before delivering plaintext to the unchanged
framebuffer parser. Empty feeds from asynchronous ZRLE completion resume that
parser directly instead of entering encrypted ingress. Server keys are remembered
per endpoint, and replacements require the explicit Accept new key action.
Credential requirements and connection failures are reflected in the connection
dialog. See [security implementation](vnc-auth/README.md).

## Sent-key overlay

Remote WebViews display the six most recent submitted RFB key events at the
upper left, beside the application menu. `key-overlay.js` decodes keysyms into
readable letters, Unicode, navigation/function keys and modifier combinations;
unknown values remain visible as hex. Down/up arrows distinguish presses and
releases. `Super` names the Windows key. Apple sessions show an additional Mac
interpretation, such as `Super+v → Mac ⌘V` or `Ctrl+Shift+c → Mac ⌃⇧C`. The display observes `RFB.key()` after packet submission, including
native capture, crop-forwarded keys, repeats and automatic key releases. It does
not establish that the remote application handled a shortcut.

The overlay accepts no input, retains only six rows in page memory, and closes
with the remote connection. Key text is not written to diagnostics or storage.
The shared browser implementation is packaged for JavaScript on Linux, Windows,
and macOS. Linux browser tests verify packet values and lifecycle; native macOS
and Windows execution has not been validated for this change.

## Edge re-entry after a remote switch

Newly entered remote views do not activate another edge until actual pointer
motion reaches the image interior, at least six CSS pixels clear of its edges.
Then a fresh edge crossing can switch again. Native window remapping alone
cannot cause a second jump. The shared viewer and in-page fallback apply this
rule on every client OS; the local pointer is never warped for this purpose.

## Cropped desktop transitions (0.1.252)

Each connection keeps one saved crop in the existing decoder window. A new
selection replaces that connection's old crop. The crop opens at the selected
position and display scale. Edge entry temporarily returns the same viewer to
the complete desktop; returning locally restores its crop and latest content
size. The crop's menu and close button return to the local desktop.

Every restoration waits for the requested content dimensions before treating
browser resize messages as user resizing. Desktop-sized messages and native
geometry reports during that transition must not enlarge or persist the crop.
Qt keeps one native X11 window handle throughout switching, changes stacking
through X11, and excludes its 40-pixel titlebar from saved content dimensions.
Crop exit does not queue a browser-side frame assignment that could overwrite
the native desktop slide. This also avoids a mismatched viewport leaving mouse
input paused while desktop entry waits for the full monitor rectangle.

Validation: `node tests/test_relay_crop_sizing.cjs` covers four scales, native
minimum sizes, Windows DPI, four return cycles after resizing, and stable Qt
window ownership. `tests/test_relay_crop_viewer.cjs` checks browser crop input;
`tests/test_relay_remote_edge_entry.cjs` checks deliberate edge re-entry.
A native Linux Qt fixture returned to 320 × 240 content after two desktop round
trips. The user reported improvement with the deployed 0.1.252 build. macOS and
Windows adapters were reviewed and updated; native execution is untested.

Relay 0.1.255 also shows left, middle and right mouse-button transitions in the
sent-input overlay. Each line reports the queued remote button and coordinates;
it is not an acknowledgement from the remote OS. Motion and wheel pulses do not
fill the six-line history. Browser tests check the displayed transitions against
the actual submitted RFB packets. The shared path covers desktop/viewer/crop input;
native Windows/macOS behavior remains untested for this change.

## Apple media after display sleep (0.1.505)

Hidden viewers continue receiving and authenticating media and sending protocol
feedback, but skip video decoding. Returning requests an independent picture.
Mac control framebuffer requests continue while hidden; Android's advertised
sender-pause extension remains separate.

When a Mac virtual display sleeps, Screen Sharing can release its encoder while
leaving the authenticated TCP connection open. Its next endpoint announcement
uses encoding `0x3f2`, with two big-endian 16-bit header fields: kind 1, version 1.
The kind-2 negotiation answer uses the same encoding and must not trigger another
offer. Relay answers a replacement endpoint announcement by replacing only the
media session, preserving authentication and the desktop connection. The first
announcement and duplicates during negotiation do not restart active setup.

Validation: captured public endpoint/answer headers in
`tests/test_relay_apple_media_announcement.cjs`; visibility and media lifecycle
checks in `test_relay_apple_visibility.cjs` and `test_relay_apple_media_resize.cjs`.
A live Linux Qt connection to Silvy remained authenticated through a 70-second
hidden interval. Decoding stayed paused, then resumed within approximately
800 ms of visibility/input returning; 70 pictures were displayed within four
seconds. This is a bounded test, not an overnight stability claim. Native
macOS/Windows viewer execution has not been tested for this shared-code change.
Temporary local inspection ports and JavaScript inspection hooks were removed.

## Shared windowed-remote chrome (0.1.508)

Windowed remotes use the same HTML app bar and styled-window gestures as the
Relay layout window. They show Native/Fit, minimize, maximize and close, with
no hamburger. The bar is 40 CSS pixels; all adapters exclude it from remote
content dimensions. Qt retains native edge gestures and hosts the shared HTML
bar instead of drawing a second toolbar. Fullscreen remotes have no chrome;
existing crop-window controls remain separate. macOS uses the framework's
AppKit controls on the left. Close retains the existing minimize behavior.

Both initial presentation and later detached-tile updates must enable the same
bar: disagreeing about its height causes repeated resize corrections. Hidden
WebViews report styled-window regions only once their viewport is nonzero.
A rejected zero-size UI report must not be mistaken for a remote protocol error.

Validation: Native/Fit geometry and browser checks, shared styled-window tests,
and inspection of the live Linux GTK toolbar. Qt connections resumed after the
zero-viewport fix. macOS and Windows adapters were updated but not run locally.

Relay 0.1.510 includes the shared window bar, free Fit resizing, width-preserving
Native selection, and Linux Native RDP availability. Built in place at
`build/linux/relay`. Linux Native RDP was exercised against Bluey;
the existing FreeRDP selection and Auto preference remain unchanged. See
[Native RDP validation](../rdp/javascript/README.md) and
[shared secure randomness](../../../js/secure-random/README.md).
