# Native RDP client

Relay offers **Native RDP** on Linux, macOS and Windows beside **Auto** and **FreeRDP**.
Auto prefers Native RDP, otherwise installed FreeRDP. Selecting Native RDP uses
Nicotine JavaScript with the existing asynchronous TCP/TLS adapters and shared
OS randomness; no FreeRDP library or worker is involved. Linux uses installed
OpenSSL 3 for TLS; macOS and Windows use their system TLS implementations.

## Current behavior

The client uses asynchronous TCP/TLS, pinned certificates, NTLMv2 and CredSSP
v6, MCS/GCC channel setup, session activation, and RGB565 bitmap updates.
Both slow-path and fast-path framing are parsed; Bluey only delivered graphics
in the live tests after fast-path output was enabled. Bitmap compression uses
interleaved RLE. Primary drawing orders and bulk compression are not advertised and are rejected
if received. Fast-path fragments are reassembled within the negotiated 64 KiB limit.

Native RDP allows 15 seconds for connection setup through desktop activation.
The first activation starts a fresh 15-second wait for a bitmap or AVC image.
If the client is assembling a fragmented graphics message and the received
byte count has increased since the last deadline, it waits another 15 seconds.
This allows up to 60 seconds for a large first image. Resize messages,
audio and other channels cannot extend the wait. Timeout messages identify
the pending step. The local viewer has a separate 30-second handshake timer
that switches to 120 seconds for the initial transfer at desktop setup.

The first desktop request uses the local monitor size, bounded to 4096 pixels
per dimension. Fit changes the desktop resolution over DisplayControl. Compressed bitmap updates cross the
private local RFB bridge unchanged, using encoding 0x524450. The WebView runs
`bitmap-codec.js` and paints decoded rectangles directly into its canvas, allowing
JavaScriptCore to JIT the decoder. TLS and authentication remain in the host;
the compressed graphics bridge carries no credentials. The codec is shared with command-line probes
through `bitmap.mjs`, without maintaining a second decoder.

The host keeps no decoded framebuffer in this path. Compressed updates retain
wire order, respect local WebSocket backpressure, and have an 8 MiB queue limit;
exceeding the limit fails explicitly instead of silently dropping desktop deltas.
Only the experimental RDP viewer accepts the private encoding. FreeRDP and VNC
retain their existing paths. Native Mac polling continues while the main layout
WebView is hidden. Socket and timer ownership ends when the viewer closes.
No separate worker process is created.

### GNOME graphics negotiation

The initial connection retains the Windows bitmap path. A server that rejects
graphics activation can cause one reconnect advertising MS-RDPEGFX v8: this is
limited to a UNIX server's activation rejection, or a server that licenses the
session then sends Deactivate All before supplying Demand Active. Explicit
authentication, certificate and logoff failures never trigger graphics fallback.

After completed activation and confirmed H.264 negotiation, a first-image
timeout can trigger one fresh connection offering only Progressive on GFX.
The retry retains the endpoint and certificate pin. It is disabled for
redirected sessions, partial channel messages, extended transfers and sessions
that have delivered pixels. The first timeout snapshot remains in the basic log.

`dynamic-channels.mjs` multiplexes DisplayControl and Graphics on `drdynvc`.
`graphics-pipeline.mjs` handles GNOME's surface creation, output mapping, reset,
solid fill, frame acknowledgement and full-quality Progressive tile-simple
updates. `zgfx.mjs` handles the channel's persistent compression history;
`progressive-codec.js` implements RLGR1, inverse quantization, wavelets and color
conversion. This is a GNOME-compatible graphics subset, not a complete general
MS-RDPEGFX implementation: cached surface copies, progressive refinements and
AVC are unsupported and fail explicitly if received.

Progressive updates cross the local viewer bridge unchanged using private RFB
encoding `0x524447`. The rectangle header carries the mapped surface coordinates;
the WebView JIT runs `progressive-codec.js` and paints the decoded tiles. The
host and offline probes import that same codec through `progressive.mjs`, so
there is one decoder implementation. Both legacy compressed bitmaps and
Progressive use the ordered 8 MiB compressed queue and retain resize ordering.
Solid fills use Raw rectangles, bounded to 64 MiB of decoded queued data. No
second host framebuffer is allocated. ZGFX decompression and GFX frame
acknowledgements remain in the host. Interactive performance has not yet been
compared with FreeRDP.

The Progressive decoder reconstructs even samples and interpolates their
neighbors in one traversal, using the same signed 16-bit intermediate
rounding for both passes. One scratch plane serves the entire update.
Complete tiles own their output pixels directly. Partially damaged tiles
copy only the intersecting rows to avoid overwriting unchanged pixels.

For a local decoder benchmark, run the development runtime with
`tests/relay-rdp-video-gtk/progressive.js --fg`. Foreground mode prints
the JSON report. Each batch decodes 500 synthetic tiles in the platform
WebView. Compare the five timed batches after warmup with the same fixture
and engine. The checksum should be 82458. This excludes capture, network
and canvas painting. The advertised graphics capabilities alone cannot
identify the active codec. Look for Progressive in the viewer's actual
encoding report before attributing a session improvement to this path.

The synthetic Progressive fixtures match installed FreeRDP decoding within one
color value (SIMD rounding). They contain no captured desktop data. Offline
checks cover GFX negotiation, surface coordinates, frame acknowledgement,
channel fragmentation, the bounded activation retry and viewer resize ordering:

```
node --experimental-default-type=module tests/test_relay_js_rdp_progressive.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_graphics_pipeline.mjs
node tests/test_relay_js_rdp_zgfx.mjs --freerdp
node --experimental-default-type=module tests/test_relay_js_rdp_session.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_audio.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_viewer.mjs
```

Keyboard, remote cursor shapes, pointer events, and desktop reactivation/resizing
and bidirectional Unicode text clipboard are implemented. Outgoing bitmap clipboard is supported. Incoming images, files,
advanced graphics codecs and full keyboard-layout parity remain unfinished.

Auto prefers this JavaScript client; explicit FreeRDP selections remain unchanged.
The connection dialog probes the certificate without
credentials using the available implementation. Users must explicitly approve a
new or changed fingerprint for the exact host and port; the JavaScript client
checks that pin before sending authentication. It does not disable NLA, silently
accept a changed certificate, or fall back to legacy CredSSP. Credentials remain
in memory and are not placed in argv, temporary files, logs, or graphics packets.
The JavaScript implementation remains experimental.

## Remote audio

**Play audio** enables output for Native RDP, including Auto when it chooses
Native RDP. Changing it reconnects the session. Playback starts automatically.
If the browser blocks autoplay, ordinary viewer input retries playback and
still reaches the desktop. This setting only controls output. FreeRDP is
unchanged.

**Show audio buffer size** displays queued milliseconds, the scheduling target
and whether Relay scheduled non-silent samples in the past half second.
**signal** measures the stream before the local output device and its volume
controls. **Audio paused** indicates a blocked or interrupted audio context.

`audio.mjs` negotiates MS-RDPEA on the static `rdpsnd` channel or on
`AUDIO_PLAYBACK_DVC`. It accepts signed 16-bit PCM at 22.05, 24, 44.1 or
48 kHz, mono or stereo. A server offering only compressed formats cannot
play audio. Training and wave confirmations use the same channel. The
private viewer socket delivers PCM to Web Audio independently of painting.
After a stall, the player holds its recovery target for two seconds to avoid
draining the queue between similar bursts. The queue stays bounded at 250 ms.
Two-millisecond ramps soften exposed edges. Blocks that arrive in time join
at full volume. The viewer suspends the device clock after queued sound
finishes and resumes it on the next block. See [the muted playback probe](../../../../tests/relay-rdp-video-gtk/README.md#remote-audio-probe).

## TLS burst regression

Run `python3 tests/test_relay_rdp_tls_burst.py build/linux/nicotine-dev`
from the checkout, substituting the platform's development console runtime.
The fixture uses the test certificate on loopback. It exercises X.224,
the TLS upgrade and 16 MiB of sequenced TPKTs with 128 through 16384 byte
records. It ends before authentication and needs no real desktop.
The TLS reader pauses TCP when its per-turn batch fills so that small
records do not overflow the encrypted input buffer. Connection failures
include the RDP stage in the log's `transport` field.

## Clipboard and session errors

`clipboard.mjs` implements bidirectional MS-RDPECLIP CF_UNICODETEXT and outgoing CF_DIB over the bounded
`virtual-channel.mjs` reassembler. `session.mjs` requests both `drdynvc` and
`cliprdr`, retaining dynamic desktop resizing while sharing clipboard data. Only the foreground viewer advertises a copied bitmap.
Pixels are converted on request to opaque 32-bit DIB (32 MiB pixel limit).
Clipboard fragments pause when TLS is full and resume in order on drain.
Clipboard responses are serialized across ownership changes; stale replies
cannot replace a newer copy. Clipboard packets never interrupt a partially
written graphics packet. The existing active-viewer clipboard coordinator
controls sharing; no clipboard contents are logged.

ErrorInfo session takeover and explicit logoff stop automatic reconnection
with an explanation. Socket failures without such a server reason retain the
normal retry behavior. Auto retains the actual selected implementation through
layout refreshes while leaving the saved Auto preference unchanged.

Pinky's original Linux-to-Bluey text round trip was recorded on November 11.
This reconciliation passes offline protocol/channel/clipboard tests; Windows
and macOS native execution of this merged revision has not been validated.
Run `/usr/bin/node --experimental-default-type=module
 tests/test_relay_js_rdp_clipboard.mjs` and the session/display/pointer suites.

## Source ownership

- `client.mjs`: asynchronous connection lifecycle with injected transports,
  cryptography and timers; reusable by the probe and app adapter.
- `negotiation.mjs`, `credssp.mjs`, `ntlm.mjs`, `authentication.mjs`: transport
  negotiation, bounded DER, NTLMv2 integrity/sealing and TLS channel binding.
- `session.mjs`, `capabilities.mjs`: RDP session, virtual-channel setup and input packets.
- `display-control.mjs`: bounded drdynvc reassembly and DisplayControl negotiation/layout requests.
- `graphics-transport.mjs`, `bitmap-codec.js`, `bitmap.mjs`: bounded packet framing and bitmap
  decoding into top-down RGBA. No DOM, Node or native dependencies.
- `viewer.mjs`: Relay's existing input facade plus an ordered compressed-update
  queue for the WebView. The decoded framebuffer mode remains for offline probes.
  The FreeRDP facade is unchanged.
- `transport.js`: explicit platform selection. `desktop.js` uses
  shared Node-compatible TCP/TLS, shared hashes, and the OS secure-random component. It connects only to the selected saved endpoint.

Microsoft's protocol specifications were the main implementation references.
FreeRDP source was also consulted to check protocol fields and activation.
This work is not represented as a clean-room implementation. A complete
provenance and notice audit has not been performed.

## Repeatable verification

To check a Mac's existing SSH forward without signing in, run the following
from the checkout. The probe stops when the server presents its certificate.
It reports elapsed milliseconds, sends no credentials and saves no trust
decision. Use the forwarded port on the viewer, or the sharing port when
testing directly on the server. On Linux use `build/linux/nicotine-dev`.

```
echo '{"host":"localhost","port":13390,"certificateProbe":true}' | build/macos/nicotine tools/probe_relay_native_rdp.js --fg --stdin
```

The actual-runtime live probe uses Nicotine's TCP/TLS and the same cryptography
as the app, without rebuilding Relay or opening a viewer. It reads one saved,
certificate-approved connection, opens its desktop, receives graphics, then
disconnects two seconds after the first update. It sends no keyboard, pointer,
or clipboard contents and records only protocol stages and graphics-update counts. It
does open a real session and can displace another viewer of that account.

```
build/macos/nicotine tools/probe_relay_native_rdp.js --fg --saved "$HOME/Library/Application Support/nicotine/relay" --id CONNECTION_ID --width 1280 --height 720
build/linux/nicotine-dev tools/probe_relay_native_rdp.js --fg --saved "$HOME/.config/nicotine/relay" --id CONNECTION_ID --width 3840 --height 2160 --encoded
```

`--fg` is diagnostic: it keeps metadata output attached to the invoking terminal
instead of the normal GUI detachment. It is not an app launch requirement.
Default mode decodes updates inside the runtime to check the shared codec;
`--encoded` follows the production host path and counts compressed payloads
without the host decoding them. It does not verify WebView painting. `--stdin`
instead of `--saved` accepts the same bounded connection JSON as the Node probe
over a pipe; credentials must never be supplied as arguments or written to
temporary files. The helper does not edit saved settings, install software,
accept a changed certificate or emit screen pixels. Windows can use `--saved`;
the stdin path is supported on Linux/macOS.

On 2026-11-19, the unchanged development runtimes on Silvy (macOS) and Acer
(Linux) passed this probe against Acer's GNOME RDP server: 1280 × 720 with
host decoding, then 3840 × 2160 with encoded forwarding. All four completed
the graphics negotiation retry, certificate-bound RDSTLS handoff and desktop
graphics. The 4K runs received about 120 KiB of Progressive payloads. These
checks establish protocol/transport operation, not interactive smoothness or
WebView painting. No app was rebuilt or restarted for the probes.

Protocol-only checks run without a remote or credentials:

```
node tests/test_relay_js_rdp.mjs
node tests/test_relay_js_rdp_session.mjs
node tests/test_relay_js_rdp_graphics.mjs
node tests/test_relay_js_rdp_bitmap.mjs
node tests/test_relay_js_rdp_viewer.mjs
node tests/test_relay_rdp.cjs
PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay_rdp_dialog.cjs
```

Credential-free inspection: `node tools/probe_relay_js_rdp.mjs --host HOST
--timeout 10000`. With `--fingerprint SHA256 --nla-probe true`, the probe checks
the pin and obtains an NTLM challenge but sends no credentials. A fingerprint
collected over that same first connection is not independent server trust.

The authenticated probe selects a saved, pinned connection. Default mode
verifies the CredSSP server proof and discards credential delegation. Adding
`--session true` delegates credentials and opens a real desktop session, which
can displace another connection using that Windows account:

```
node tools/authenticate_relay_js_rdp.mjs --settings RELAY_DIRECTORY --id CONNECTION_ID --session true --timeout 15000 --capture 3000 --output /tmp/rdp-desktop.ppm
.cache/development-macos/nicotine apps/nodebox/app.js --fg tools/authenticate_relay_js_rdp.mjs --settings RELAY_DIRECTORY --id CONNECTION_ID --session true --timeout 15000 --capture 3000
.cache/development-macos/nicotine tools/test_relay_js_rdp_adapter.js --fg RELAY_DIRECTORY CONNECTION_ID
```

`--capture` is milliseconds after the first bitmap, bounded to 10000. The first
bitmap can be a black startup frame; subsequent updates show the desktop.
Optional PPM output accumulates updates and may contain private desktop data.
The file is created exclusively, mode 0600, and never overwritten. Without
`--output`, no image is saved. A timed capture does not guarantee every desktop
pixel was refreshed, so the result does not claim completeDesktop.

On 2026-10-25, Node and Nicotine's unchanged Mac dev runtime both decoded live
Bluey graphics. A three-second Nicotine capture decoded 163 updates and 1452
rectangles. The captured Windows desktop was visually inspected. The real Mac
app adapter also completed the local viewer handshake and delivered non-black
pixels without NodeBox or a worker. Offline checks cover raw/RLE pixel colors,
row orientation, malformed sizes, mixed/fragmented transport reads, activation,
canvas packets and basic input encoding. The browser dialog test verifies the
explicit saved implementation choice. Existing FreeRDP facade tests pass.
Interactive edge entry, live keyboard/mouse behavior and long-session stability
of the experimental path still need a user check; Linux/Windows are untested
for this new implementation and are not enabled.

Protocol references:
- https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/023f1e69-cfe8-4ee6-9ee0-7e759fb4e4ee
- https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/68b5ee54-d0d5-4d65-8d81-e1c4025f7597
- https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/b3b60873-16a8-4cbc-8aaa-5f0a93083280
- https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-cssp/6aac4dea-08ef-47a6-8747-22ea7f6d8685
- https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-nlmp/907f519d-6217-45b1-b421-dca10fc8af0d

WebView bridge regression check: `node tests/test_relay_js_rdp_webview.mjs`.
This checks compressed-byte preservation, fragmented input, decoded colors,
backpressure and rejection outside the experimental viewer. Interactive performance
on Mac remains to be compared; other OS adapters are unchanged and untested here.

## Handoff — 2026-10-25

Relay 0.1.375 was rebuilt in place at `build/macos/relay.app` with
`.cache/development-macos/nicotine`, without runtime changes, signing or deployment.
The packaged self-test and offline bridge/FreeRDP regression tests passed.
The user tried the experimental path but could not determine whether WebView
decoding improved responsiveness. Bluey is temporarily unavailable; do not claim
a measured speedup or continue live connection tests until Bluey returns.

Next: compare FreeRDP and JavaScript on the same desktop workload, measuring
transport bytes, decoding time and canvas painting separately. Verify repeated
entry/return, keyboard/mouse behavior, backpressure and long-session stability.
Keep FreeRDP as the default. Complete the provenance/notice audit before release.

## Linux adapter validation (2026-11-16)

The shared desktop adapter authenticated against the existing approved Bluey
certificate through Nicotine's Linux TCP/TLS modules, completed the local RFB
viewer handshake and received 518 bitmap rectangles with non-black pixels.
No pointer or keyboard input was sent. Commands:

```
build/nokbot-development/nicotine tools/test_relay_js_rdp_adapter.js --fg RELAY_DIRECTORY CONNECTION_ID
node tests/test_relay_js_rdp.mjs
node tests/test_relay_js_rdp_certificate.mjs
node tests/test_relay_js_rdp_session.mjs
node tests/test_relay_js_rdp_bitmap.mjs
node tests/test_relay_js_rdp_graphics.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_viewer.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_webview.mjs
```

`--fg` keeps this bounded diagnostic attached for its result; normal Relay
launches use no diagnostic flags. These historical Linux results cover the
1280×720 fixture only.

## Remote cursor shapes (0.1.514)

`pointer.mjs` decodes slow-path Pointer PDUs and fast-path pointer updates,
including cached, hidden/default, monochrome, RGB555, BGR24 and BGRA32 shapes.
The client advertises 20 cache entries and cursor sizes through 96 × 96;
mask lengths, row alignment, hotspots and cache indexes are checked before use.
An out-of-range size, hotspot or cache index discards the shape and restores
the default cursor. A missing cache entry also uses the default cursor.
The session stays active and the next valid cursor takes effect normally.
The desktop adapter passes the decoded RGBA cursor to the same viewer path as
FreeRDP. Server position messages do not warp the local pointer. Legacy XOR
inversion uses a black/white checkerboard, matching FreeRDP's visible substitute
because browser cursor images cannot invert underlying desktop pixels.

Protocol layout: [Microsoft's pointer update definitions](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/f68241f5-79bc-4c60-95d6-79ff47e2a302).
Validation: `node tests/test_relay_js_rdp_pointer.mjs` exercises both transports,
cache reuse, alpha/monochrome conversion, bottom-up padded rows and malformed
input. Existing session, graphics and WebView bitmap bridge tests also pass.
The shared change is rebuilt on Linux; macOS execution remains untested.

Bluey's live Windows session uses 48 × 48 cursor images. Advertising only the
standard 32 × 32 maximum made Windows send default-arrow updates instead of
those images. Advertising the Large Pointer capability caused the same session
to send its custom RGBA shapes, which the viewer confirmed it applied. The
required Multifragment capability advertises a 64 KiB limit. Reassembly checks
fragment order, type and total length before publishing a complete update;
tests exercise a 96 × 96 cursor across three packets and reject malformed
sequences. Cursor receipt and application metadata use Relay's existing logging
settings; no screen image or credentials are recorded by these events.

See [Large Pointer capability](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/41323437-c753-460e-8108-495a6fdd68a8).

## Native/Fit and fullscreen sizing (0.1.515)

The client joins the `drdynvc` static channel and negotiates dynamic-channel
version 1, with no compression or priority extensions. It accepts only
`Microsoft::Windows::RDS::DisplayControl`; other offered services are rejected.
The server's monitor limits gate resize requests. Only the latest requested
size is retained before capabilities arrive, and repeated sizes are suppressed.

Fit requests the window content dimensions, excluding its 40-pixel toolbar,
after the existing resize debounce. Odd widths round down by one pixel as the
protocol requires. Native restores the original monitor resolution while
preserving the window width and restoring its original aspect ratio. Fit permits
free aspect-ratio resizing. Edge-connected RDP viewers use the full local monitor
and request its dimensions rather than sliding in at the last windowed size.
The toolbar enables Fit after DisplayControl capabilities arrive.

A server deactivation/reactivation updates the existing viewer without closing
TLS, repeating authentication or creating another viewer. The compressed bridge
queues DesktopSize behind older bitmap updates and before the new desktop's
rectangles; queued bitmap headers retain their own dimensions. Partial writes
finish before a resize marker, preserving stream framing.

Live Linux validation against Bluey: one connection started at 3840 × 2160,
negotiated DisplayControl, requested 1664 × 976 and received that desktop after
reactivation. The visible 1664 × 1016 window had a 40-pixel toolbar and matching
remote content with Fit selected. macOS shares this implementation but was not
executed for this change. Offline checks cover channel fragmentation, rejected
services, monitor limits, desktop reactivation, ordered resize/bitmap packets,
Native/Fit UI requests and fullscreen monitor requests.

Additional checks:

```
node tests/test_relay_js_rdp_display.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_webview.mjs
CHROME=/usr/bin/google-chrome PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay_apple_resolution_ui.cjs
```

Protocol references: [DisplayControl](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpedisp/bdc90b21-4b14-43bc-9c03-b7fecbfc6a1f),
[dynamic channels](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpedyc/0b07a750-bf51-4042-bcf2-a991b6729d6e).

## Viewer-confirmed video capability

The local Native RDP viewer tests its H.264 decoder before opening its private
WebSocket. Its first binary message is eight bytes: `RDPC`, version `1`, a
capability byte (bit 0 for AVC420, bit 1 for AVC444), and two zero reserved bytes.
AVC444 requires AVC420. The production adapter forwards these tested capabilities
to negotiation; unsupported viewers retain bitmap/Progressive graphics.
The AVC444 check decodes a known full-range 64×64 picture and verifies every
copied sample against independently decoded luma and alternating chroma rows.
A successful `copyTo` alone is insufficient: affected WebKit versions can return
padding instead of decoded I420 rows or resample chroma. The original metadata
is tested first; a packed-chroma location adjustment is used only if a second
probe verifies it preserves the samples. Viewers failing both checks can still
use AVC420's direct frame painting, but must not advertise AVC444.
The result belongs to that viewer and connection; it is not persisted or inferred
from another app's browser, an OS name, or an installed codec package.

The host starts upstream TCP/authentication after this message, so decoder
preflight cannot race with server capability negotiation. It accepts a fragmented
header but rejects extra bytes or unknown fields. A missing header expires five
seconds after the local WebSocket opens; the browser's decoder check happens
before that deadline starts. Certificate probes do not create a viewer or depend
on this handshake. Retry and authenticated redirection preserve the confirmed
capability for the same viewer.

If a direct server selects a specifically unsupported graphics codec before any
desktop frame arrives, the client logs the reason and retries once without AVC
or the initial graphics pipeline. It retains the approved certificate and account.
Authentication failures, certificate changes, later playback failures and consumed
RDSTLS handoffs do not take this fallback. The first AVC frame clears the initial
desktop deadline and retained setup password, just as the first bitmap does.

`tests/test_relay_js_rdp_viewer_capabilities.mjs` checks the host boundary with
real adapter logic and fake sockets: no authentication before confirmation,
unsupported fallback, fragmentation, invalid input and missing-header timeout.
These checks do not establish live AVC playback or cross-platform decoder support.

## AVC420 graphics transport

The protocol implementation, when explicitly enabled for diagnosis, offers
GFX version 8.1 (`0x00080105`)
with `SMALL_CACHE | AVC420_ENABLED`, followed by the existing version 8
Progressive offer. The server must confirm one of those versions and flags.
This is the AVC420-only offer; a viewer that also verifies AVC444 can offer
the newer version described below. The transport rejects unsupported codecs
explicitly; it does not treat them as AVC420.

`avc420.mjs` parses WireToSurface1's AVC420 metadata: bounded dirty rectangles,
informational quantization/quality bytes, then the unchanged Annex-B bitstream.
Each decoder belongs to a graphics surface. The encoded frame covers that
surface, padded to H.264 macroblocks; only the dirty rectangles are painted.
The surface must already be mapped within the desktop. Unmapped/offscreen
surface rendering is not implemented.

The private local RFB encoding `0x524448` carries ordered surface reset, create,
delete and map messages, AVC frames and end-frame markers. Its payload starts
with a one-byte operation and three reserved zeros, followed by little-endian
32-bit fields. AVC frames carry surface ID, frame ID, surface width/height,
desktop x/y and rectangle count, followed by RECT16 records and Annex-B bytes.
This local protocol never reaches the remote RDP server. The ordinary bitmap
and Progressive encodings share the same viewer stream.

For AVC sessions the server's FrameAcknowledge is deferred until the viewer
reports presentation. The viewer sends private RFB type 248, three zeros and
a big-endian frame ID. The host verifies acknowledgement order and bounds the
pending frame and compressed byte queues. Baseline Progressive behavior is
unchanged. Surface deletion and graphics reset also dispose the corresponding
browser decoder state.

Focused checks:

```
node --experimental-default-type=module tests/test_relay_js_rdp_avc420.mjs
node tests/test_relay_js_rdp_graphics_pipeline.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_viewer.mjs
```

These transport checks cover capability gating, malformed metadata, surface
mapping, serialization and delayed acknowledgements. They do not establish
live Windows playback. Protocol references:
[version 8.1 capabilities](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpegfx/487e57cc-cd16-44c4-add8-60b84bf6d9e4),
[AVC420 stream](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpegfx/5f12c20e-2ea1-4ad1-a2a0-019ee3893731),
[metadata](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpegfx/c4a67f2c-06a9-4ea6-b043-f708e7f57db8).

### Browser AVC420 rendering

`remote/rdp-video.js` reuses the existing WebCodecs H.264 decoder with independent
reference state for each surface. Apple-specific SPS/reference rewrites are not
enabled for RDP. The parser keeps submitting compressed pictures while earlier
outputs are pending; a decoder that holds output for another input cannot block
that input from arriving. An ordered paint queue keeps asynchronous outputs,
bitmap/Progressive rectangles, resizes and end-frame acknowledgements in wire
order. Only reported dirty regions are drawn from the transient `VideoFrame`.
Frames are closed after drawing; there is no extra desktop framebuffer.

Delete/reset and changed SPS/PPS records drain and retire the old decoder while
new surfaces get fresh reference state. This is a stream boundary, not periodic
flushing. Ordinary frames preserve decoder history. Limits bound queued
presentation jobs, decoded rectangle bytes and pending video pictures; malformed
or unsupported input fails the connection rather than silently losing deltas.

On Linux, Native RDP + GTK defaults to bitmap/Progressive with H.264 disabled.
Native RDP + FFmpeg calls the installed GStreamer `avdec_h264` decoder directly
from app-owned JavaScript, before the binary viewer channel. The decoder exposes
I420 planes with direct rendering disabled; GTK/WebKit combines AVC444 and
paints them without its faulty `VideoFrame.copyTo` path. Only row bands covering
changed regions are transferred, and empty-damage pictures retain decoder
references without pixel transfers. The option is grayed when the installed
GStreamer FFmpeg plugin is absent or incompatible. Native RDP + Qt and the other
OS viewers retain their WebCodecs paths and actual decode/plane-copy preflight.
See `docs/RELAY-RDP-VALIDATION.md` for exact synthetic and live verification.

On Acer's installed GTK/WebKit, the default factory retained three tail pictures
until teardown in 1080p and 4K synthetic tests. Selecting installed FFmpeg emitted
all 120 pictures naturally, and a separate one-picture test emitted that picture
without any subsequent input or flush. See `docs/RELAY-VIDEO-PERFORMANCE.md` and
the repeatable driver `tools/benchmark_relay_rdp_video.mjs`; these are synthetic
decode/draw measurements, not live RDP latency.

```
node --experimental-default-type=module tests/test_relay_js_rdp_video.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_webview.mjs
node tools/benchmark_relay_rdp_video.mjs 1920 1080 ffmpeg paced
```

The mocked viewer test covers reordered decoder callbacks across surfaces, dirty
regions and offsets, interleaved bitmap updates, resize ordering, ACK timing,
surface reuse, parameter changes, close cleanup and unavailable-decoder fallback.
The real GTK probe uses only generated test-pattern pixels and a private HOME.

### Network characteristics detection

`network-autodetect.mjs` implements the TCP network measurements required by the
graphics capability: immediate RTT replies, connect-time and continuous
bandwidth intervals, and server-provided network metrics. The session owns the
negotiated MCS message channel and security headers. It passes those protocol
payloads to `receive`, and counts other incoming data with `receivedData` only
during continuous measurements. Security headers are excluded; each protocol
message is counted once. Measurements retain counters and a start timestamp,
not traffic payloads, and require no timer or native dependency. UDP
multitransport requests are rejected because this client does not offer it.

Native RDP uses the server's average round-trip time to pace left-button drags.
At 100 ms or more, the first move goes through immediately. Subsequent moves
keep the latest unsent position for up to one third of a round trip, capped at
150 ms. A release sends its own coordinates immediately, and a key event first
flushes any pending position. This also affects freehand drawing, where fewer
intermediate points can reach the server. Reports expire after ten seconds.
Servers without measurements keep sending every move. Frame decoding and
presentation acknowledgements stay in order.

Run `node tests/test_relay_js_rdp_viewer.mjs` to replay 120 moves in one second.
With a simulated 300 ms round trip, forwarded intermediate moves fell from
120 to 10. With 35 ms or no report all 120 went through. This counts input
events and does not measure the time until a remote window redraws.

The optional sync serializer is only for callers with real cached measurements;
normal connections measure afresh. Byte counts and elapsed milliseconds saturate
at the wire's unsigned 32-bit limit, and a backwards clock yields zero elapsed
time. The clock is injectable for repeatable checks.

```
node tests/test_relay_js_rdp_network_autodetect.mjs
```

These checks validate packet layouts, state transitions, counting, bounds and
malformed input. They do not establish a successful live Windows AVC session.
The packet behavior follows
[MS-RDPBCGR network characteristics detection](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpbcgr/16ffa852-8aa7-481c-99a0-36c1a9a198f6).

### Windows graphics startup and diagnostic control

`drdynvc` must hide its static virtual-channel header from the receiving service.
Its outgoing packets use FIRST/LAST without SHOW_PROTOCOL; `cliprdr` retains
SHOW_PROTOCOL because its channel explicitly requests that framing. Setting
SHOW_PROTOCOL for every channel made Windows deliver the eight-byte transport
header as part of the DVC capability response. Windows then waited without
opening Graphics or DisplayControl. A regression test covers the actual Windows
v3 capability request and our valid v1 response.

The installed FreeRDP control can be inspected without sending input:

```
NICOTINE_RUNTIME="$PWD/.cache/development-linux/nicotine" \
  python3 tests/test_relay_rdp_native.py --saved BLUEY --direct-worker --graphics-metadata
```

This prints effective graphics settings, library build configuration, selected
GFX capabilities and first occurrence of each surface codec. It holds the
connection for four additional seconds because the Graphics DVC can open after
the first legacy framebuffer. It prints no pixels or credentials. A true
`GfxH264` setting alone does not prove support: the installed library can be
compiled with `WITH_GFX_H264=OFF`.

Windows tests on 2026-11-19 established that the corrected DVC transport opens
GFX v8.1, but Bluey removes AVC420 support and chooses ClearCodec (8), which
currently causes the bounded bitmap fallback. An isolated, metadata-only v10.3 thin-client experiment elicited AVC444v2
(15), motivating the viewer-gated implementation below. GFX10 requires AVC444;
it cannot honestly be offered by an AVC420-only client.

The host now also parses AVC444 and AVC444v2 into ordered AVC420 subframe
records. GFX10.3 with AVC_THINCLIENT is offered only when the actual viewer
explicitly reports `avc444`, after testing H.264 decode and raw YUV extraction.
One decoder consumes both subframes in wire order; the subframe index identifies
its primary/chroma composition role, not a separate decoder. The private opcode7
message retains LC selection, dirty rectangles, codec revision and each Annex-B
payload. Frame acknowledgements still wait for browser presentation.

`tests/test_relay_js_rdp_avc444.mjs` covers LC0/1/2, invalid counts/lengths,
capability gating and the private message. A live Bluey transport test received
51 AVC444v2 messages in 2.8 seconds, with no input sent. Replaying that capture
through installed GTK/WebKit decoded I420 and painted all 51 nonempty frames,
with all 52 frame-end acknowledgements in order, no decoder flush, and no
errors. Visual inspection confirmed orientation and colors. Both that capture
and a ten-second idle capture contained only LC1 primary subframes; LC0/LC2
auxiliary reconstruction was separately verified with the synthetic fixture
described below. Live protocol probes are distinguished from production-adapter
checks in [the validation matrix](../../../../docs/RELAY-RDP-VALIDATION.md).

### Graphics coverage limits

GFX10.3's AVC_THINCLIENT flag expresses a preference for AVC444. It does not
exclude the other baseline graphics commands or codecs. The current tested
Windows path uses one mapped desktop surface and AVC444v2; GNOME uses Progressive.
These paths do not establish full MS-RDPEGFX conformance.

| Operation | Current handling |
| --- | --- |
| Capability confirmation, reset, surface create/delete/map, start/end, ACK | Implemented; ACK follows ordered viewer work |
| WireToSurface1 | AVC420, AVC444 and AVC444v2 |
| WireToSurface2 | Progressive tiles |
| SolidFill | Implemented for a mapped desktop surface |
| DeleteEncodingContext | Validates surface; full-quality Progressive retains no context |
| SurfaceToSurface, SurfaceToCache, CacheToSurface, EvictCacheEntry | Not implemented; explicit failure |
| Persistent cache import | Not offered |
| RemoteApp window mapping and scaled surface mapping | Not offered |
| ClearCodec, Planar, legacy RemoteFX, alpha codec | Not implemented in this graphics path; explicit codec failure |

A known unsupported codec before the first frame permits one pinned legacy
bitmap retry. A graphics command failure after desktop delivery remains an error;
it must not silently drop a delta and corrupt the displayed desktop. Cross-server
validation and additional command coverage remain necessary before describing
this as an unrestricted graphics pipeline implementation.

### AVC444 plane-copy regression

`tools/generate_relay_avc444_fixture.mjs` produces LC0/LC1/LC2 messages from one
H.264 encoder and an independent FFmpeg/specification pixel reference. The
128×64 fixture replayed through installed GTK/WebKit with all three frame ACKs,
four decoded subframes and zero RGB pixel error. This establishes the composition
math without relying on the live Windows stream to send auxiliary pictures.

The 64×64 fixture exposed an installed WebKitGTK 2.52.6 defect: I420 `copyTo`
steps through luma using the visible width instead of the decoder's actual row
stride. Padding appears as alternate rows. Explicit destination layouts do not
repair the incorrect source indexing. Upstream fixed it in
[WebKit commit 326266](https://commits.webkit.org/326266@main),
[issue 330710](https://bugs.webkit.org/show_bug.cgi?id=330710). A successful API
call and correct dimensions alone therefore do not prove usable raw plane access.
The viewer's capability probe must verify copied pixel values before offering
AVC444. Ordinary AVC420 painting does not extract raw YUV and is unaffected by
this particular defect. No browser patch is bundled with Relay.

With the pixel-validating preflight, Acer's installed GTK reports AVC420 available
and AVC444 unavailable. An actual production-adapter test against Bluey then
received GFX8.1 ClearCodec, retried exactly once with legacy bitmaps, and painted
the 1280×720 desktop after 3.6 seconds. Credentials and the approved server key
were reused; no input or credential prompt was needed. Display Control remained
available after fallback. The report is stored under ignored
`build/relay-rdp-video-gtk/bluey-adapter-fallback.json`. This is a working fallback,
not an H.264 performance result for the affected GTK installation.

A separate thirty-second Bluey transport run received 75 AVC444v2 messages and
76 frame-end acknowledgements without an error. It observed the supported
reset/create/map/start/end/WireToSurface1 command subset, with one pointer move
and no keys or clicks. Transport acknowledgements alone do not establish
browser presentation; the live-viewer and synthetic replay checks above cover
that separately.

### Linux viewer selection

Native RDP uses the installed Qt/Chromium remote viewer when Relay's existing
Qt availability check succeeds. It waits for that bounded check, then falls back
to GTK/WebKit when Qt is absent or unusable. Explicit FreeRDP and Apple decoder
choices retain their existing paths. The Native RDP Qt preference contains no
Apple-specific H.264 implementation flag or SPS rewrite. Its actual browser
capability and pixel preflight still determine which GFX codecs can be offered.

Qt/Chromium passed the 64×64 LC0/LC1/LC2 fixture with zero RGB error. An actual
Nicotine production-adapter connection to Bluey then negotiated GFX10.3, decoded
AVC444v2, painted the 1280×720 desktop, and returned 41 acknowledgements after
positive canvas painting, without errors. The normal Relay window placement and
input path is separate from this bounded diagnostic. No QML or native runtime
change is required for this viewer selection.

After switching RDP's H.264 chunk serialization to Annex-B, the Qt LC0/LC1/LC2
reference remained pixel-exact. A production-adapter Qt connection also painted
a 3840×2160 Bluey desktop with AVC444v2 and returned 28 frame acknowledgements
after positive painting. The final report is
`build/relay-rdp-video-gtk/bluey-adapter-qt-4k.json`. Annex-B does not repair the
GTK I420 stride defect; that browser still correctly declines AVC444.
