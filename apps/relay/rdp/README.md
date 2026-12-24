# Native RDP client

Relay's Linux and Mac clients use installed FreeRDP 3 libraries to connect to Windows
and Ubuntu RDP servers. Select **RDP**, enter the server address (normally port
3389), and supply its configured account and password. `DOMAIN\username` and
ordinary usernames are supported. The initial desktop request matches the
local display resolution. The server decides which desktop/session it exposes.

For a bare email address, both FreeRDP and Native RDP try
`MicrosoftAccount\email`, then `AzureAD\email`, then the original email
(for domain UPN accounts). An explicit `DOMAIN\username`, including either
provider prefix, is used unchanged; local names such as `timkay` are unchanged.
Each alternative requires an explicit credential rejection from the server.
Certificate failures, transport errors, locked/disabled/expired accounts, and
errors after authentication do not advance through account providers. Each
attempt retains the approved certificate and uses a fresh connection. No
username or password is rewritten in saved settings; protocol logs record only
the provider being attempted. This is password authentication, not Entra web
sign-in, and does not bypass a server's authentication policy.

`login.mjs` owns that shared policy. `worker.js` applies it to FreeRDP, and
`javascript/client.mjs` applies it to Native RDP. The bounded fallback and wire
error classifications are covered by `node tests/test_relay_rdp_login.mjs`,
`node tests/test_relay_rdp_retry.cjs`, and
`node tests/test_relay_js_rdp_certificate.mjs`. Linux packaging was checked;
live Microsoft/Entra account logins and macOS execution remain unverified.
Native RDP is available on Windows as well as Linux and macOS. Android and iOS
viewer support remains unavailable.

Auto prefers Native RDP and uses FreeRDP when Native RDP is unavailable.
Explicit implementation selections are preserved.
Both clients request font smoothing in the Windows desktop session. Windows
can disable antialiasing when the client omits this flag, even for apps using
Chromium or WebView2. After reconnecting, an already-running app can retain
its previous font rendering until it is reopened.

Unavailable choices remain visible and disabled. Required
Linux libraries are `libfreerdp3.so.3`, `libfreerdp-client3.so.3`, `libwinpr3.so.3`,
and `libcrypto.so.3`. On Mac, install `brew install freerdp`. Relay loads
`libfreerdp3.dylib`, `libfreerdp-client3.dylib`, and `libwinpr3.dylib` from the
standard Apple Silicon or Intel Homebrew prefix and uses FreeRDP's linked
OpenSSL for certificate fingerprints. No XQuartz or `xfreerdp` process is used.
These libraries are external dependencies and are not bundled. The Windows
Native RDP client uses system SChannel TLS and BCrypt randomness; it does not
require OpenSSL or FreeRDP.

Explicit server logoffs and session takeovers stop automatic reconnection and
explain the failure. FreeRDP retains ErrorInfo before a later socket failure
can replace that reason. Native RDP uses the same error classification.
Specific protocol errors take precedence over generic logoff/transport errors.
A session ended before the first paint is reported as ending during graphics
setup, without suggesting that the user must sign in locally.

FreeRDP replaces `context->settings` during server redirection. Relay reads the
current pointer for each use, including channel loading, desktop dimensions and
input. Caching the original pointer caused GNOME Remote Login to reach its
broker and then lose the graphics channel on handoff. The fix passed a live
Silvy-to-Acer authentication and successive framebuffer-update check (no input).
Connection-stage and server ErrorInfo metadata use the shared application log.

## Implementation and review scope

- `js/nicotine/freerdp/adapter.js` selects Linux/Mac library loading, socket flags,
  errno access and the platform bitmap layout. Linux behavior is preserved.
- `native.js` calls FreeRDP for TLS, NLA authentication, negotiated graphics,
  decoding, software GDI, input, and disconnect. FreeRDP owns the pixel buffer.
- `process.js` launches another instance of the same Relay executable with
  `--rdp-worker`. Two private Unix socket pairs carry configuration/status and
  viewer data. Credentials never appear in worker arguments or temporary files.
- `worker.js` owns the blocking connection and event loop, separately from the
  UI. It closes other inherited descriptors. The parent enforces a 30-second
  connection deadline. On disconnect it signals the worker and resumes the UI.
  Network polling reaps the child and forces its exit if it outlasts a one-second
  grace period. App shutdown reaps remaining workers before reload.
- `rfb.js` adapts the decoded framebuffer to Relay's existing canvas, crop,
  keyboard, and mouse viewer. Internal RFB security is None because the stream
  is private IPC behind Relay's existing authenticated local WebSocket route;
  the network connection uses RDP TLS. The browser receives no RDP password.

Certificates require explicit approval through **Accept new key** on first use
or change. Pins are SHA-256 fingerprints of the DER certificate, bound to the
saved host and port. Unknown certificates are rejected before credentials are
sent. Remembered passwords use Relay's existing per-user `passwords.json`
storage and are bound to the address, connection mode, and account.

FreeRDP negotiates its native codecs; the encoding dropdown therefore shows
**Auto** and is disabled in RDP mode. Local viewer packets are uncompressed RGBA
rectangles, not the upstream RDP encoding. Current rate indicators measure this
decoded local stream, not compressed RDP network bandwidth. Only dirty bounds
are retained outside GDI; there is no second full framebuffer. Full requests
wait for real paint data. Rows are delivered in bounded packets, and desktop
resize announcements precede the resized pixels. Desktop writes are nonblocking,
so FreeRDP keeps decoding while the viewer drains. At most one 256 KiB pixel
packet is retained for partial socket writes. Pending dirty rectangles store
coordinates only; newer rectangles remove completely covered pending bounds.
Partial overlaps remain. Pixels are copied from the current GDI buffer just
before each packet is sent. An update already started on the wire finishes its
declared rectangles in order; subsequent updates remain pending as metadata.
Tests cover backpressure, supersession, partial overlap, and changes received
while an earlier update drains.

Full-width pixel packets use one native memory copy for the contiguous rows.
Partial-width packets read GDI metadata once and copy only the requested rows,
including native stride padding and a desktop shrinking during an older update.
The browser uploads Raw rectangles directly from the receive queue; that view
is used synchronously and never retained across subsequent socket reads.
The hidden native viewer retains its drawable canvas for the next edge entry,
avoiding a blank window while the viewer finishes fitting the desktop.

Run `RUNTIME --fg tools/benchmark_relay_rdp_copy.js` with the local development
runtime to verify pixel/stride handling and compare the previous row-copy loop
with packet copying. The probe creates a synthetic 1920 × 1080 GDI buffer and
never connects to a remote computer. On this Mac, median copy time fell from
4.45 ms to 0.35 ms per frame, and native calls fell from 3,240 to 96. These numbers
measure copying only, not RDP decoding, network transfer or browser presentation.
Linux shares this implementation; the native benchmark still needs a Linux run.

Public LP64 layouts come from FreeRDP's `freerdp.h`, `update.h`, `graphics.h`,
and `gdi/gdi.h`. The `gdiBitmap.hdc` offset is 296 on the tested Linux build
and 288 on Homebrew Mac; the OS adapter owns that ABI difference.
`tests/fixtures/relay_rdp_abi.c` checks the relevant installed public layouts. Input uses FreeRDP's scan-code conversion for modifiers, navigation,
function keys, and US physical keys, with Unicode events for other characters.
Clipboard, audio, device redirection, and RDP multi-monitor negotiation are not
implemented by this client.

## Development validation

```sh
node tests/test_relay_rdp.cjs
python3 tests/test_relay_rdp_tls.py
python3 tests/test_relay_rdp_native.py
python3 tests/test_relay_rdp_native.py --live-local
python3 tests/test_relay_rdp_native.py --live-local --packaged-worker
PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay_rdp_dialog.cjs
```

The opt-in live test reads existing local GNOME RDP credentials into memory,
connects over loopback, independently verifies the served TLS fingerprint,
exercises certificate rejection/approval, and checks a complete 1280 × 720
framebuffer through the real parent transport and spawned worker. It sends no
keyboard or mouse input and changes no sharing settings. FreeRDP 3.32.0 on Linux
passed this check. Fragmentation, current-pixel dirty updates, resizing, Windows
key/right-button translation, dependency availability, password validation, and
error presentation have dedicated tests. Mac FreeRDP 3.32.2 passed native library/settings/error cleanup, the actual
spawned-worker/private-socket path, and loopback TLS certificate fingerprint
rejection. A live Windows login from Mac remains unverified. Linux and Windows
native regressions have not been run on this Mac.

The RDP viewer presents interactive Raw updates of up to 4 MiB in one JavaScript
turn after all their rectangles have arrived. It uses the existing wire buffer,
with no second framebuffer or presentation timer, and keeps requesting one
update ahead. Larger initial/full-desktop transfers remain incremental to avoid
long UI tasks. VNC/Apple presentation is unchanged. Fragmentation tests verify
that the first rectangle is not drawn before the rest of a small update arrives.

### Windows keys, wheel and cursor

Virtual keys with no normal scan code are retried using WinPR's extended-key
flag (0x100). This supplies the E0 scan codes for left/right Windows keys,
navigation, and right-side Control/Alt. Passing scan code zero previously
prevented these keys from reaching Windows. The installed WinPR converter was
checked for Windows keys, navigation and right modifiers. RDP wheel translation
uses 120 browser pixels per notch; VNC retains the user-selected Mac boost of
0.625 pixels per notch. Line/page wheel units and fractional remainders still
use the shared wheel implementation.

FreeRDP pointer Color/New/Large/Cached/System updates are now decoded through
its installed pointer-image conversion routine and sent as small RGBA cursor
images over the private control pipe. The viewer applies them as its local CSS
cursor, preserving the server hotspot. Shape caches are limited to 256 entries
and images to 128 by 128 pixels. RDP transmits these separately from desktop
pixels; this is a local pointer with the server's shape, not a server-baked
cursor or a latency indicator. Apple cursor-in-video behavior is unchanged.

Facade tests cover extended-key fallback and one RDP wheel notch per 120-pixel
event. Packaged-worker authentication and desktop delivery passed against local
GNOME RDP with no input sent. Windows interactive confirmation is pending;
the native Windows client remains deferred.

### Shared text clipboard

`clipboard.js` implements the installed FreeRDP 3 `cliprdr` client interface.
Relay advertises only `CF_UNICODETEXT`, translates Windows UTF-16LE/CRLF text
to the private viewer's UTF-8/LF text, and supports copying in both directions.
Images, HTML and files are not redirected. No clipboard contents are logged.
UTF-8 text is limited to 1 MiB minus 64 bytes; the native UTF-16 transfer is
limited to twice that bound plus its terminator. Text whose Windows newline
expansion exceeds the native bound is rejected rather than truncated.

Clipboard callbacks require FreeRDP's `ThreadingFlags` setting with
`THREADING_FLAGS_DISABLE_THREADS`. `AsyncChannels=false` alone does not keep
the cliprdr callbacks on the JavaScript owner thread. Older installations
without that setting retain RDP viewing/input with clipboard disabled.
The app-owned worker owns this setting; no native runtime changes are needed.
See the upstream [client interface](https://github.com/FreeRDP/FreeRDP/blob/3.32.1/include/freerdp/client/cliprdr.h)
and [channel dispatcher](https://github.com/FreeRDP/FreeRDP/blob/3.32.1/channels/client/addin.c).

The private RFB facade deliberately uses UTF-8 cut text in both directions.
Standard VNC clipboard encoding is separate. Outbound clipboard messages wait
until a complete framebuffer update has drained; they cannot be inserted
between its rectangles. Backpressure retains only the newest clipboard text.
New remote owners invalidate in-flight responses, and a newer local copy wins
over a delayed response from the previous remote owner.

Run `node tests/test_relay_rdp.cjs` for fragmented browser/facade round trips,
Unicode text, empty text, backpressure and framebuffer serialization.
Run `build/linux/nicotine --fg tests/relay_rdp_clipboard.js` for real
native function-pointer/callback ABI checks against synthetic channel memory,
including capabilities, formats, size limits and ownership races.
`python3 tests/test_relay_rdp_native.py` checks installed FreeRDP configuration
and connection/error cleanup. These checks do not access the user's clipboard
or establish a live clipboard-sharing session. Live Windows clipboard exchange
still needs confirmation; the synthetic ABI checks are not that confirmation.

On Mac, `python3 tests/test_relay_rdp_native.py` defaults to the existing marked
`.cache/development-macos/nicotine`; `NICOTINE_RUNTIME` overrides that path.
The default check uses only loopback refusal and dummy credentials. The TLS
check uses a temporary self-signed certificate and a loopback test server; it
sends no user credentials. Check the Homebrew public ABI without rebuilding the
runtime:

```sh
clang -std=c11 -Wno-deprecated-declarations -I/opt/homebrew/opt/freerdp/include/freerdp3 -I/opt/homebrew/opt/freerdp/include/winpr3 tests/fixtures/relay_rdp_abi.c -o .cache/relay-rdp-abi
.cache/relay-rdp-abi
```

## Experimental JavaScript implementation

Mac Relay 0.1.374 adds an explicit **JavaScript (experimental)** selection in
its RDP connection dialog. FreeRDP remains the default. The prototype uses
asynchronous native TLS, JavaScript authentication/protocol/bitmap decoding,
and Relay's existing canvas bridge without a worker. It currently requires an
already-approved certificate, requests 1280 × 720, and lacks clipboard and
advanced codecs. See [implementation and validation](javascript/README.md).

### Hidden remote video

Relay forwards viewer visibility over the existing private worker control socket.
The FreeRDP worker calls the public
[`gdi_send_suppress_output(rdpGdi*, BOOL)`](https://github.com/FreeRDP/FreeRDP/blob/3.32.1/include/freerdp/gdi/gdi.h)
API to stop server graphics output while hidden, and sends the inverse request
when visible again. FreeRDP channel and transport polling continue throughout;
this does not disconnect the session or suspend audio. Visibility commands are
bounded and coalesced, including when the worker has not connected yet.

`node tests/test_relay_rdp_visibility.cjs` checks the suppression argument, initial
hidden state, fragmented command parsing, input validation, bounded command
queues, and continued native polling. Linux/macOS use this shared FreeRDP path;
server-side suppression effectiveness and macOS execution require live validation.
