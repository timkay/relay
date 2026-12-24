# Apple Screen Sharing

Hidden viewers decode one initial picture to establish a ready connection and
tile preview, then pause video decoding and presentation. Audio playback and
RTCP feedback continue. The viewer still authenticates incoming video packets
so SRTP rollover state survives a long hidden interval; it requests a fresh
keyframe when shown again. No video-only transmitter-pause command has been
verified for macOS, so this saves local decoding/rendering work while the remote
encoder and video network traffic continue. Hidden tiles retain their last image.

### Idle power and resume measurements

Measure remote encoding, display sleep, and system sleep separately. On Silvy
on November 24, 2026, Screen Sharing held a `PreventSystemSleep` assertion
named `Remote user is connected` while the virtual display repeatedly slept.
At 18:01:47 local time, the display reported Will Sleep. Acer received the last
video packet about 73 ms later. The display woke at 18:02:17. Closing the lid of
a different Mac or seeing silence at the receiver does not establish system sleep.

On Silvy at 19:03:17, renewing media on the authenticated control connection
took 1.07 seconds to the first decoded 3840 × 2160 picture. The virtual display
had already woken about nine seconds earlier. This is an awake resume
measurement. For a system-sleep measurement, correlate first user activation and
first picture on Acer with a sleep/wake pair in the Mac’s `pmset -g log`.
For an encoder-stop measurement, check the stream’s capture and encoder events
on the Mac; an offscreen viewer with zero decode submissions only describes Acer.

On the normal Acer build, an actual edge activation at 19:48:44.320 requested
fresh video. The virtual display woke 69 ms later. After the refresh timed out,
media renewed at 19:48:51.182; the first decoded frame arrived at 19:48:51.772.
That is 7.45 seconds from activation, including 590 ms from renewal. A pointer
movement in this session advanced the saved activity time for Silvy alone.

On November 25, Silvy's power log recorded system idle sleep at 17:20:31
Pacific and maintenance sleep at 17:20:45. A network dark wake began at
17:20:50. Acer logged the edge activation at 17:20:57.950 and sent the wake
packet 37 ms later. Silvy recorded full wake at 17:20:58. Acer decoded the
first 3840 × 2160 H.264 frame at 17:21:01.081, **3.13 seconds after edge
activation**. This measures return after system sleep with a dark wake already
in progress. It does not establish that the magic packet woke the hardware.

When Keep remote awake reaches its deadline, a hidden Mac's silent stream
no longer triggers keyframe requests or proactive media renewal. Renewal can
wake the virtual display. Showing any view that needs the video restores fresh
frame requests immediately. Audio and ordinary transport feedback continue.

A separate shared 3840 × 2160 probe against Silvy left display geometry alone.
After the probe removed the video encoding from RFB SetEncodings, it still
received 94 authenticated video picture markers and 622 audio packets in six
seconds. Closing just its video UDP socket left audio flowing (1,020 packets in
ten seconds). After closing both media sockets and retaining TCP, the Mac's
video port averaged about 78 bytes/s and the audio port about 2.7 kB/s over
twelve seconds. Those counters alone cannot distinguish an idle encoder from a
stopped one. Rebinding the ports restored audio immediately, but no video
arrived during the next six seconds even with a full intra request (FIR).
Silvy's WindowServer logged virtual display sleep at 19:37:41.630 and wake at
19:38:11.566. Both video transmitters reported zero encoded frames during that
interval. Thus the lack of video after rebinding also coincided with a sleeping
display. Check WindowServer power events alongside each transmitter's
`encoderProcCount` and `encodedFrameCount` before attributing silence to Relay.

One complete five-second encoder sample fell inside the video-only socket
closure: the two transmitters still encoded and transmitted 54 and 52 frames.
Closing the receiving socket did not stop remote encoding.

In Acer's ordinary viewer, a receiver report sent to the deliberately closed
video socket triggered a reconnect. With those sends suppressed for the test, audio
kept flowing (534 to 1,709 packets). Rebinding video and requesting a refresh
produced no picture. After both sockets were closed for twelve seconds, a fresh
offer on the original authenticated TCP connection woke the display and got a
media answer in 288 ms. No keyframe arrived before the twelve-second timeout;
the subsequent full reconnect delivered a decoded frame 18.3 seconds after the
offer. During the keep-awake interval the ordinary hidden viewer keeps its sockets and audio feedback active.

Current orange behavior keeps the authenticated control connection and both media transports open. The keep-awake deadline stops pointer nudges. The Mac controls its display power and can continue sending audio after its display turns off.

In the earlier November 25 control-only orange trial, Acer closed its two UDP sockets
and retained the authenticated TCP connection to Silvy. The first orange
interval lasted 34 seconds. From the edge trigger to the first decoded 4K frame
was 250 ms, and the visible H.264 presentation was recorded at 296 ms. Silvy
had turned off its virtual display five seconds before orange. Seven five-second
encoder reports during orange showed zero frames encoded or transmitted.
After a second 72-second orange interval, the first fresh 4K frame decoded
in 180 ms on the same TCP connection. The first compositor callback still
reported zero opacity, so it does not measure time to visible presentation.
Silvy still sent about 100 audio packets per second and held a system sleep
assertion for the authenticated connection. The test measured no battery draw.

Video progress diagnostics include per-socket datagram/byte counts, authenticated
and rejected RTCP report counts, last-reception age, and up to eight recent RTCP
sender summaries (source, RTP timestamp, sender packet/byte totals and report age).
These summaries accompany the existing once-per-second progress event and media
answer/announcement events; they do not record media or cryptographic keys. A
sender's increasing packet total with no received video points to transport loss;
a stationary total with fresh reports points to an idle sender. Missing reports
alone cannot establish which side stopped. Diagnostics do not change feedback,
visibility, decoder lifetime, or recovery policy.

The 2026-11-19 23:48 UTC Acer reload showed tkay's first picture at 23:48:15.301,
hidden decoding pause at 15.309, and last authenticated video at approximately
19.346. The viewer was shown at 28.973, after video was already silent; refresh
requests received no video before the 34.967 timeout. Silvy continued receiving
video through the same reload. RTCP continued at two reports per second until
the first resume/keyframe request, then stopped too; the next tkay session showed
the same sequence. Initial RTP silence can be a static login screen and does not
alone establish a failed sender. The cause of the subsequent missing refresh is
unresolved. Sender-counter evidence was unavailable for that earlier observation.

The 2026-11-20 05:20 UTC tkay failure adds sender-counter evidence: video
stopped at 388 packets around 05:20:17.484 while fresh authenticated sender
reports retained that same count. Showing the viewer at 05:20:40.103 sent a
keyframe request; audio and RTCP stopped around 40.31, before the first logged
keyboard-event count at 42.306. Relay received a 36-byte endpoint announcement
at 41.831 and closed the media path on its six-second refresh deadline at
46.851. This does not establish a keyboard or local decoder failure.

Subsequent hidden intervals correlated the stop with keep-awake pointer nudges:
05:22:50.367, 05:23:51.361 and 05:24:51.368. Last audio arrived roughly 70–85ms
after each nudge, before the corresponding health-probe refresh request. Each
was followed by an endpoint announcement roughly 1.5 seconds after the nudge.
No layout-size change, user-session-change status or authenticated RTCP BYE
was observed in these intervals. This narrows the trigger to an input/wake
transition but does not establish why the Mac ends the old media stream.

Diagnostics now compare successive public endpoint records and report their
advertised UDP port, without retaining media-answer negotiation material.
Native UDP diagnostics report the first socket error in an error episode and
the next accepted send/receive, with destination and channel. A browser
`apple-video-refresh-request` alone proves queuing to the local bridge, not
successful UDP delivery.

On an explicit wake, Relay renews media immediately on the existing control
connection if both UDP paths have been silent for 30 seconds. While waiting
for the first wake frame, a Mac that announces media after 30 seconds of
video silence can require a new offer even if the port is unchanged. Silvy
logged a stream reinitialization on waking on December 14 in exactly this
case. An announcement alone during ordinary playback does not trigger renewal.
The replacement decoder uses the current visibility so it can show the first
frame and complete the wake.

Relay Remote advertises in-session H.264 renewal through the encrypted
device response. For installed Android hosts such as Play 0.1.93 that
support pause but reject a second offer, Relay pauses and resumes the
encoder once on the same connection. If no frame arrives within six more
seconds it reconnects. An intentional sender pause never triggers recovery.

Repeated endpoint announcements do not retire the active decoder or compositor.
The restart-on-every-announcement behavior introduced by commit `38126121`
caused media recreation on both Macs during activation and periodic announcements.
Version 0.1.522 restores the earlier consume-and-continue behavior; actual
dimension changes still renegotiate. Live confirmation of the flash fix is pending.

The bridge groups up to 16 already available video datagrams per WebSocket
message. Each has a two-byte big-endian length followed by the original
encrypted packet. The bridge stops reading at its poll deadline and never
waits to fill a batch. Audio uses one datagram per message. The browser
reads video packets as views of the shared message and authenticates each
one separately. Media flow control returns credit including each length
field as individual datagrams finish processing,
including when more remain queued. The native bridge stops UDP reads at its
1 MiB outstanding-byte limit rather than discarding packets, and the browser
uses that byte budget instead of dropping at 256 queued packets. No extra pixel
buffer or rendering delay is introduced. Video progress logs include current
and peak queued datagram/byte counts, without packet contents. The synthetic
512-packet burst, socket readiness, visibility and display-resize tests pass.
Linux is rebuilt locally; other platform execution remains unverified. The live
tkay failures also occurred with Share clipboard disabled; that preference is
left off for the comparison and should be restored after the investigation.

## Shared clipboard

Apple framebuffer and high-performance sessions use the same encrypted control
channel for clipboard text and images. `clipboard.js` builds and decodes Apple's rich
pasteboard archives; `session.js` enables pasteboard monitoring, fetches on change
notifications and forwards decoded content through the viewer's clipboard callback.
The viewer can disable synchronization with `setClipboardEnabled(false)`.
`sendClipboard(content)` queues bounded text or image archives. Raw image input
is converted asynchronously to PNG before transmission.

The wire path is AutoPasteboard `0x15`, ClipboardFetch `0x0b` (eight bytes), and
bidirectional ClipboardSend `0x1f`. Outbound text uses the
`public.utf8-plain-text` flavor rather than legacy Latin-1 ClientCutText or fake
typing. Incoming text prefers UTF-8, with UTF-16 support. Images use PNG, JPEG,
or TIFF flavors, preferring PNG when more than one is offered. Encoded image
bytes remain compressed across the local viewer bridge. Text is limited to
1 MiB minus 64 bytes, expanded archives to 64 MiB, and decoding to five seconds.
Images are limited to 32 MiB encoded and decoded RGBA, and 8192 pixels per axis.
No clipboard contents are logged. Large messages are split into ordered
encrypted records without interleaving keyboard input. Each large record waits
for the upstream socket queue to drain before another is sent; this avoids
overflowing the existing local transport queues.

Protocol evidence comes from the reference implementation's
[clipboard module](https://github.com/renegadelink/iShareScreen/blob/main/src/isharescreen/proxy/protocol/clipboard.py)
and [Apple extension notes](https://github.com/renegadelink/iShareScreen/blob/main/docs/apple_vnc_rfc.md).
These are reverse-engineered protocol descriptions, not an Apple specification.
The outbound zlib stream uses stored DEFLATE blocks and a sync-flush ending;
inbound inflation uses the existing WebView's DecompressionStream.

`node tests/test_relay_apple_clipboard.cjs` covers Unicode/empty payloads, format
selection, bounds, monitor/fetch packets, fragmented reception and serialized
cipher fragments. `node tests/test_relay_apple_pointer.cjs` verifies that the
control-path changes preserve existing pointer/key translation.
`node tests/test_relay_apple_images.cjs` checks compressed image round trips,
flavor aliases, dimensions, bounded chunks and upstream drain acknowledgements.
Linux GTK's PNG round trip passed on an isolated X server. Windows WIC and
macOS image handling still require native end-to-end validation. Synthetic
validation does not establish live Mac interoperability; record the separate
end-to-end result before claiming native paste success.

This experimental browser-side backend requests a 3840 × 2160 virtual display
with equal rendered and logical dimensions (1×). It uses Apple's RSA-SRP account
authentication, verifies the server proof, and processes AES-CBC records with
the protocol's sequence-bound SHA-1 integrity trailer. Standard VNC remains a
separate connection mode. Mac-account credentials are never inferred from VNC
passwords.

The implementation uses Web Crypto, BigInt arithmetic and DecompressionStream
in the existing remote WebView, with Relay's binary WebSocket transport. It adds
no server process or runtime feature. Wire parsing, authentication, records,
display messages and session orchestration have separate readable source files.

On Windows, the Apple viewer loads its bundled page from a private URL on the
existing loopback bridge. WebView2's in-memory `NavigateToString` document cannot
use secure-context APIs such as Web Crypto. The page route accepts only its
random viewer token and local Host header, serves no credentials, prevents
caching/framing, and is revoked with the connection. Linux and macOS keep their
existing in-memory documents with a loopback base URL. See Microsoft's
[local-content documentation](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/working-with-local-content).

The protocol log distinguishes `tcp-connected`, `apple-authenticating`,
`apple-rsa-key`, `apple-srp-challenge`, `apple-srp-proof`, `apple-encrypted`,
`apple-display` and `protocol-error` without logging account credentials or key
material. Invalid SRP envelopes report the phase and header lengths, not their
authentication bodies. Closing a viewer cancels pending reads and prevents asynchronous
authentication or key installation from reviving the closed session.
An authentication rejection stops automatic retries even if its WebSocket
close arrives before the native error message.

Protocol facts come from the experimental
[Apple extension description](https://github.com/renegadelink/iShareScreen/blob/main/docs/apple_vnc_rfc.md),
[RFC 5054](https://www.rfc-editor.org/rfc/rfc5054) and the
[Web Crypto specification](https://www.w3.org/TR/WebCryptoAPI/).
Apple does not publish or endorse that extension description. Some field layouts
and ordering differ between its documentation and reference implementation.
Live server replies establish the RSA1/SRP envelope as u16 status, u16 auth type,
u16 envelope length and u32 payload length; the challenge body then begins with
its control byte. Server-proof verification succeeds with this framing.

The backend supports the encrypted framebuffer path (zlib, ZRLE, CopyRect,
Raw), display-layout events, ordinary keyboard/pointer input, and an initial
HEVC media path. Hardware acceleration and Apple's cached cursor shapes remain
pending. Actual
server geometry must be confirmed; requesting 4K does not prove it was granted.
Framebuffer delivery uses the shared incremental RFB request pipeline, including
full refreshes on explicit session/layout changes. Relying on Apple's automatic
update mode left the live Mac at its first image; explicit incremental requests
restored successive changed rectangles while the user moved the pointer.
Live Linux use has confirmed authentication, encrypted records and a full
3840 × 2160 zlib desktop, also confirmed visible by the user. The server sent
DesktopSize, but not logical-layout metadata, so 1× logical geometry remains
unconfirmed. No automated tests or benchmarks were run, at the user's request.
Native macOS/Windows interoperability remains unverified.

## HEVC media and local replay

Auto tries the listed H.264 implementations, followed by Zlib and HEVC.
Hover over repeated H.264 entries to identify the implementation. An explicit
choice is tried first, then the remaining listed choices on failure. Zlib opens
no video sockets. Capability checks and decoder errors advance the same
per-implementation fallback sequence by reconnecting; they do not silently
switch engines inside an existing video decoder.
Apple bank 123 and RTP payload type 123 produce that stream; bank 100 and
payload type 100 produce HEVC 4:4:4. The parameter strings' codec labels are
misleading, so select the bank by observed output and use the actual SPS.
One picture per frame and disabled long-term-reference negotiation permit
ordinary WebCodecs decoders. `h264-packets.js` validates single NAL, aggregation,
fragmentation and Apple-wrapped avcC packets. `h264.js` supplies the AVC decoder
record; `video-decoder.js` shares bounded submission, recovery and disposal with
HEVC. H.264 starts and recovers only from real type-5 IDR pictures.

Auto exhausts H.264 implementations before Zlib and HEVC. Zlib is preferred to HEVC for both capability
negotiation and recovery after a decoder/media failure. Zlib decompression errors
advance Auto to HEVC; exhausting all choices reports an error instead of cycling.
`hevc-capture-once` still explicitly selects HEVC,
preserving the saved recording format. Transport failures retry video. No codec
libraries or helper processes were added. Linux live H.264 exceeded 2,400
displayed frames; `nvidia-smi pmon` showed NVDEC activity for the corresponding
WebKit process. macOS/Windows use their own installed WebCodecs stacks and
remain unverified.

Relay's `remote/apple/h264-linux.js` uses Nicotine to discover installed GStreamer
H.264 factories. Enabled non-NVIDIA hardware precedes FFmpeg (`avdec_h264`),
OpenH264 (`openh264dec`) and NVIDIA hardware; the latter still buffers sparse
pictures in this WebKit integration. System-disabled experimental factories
are not offered. Selected factories receive exclusive H.264 ranks in the new
WebView child's environment. Launches are serialized until the child has loaded
(or the 15-second startup deadline expires), after which the parent environment
is restored. An existing viewer is unaffected by another viewer's choice.
Standalone replay selects its first available implementation before opening
its one WebView.

FFmpeg means the installed GStreamer plugin, not merely the `ffmpeg` command.
Missing software codecs are skipped and missing video support falls back to
Zlib. Nothing is downloaded or installed, no C adapter is added, and decoded
pixels never pass back through QuickJS. macOS/Windows retain installed
WebCodecs stacks with hardware/software preference entries; those preferences
do not identify a guaranteed decoder engine. Native app work there is deferred.

`h264-low-delay.js` sets SPS VUI `max_num_reorder_frames=0` for the selected
FFmpeg path. It preserves reference capacity and existing color/timing metadata,
and validates progressive single-slice I/P picture order. Unsupported syntax or
reordering takes the existing framebuffer fallback. Compressed slice bytes are
unchanged; there is no pixel mirror or extra paint queue. Bounded bit readers
and writers shared with the OpenH264 adapter live in `h264-syntax.js`.

In an offline replay submitting eight recorded pictures one second apart,
OpenH264 held each picture until the next input and FFmpeg's original headers
held five pictures. With explicit display order, FFmpeg returned each picture
in 36–56 ms. Full replay at original timing returned all 289 pictures before
flush: 24.7 ms average and 173 ms maximum submit-to-output. All 289 raw frame
hashes match the original stream. Live end-to-end latency has not been remeasured.

`h264-references.js` corrects a reproduced OpenH264 2.6 reference-selection
problem. Its CABAC path (`WelsReorderRefList2`) looks up `uiLongTermPicNum`, while
MMCO 6 populates the distinct `iLongTermFrameIdx` field; see
[`manage_dec_ref.cpp`](https://github.com/cisco/openh264/blob/v2.6.0/codec/decoder/core/src/manage_dec_ref.cpp).
The same capture decoded correctly with FFmpeg but differed in OpenH264 from
picture three onward, when Apple's first numbered long-term selection appeared.
Relay now tracks those picture identities and writes equivalent short-term
selection/release instructions. CABAC picture bytes, dimensions, quantization and
picture order are preserved. No pixel mirror, extra render queue, native patch
or codec installation is involved. The workaround applies to the explicitly
selected OpenH264 fallback; native macOS/Windows paths retain original bytes.

The bounded parser supports progressive Main/High CABAC I/P pictures with one
slice per picture, without weighted prediction or slice groups. Unsupported
syntax or missing references fails through the existing framebuffer fallback
instead of guessing. It also rejects a retained reference that collides with
the current frame number after a complete numbering cycle. IDRs clear reference
state. An authorized 60-second capture contained 2,145 packets and 289 pictures,
with no packet gaps and unchanged SPS/PPS. Raw frame hashes matched for only
2/289 pictures before the workaround and 289/289 afterward. FFmpeg decoded the
translated stream identically to the original, independently checking preserved
picture meaning. OpenH264's one-picture output hold remains; the preferred
FFmpeg path above avoids it.

`apple-video-timing` reports per-interval average/maximum submit-to-output and
synchronous draw-call durations. It stores at most 64 timestamp pairs, without
pixel storage or a paint queue. Submit-to-output includes codec buffering and
callback scheduling; draw-call time excludes asynchronous composition and
display scanout. Idle periods do not add samples, but pending pictures retain
their actual age. Initial live H.264 observations showed draw calls around
20–27 ms and several held pictures, with submit-to-output delays reaching
seconds as incoming updates slowed. This is diagnostic evidence, not a
benchmark or a claim of completed latency optimization. WebKit's GStreamer
decoder setup does not set NVIDIA's `max-display-delay`; the GStreamer decoder's default
adds output delay for a pipeline not identified as live. The WebCodecs API
does not directly expose that native property. Preserve decoder reference
state; repeatedly flushing/resetting would require new keyframes.

The initial 0.1.50 delivery negotiated HEVC only. Native connected
UDP sockets receive from the saved Mac's ports P and P+1; private binary
WebSockets forward datagrams into the remote WebView. Relay initiates both UDP
flows with authenticated receiver reports before requesting media and refreshes
them every ten seconds, including while idle. This allows replies through
stateful host firewalls without installing inbound firewall rules. Each report
uses its stream's negotiated keys, SSRC and fresh SRTCP counter. Validate startup,
authentication and idle refresh with `node tests/test_relay_audio_startup.cjs`.
Web Crypto authenticates
SRTP and checks its replay window before decrypting. The depacketizer supports
the observed ordinary HEVC RTP layout and Apple's DONL variant. Parameter sets
configure WebCodecs using the actual SPS profile and dimensions. Decoded
VideoFrames go to a video track in Qt and Windows WebView2 when
MediaStreamTrackGenerator is available. GTK can use a worker video track
with accelerated rendering. macOS and viewers without a compatible track
use Canvas2D. Relay releases each frame after handing it to the presenter.
Current frames skip an extra animation wait. When behind, Relay coalesces
decoded pictures while keeping the newest one for display.

The first decoded image enables the edge strip. The tile shows the attempted
protocol in italics, then the actual encoding normally. Media socket closures,
errors and opening timeouts retry video through the existing reconnect delay.
In Auto, decoder, media-format and refresh failures record that failed codec and
reconnect with the next available choice: H.264, Zlib, then HEVC. Explicit video
choices report the failure. A fresh Connect clears Auto's failed-codec history
and negotiates again. Capability logs distinguish this recovery policy from missing decoder
support or a missing media transport. Decode queue
overload stops accepting dependent pictures and requests a new keyframe while
preserving the decoder's reference images. Refresh requests retry at most once
per second until a new keyframe is displayed. An unrecovered six-second wait
advances Auto to its next encoding; ordinary idle desktops do not trigger this
timer. RTCP reports include the received sequence and sender timing/liveness.
The offer does not claim
60 fps support solely from a successful codec capability query. The status
panel includes media bytes and average receive Mbps over active picture
transfers, excluding the idle gaps between pictures.

On this Linux host, WebKitGTK selected `nvh265dec` for Main 4:4:4, although that
factory's caps reject the profile. Its prefer-software retry selected the same
factory. `remote/apple/hevc-linux.js` inspects installed GStreamer factory caps
before starting the WebView and excludes incompatible HEVC factories through
Relay's process-local `GST_PLUGIN_FEATURE_RANK`. It preserves compatible
hardware/software rankings and explicit user overrides. This does not modify
system settings or install libraries. The installed `avdec_h265` decodes this
sample in software; Linux installations without a suitable installed decoder
retain the framebuffer fallback. A capability response does not establish
hardware acceleration. See [WebKit's HEVC factory lookup](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/graphics/gstreamer/GStreamerRegistryScanner.cpp).

At the user's request, a one-shot local capture and offline replay isolated the
failure. The original 242-packet recording produced 0 decoded frames; after the
factory-selection fix, the same recording produced all 13 frames at 3840 ×
2160. Live Linux HEVC subsequently exceeded 180 decoded frames. These are
diagnostic observations, not a throughput benchmark. Linux and Windows
packaging succeeded; native macOS and Windows decoding remains unverified.

In 0.1.50, the live stream could keep receiving hundreds of complete pictures
while the decoder waited indefinitely after a reset. Version 0.1.51 preserves
decoder state during recovery, retries lost refresh requests, tracks actual
fresh-frame output and adds a bounded recovery failsafe. Live logs subsequently
showed multiple fresh-keyframe recoveries followed by continued HEVC output,
without reaching the failsafe. The user confirms operation, while reporting
compression artifacts and sluggish interaction. Quality, software decoder cost
and packet gaps remain separate work; this does not establish that the
physical Mac display froze.

Capture is opt-in: put the saved computer ID in `hevc-capture-once` beside Relay's
settings before connecting. Relay consumes the request once and saves
`hevc-capture.json` there, limited to three seconds, 4 MiB of payloads and 4096
packets. The capture contains decrypted screen content and RTP metadata, never
passwords, authentication records, input events or keys. POSIX files use mode
0600; Windows uses the private user directory's permissions. Captures stay out
of source control and distributed artifacts. Ordinary protocol logs contain
only counts and codec metadata.

For H.264, use `video-capture-once` instead. It captures up to 60 seconds,
16 MiB of payloads and 32,768 packets in `video-capture.json` with format
`relay-video-rtp-1` and codec `H.264`. The legacy HEVC capture remains supported.
The replay entry accepts both formats; `--snapshot /private/path/frame.png`
optionally saves the final decoded image. Captures and snapshots contain private
desktop pixels and must stay outside the repository.

Replay the capture locally from the repository, without contacting the Mac:

```sh
.cache/development-linux/nicotine apps/relay/replay.js --fg --close-after-replay "$HOME/.config/nicotine/relay/hevc-capture.json"
```

Omit `--close-after-replay` to keep the replay window visible. The source entry
uses Relay's actual depacketizer, decoder and OS WebView adapter. The diagnostic
page does not open sockets or read saved credentials. Optional `GST_DEBUG`
settings on Linux expose decoder selection and negotiation for this process.


## Audio transmission and Mac output routing

Apple high-performance playback authenticates audio RTP payload type 101 with
separate SRTP keys and decodes AAC-ELD-SBR. The viewer plays bounded PCM through
Web Audio. When playback is unavailable or disabled, the media offer requests
suppression of transmitted audio. This does not establish that the Mac keeps
using its local speakers; local output routing is a separate server/session
behavior. Standard VNC is an alternative to investigate without silently
changing the Mac's sound settings or desktop/session model.

### Audio path

Audio RTP follows the original path on every client OS: native UDP receipt,
WebView SRTP authentication/decryption using Web Crypto, native AAC decoding,
then WebView PCM playback. LibSRTP is not required or loaded. The 0.1.211 native
SRTP experiment was removed from maintained source after the user heard the
same artifacts; archived preview binaries still contain it.

The AAC decoder dependency is unchanged: AudioToolbox supplies decoding on
macOS; Linux and Windows require installed full FDK AAC with AAC-ELD-SBR support.
The WebView supplies cryptography and playback, not the AAC decoder. The app
bundles neither decoding library nor libSRTP.

The shared queue forwards available in-order packets immediately, retaining a
40 ms missing-packet wait and
120 ms age bound. PCM startup cushioning and independent audio/video timing
remain unchanged. The local audio channel clears its connection on close so
reconnecting can allocate a fresh decoder. Linux native decoder/WebView playback
and reconnect tests pass; native Windows/macOS client execution remains untested.

### Jitter timing diagnostics (0.1.213)

Five-second interval summaries appear in the existing per-user
`vnc-protocol.log`; they contain counts and timings, never audio, PCM samples,
keys or credentials. Existing event timers are reused. The measurements use each
stage's own monotonic clock; native and WebView clocks are not subtracted.
Since 0.1.238, enable Settings → Performance → Detailed performance logging to
collect these summaries. It defaults off, persists as `performanceLogging` in
Relay's `settings.json`, and applies to existing and new viewers without a
restart. Errors and connection/recovery records are always logged. The audio
buffer and key overlays have independent preferences and work with logging off.
`remote/diagnostics.js` shares the filtering policy between host and browser;
disabled audio timing collectors discard their interval state, compositor timing
callbacks stop, and Linux kernel timestamp collection is disabled. Re-enabling
starts new audio timing intervals instead of measuring the disabled period.
Linux kernel receive timestamps are the exception: their arrival gaps and
read delays use the same local realtime clock, never a browser/monotonic clock.

- `apple-audio-udp-timing`: native RTP read gaps and packet count. On Linux,
  `kernelArrivalGap` measures spacing between kernel software receive timestamps;
  `kernelToReadDelay` measures how long each packet waited before Relay read it.
  `kernelTimestampedPackets` confirms coverage; missing/truncated timestamps,
  failed clock reads and backwards timestamps have separate counters.
- `apple-audio-host-timing`: native window event timer gaps (normally about 20 ms).
- `apple-audio-browser-timing`: browser RTP/PCM arrival gaps, datagram queue wait,
  SRTP/packet handling duration, AAC send gaps, scheduled PCM
  cushion, underrun duration, queue/sequence drops and playback backlog drops.
- `apple-audio-decoder-timing`: native AAC input gaps, decode duration, blocks
  produced and failed PCM sends.

The `reason` field contains JSON with interval length, counters, and millisecond
averages/maxima plus counts above 40 and 100 ms. Interarrival gaps alone do not
prove network jitter: compare native timer stalls with UDP reads, then browser
arrival and timer stalls, before assigning a cause. Startup windows can contain
less than five seconds of actual audio. Decode duration excludes waiting for
input. Playback backlog drops are separate from packet queue drops.

Since 0.1.235, the Linux audio socket enables `SO_TIMESTAMPNS_NEW` and uses
`recvmsg()` in `js/nicotine/lan/receive-timestamp-linux.js`. Its reusable control
buffers follow the Linux 64-bit ABI; the native runtime is unchanged. A failed
enable operation logs `apple-audio-kernel-timestamp-unavailable` and retains the
ordinary receive path. macOS and Windows retain their existing read-gap metrics;
equivalent kernel receive timestamps are not implemented there. No packet
contents are added to the log and no additional polling timer is introduced.

A long kernel-arrival gap with short read delays places the stall before Relay's
socket servicing. This includes sender/network delays and local processing before
the kernel timestamp; it does not identify Wi-Fi or the sender by itself. Regular
kernel arrivals with long read delays instead identify local queueing after that
timestamp. These are software timestamps, not physical NIC arrival timestamps;
realtime clock adjustments can also affect them. Negative deltas are counted
rather than folded into timing averages.

Linux native validation: `build/linux/nicotine
tests/relay_kernel_timestamp_probe.js` sends two loopback datagrams 20 ms apart,
then leaves them queued. It verifies intact packets, a roughly 100 ms read delay
distinct from the arrival gap, and unchanged nonblocking empty-read behavior.

### Quiet audio sessions

The browser drains in-order AAC immediately. A sequence gap schedules a
single deadline for the remaining reorder window. After a full maintenance
interval without AAC and with no scheduled audio remaining, the viewer
suspends its Web Audio clock. The decoder and authenticated transport stay
connected. New AAC resumes the clock, and the first decoded block can be
scheduled before the audio device finishes resuming. **Play audio** is the
only playback switch. If the WebView blocks autoplay, ordinary keyboard or
pointer input in the viewer retries playback without consuming the event.

### Bounded audio latency and quiet recovery (0.1.234)

On Linux, the GTK viewer explicitly allows autoplay for its trusted navigation
in `windows/windows-gtk.js` (0.1.237). WebKit's default website policy permits
autoplay without sound and leaves a newly created AudioContext suspended after
Qt-to-GTK fallback. Disabling the older media user-gesture setting alone does not
resolve this. Qt already disables its playback gesture requirement; macOS sets
its native playback user-action mask to zero. Muting remains controlled by Relay.
`tests/test_relay_gtk_autoplay.py` reproduces default suspension in real WebKit
and verifies two fresh views start audio under the navigation policy, with no
user gesture. Native macOS and Windows playback were not retested for this fix.

Playback targets a 20 ms cushion. PCM delivery stalls can raise the recovery
target to at most 200 ms; it falls back at 80 ms per second as delivery settles,
without a two-second wait. Since 0.1.251, catch-up is gentle near the target:
5 ms of excess requests 0.5% acceleration and 20 ms requests 2%. Larger excess
ramps smoothly to 10% at 60 ms, so a large backlog can drain promptly without
using that aggressive rate close to the target. This uses Web Audio
playbackRate, so catch-up can briefly raise pitch as well as speed. After an
underrun, playback starts with only the base 20 ms padding: the delayed packet
burst itself supplies the recovery cushion. Adding the raised target before
that burst would inflate the queue and cause another avoidable cut.

The temporary flat 2% cap in 0.1.250 sounded better to the user but left too much
latency after bursts. The revised curve preserves the same startup cushion,
adaptive target, quiet trimming and emergency limit. Buffer and scheduling
tests verify contiguous playback and recovery below 40 ms within five seconds
after a large queued burst. This shared browser policy applies to Linux, macOS
and Windows; live playback validation was on Linux with a Mac remote.

Live Linux/Qt measurements with a Mac remote on October 8, 2026:

| Catch-up policy | Sample | Underruns | Average queued audio | Queue resets |
| --- | ---: | ---: | ---: | ---: |
| Earlier aggressive curve | 95.08 s | 41 | 40.3 ms | 1 |
| Flat 2% cap (0.1.250) | 70.05 s | 14 | 95.8 ms | 1 |
| Gentle curve with backlog recovery (0.1.251) | 95.07 s | 27 | 56.4 ms | 0 |

These sequential live samples used different packet arrival patterns; they are
not a controlled comparison. Queued audio excludes network and device latency.
Local kernel-to-read stalls still reached about 197 ms in the final sample, so
this curve does not eliminate the underlying stalls. Native macOS and Windows
clients were not tested. Local measurement artifacts are under
`build/experiments/relay-audio-catchup-251/results.json`.

After three consecutive near-silent blocks, whole quiet blocks may be omitted
while queued delay exceeds the base target. Every decoded sample must have
absolute amplitude at most 0.001 (about -60 dB full scale); faint sounds and
speech tails can therefore be trimmed. Quiet trimming runs before the emergency
queue reset so incoming silence does not cancel queued audible sound.

The actual scheduled queue, including the incoming block, has an emergency
ceiling of 250 ms. Ordinary 140–200 ms delivery bursts retain audible samples.
If a delivery burst would exceed that bound, existing sources are stopped at
the new start time and playback resumes from the latest block with the base
20 ms cushion. This deliberately skips older sound. An oversized block also
skips its oldest samples to fit. The currently playing source can continue until
the new start, but no old scheduled source plays past it. This bounds local
scheduling delay, not network, decoder or audio-device latency.

Diagnostics record `bufferTarget`, `scheduledAhead`, `playbackRate`,
`silentBlocksTrimmed`, `silentMillisecondsTrimmed`, underruns,
`playbackBacklogResets` and `backlogMillisecondsDiscarded`. Audio/video timing
remains independent; this is not AV synchronization.

Settings → Show audio buffer size enables a pointer-transparent overlay in the
live Mac viewer, including its reused crop window. It displays actual queued
Web Audio milliseconds, the adaptive target and whether Relay scheduled a
non-silent block within the last half second. It refreshes up to four times
per second on packet arrivals and during the one-second maintenance check. Neither number includes network or audio-device
latency. The preference defaults off and persists in Relay's `settings.json`
on Linux, macOS and Windows. The shared overlay was tested with a Mac loopback RDP stream.
Live Apple audio on macOS and Windows still needs a listening test.

Validation: `tests/test_relay_audio_buffer.cjs`,
`tests/test_relay_audio_scheduling.cjs`, `tests/test_relay_audio_overlay.cjs`,
`tests/test_relay_stacking_preference.cjs`, and `tests/test_relay.cjs`.

### Mac microphone and Meet echo testing

The user reports better playback after adaptive recovery, but other callers
complained about echo with the Mac mic and TV speakers. Variable playback delay
and quiet recovery trimming could affect echo-reference alignment; this is not
confirmed. The test must have a second Meet participant send known speech and
capture the audio returning through the Mac mic and Meet's processing. Raw mic
capture alone cannot assess Meet's cancellation. The proposed Mac diagnostic app
and HTTP service are not implemented. See
[the Mac agent handoff](../../../../docs/HANDOFF-MAC-ECHO-TEST.md).

### Continuous-sound recovery and display timing (Relay 0.1.222)

A reduced buffer target previously left continuous audible playback queued at
its old delay. After two seconds without an underrun or a delivery stall that
requires a larger target, future audible blocks now play up to 4% faster while
queued delay exceeds the target plus one block. Adjacent blocks remain
contiguous using their rate-adjusted duration. No audible blocks are removed by
this catch-up; pitch can rise slightly during recovery. Smaller stalls already
covered by the target no longer indefinitely postpone target decay. Quiet
trimming and the exceptional half-second backlog bound remain unchanged.

Where the browser supports requestVideoFrameCallback, the direct video
presenter reports apple-video-display-timing every five seconds of displayed
frames. It measures submission to expected compositor display, checks media
presentation timestamps for backward movement, and retains at most 64 timing
entries, never picture buffers. It excludes remote capture, network time and
physical display scanout. Canvas fallback has no equivalent compositor probe.

### Apple pointer-button mapping (0.1.256)

Apple's pointer mask assigns bit 1 to right and bit 2 to middle, unlike standard
RFB. `AppleRFB.sendControl` swaps those two bits before record encryption, retaining
standard masks in the shared viewer, overlay and ordinary VNC/RDP paths. Left,
wheel, coordinates and key events are unchanged. The protocol distinction is also
implemented by the interoperable reference client:
https://github.com/renegadelink/iShareScreen/blob/main/src/isharescreen/proxy/protocol/rfb.py

`tests/test_relay_apple_pointer.cjs` verifies both buttons, chords, release, wheel
bits and translation before encryption. Live Mac right-click confirmation remains
necessary; this change does not establish why Control-click failed separately.

Apple keyboard translation (0.1.538) lives in `keyboard.js`. Apple interprets
`0xffe7`/`0xffe8` as Option; Relay translates local Alt to these symbols. Command
continues to use Super. For printable keys, Apple's server derives modifiers from
the requested character: plain `b` loses Option, while the U.S. Option+B character
`∫` preserves it. The translator sends Option-produced characters and remembers
each press for matching releases, even when the modifier is released first.
Navigation keysyms remain unchanged. Already-composed macOS characters pass through.
Relay Remote's Android endpoint retains ordinary RFB keyboard behavior.

The character table currently targets the Mac's **U.S. input source**; other
remote input sources are not established by this change. Terminal must also have
**Use Option as Meta** enabled for word-navigation shortcuts. On Silvy this was
None; it was changed to Both Option keys through Terminal's profile UI. Live video
confirmed Alt+B in Codex moves to the beginning of the preceding word. No remote
scripts or terminal commands were used. The overlay shows transmitted keysyms,
including Meta/Option and composed characters, rather than claiming delivery.

`node tests/test_relay_apple_keyboard.cjs` checks modifier/character translation,
Command, navigation, composed input, release order and Android exclusion.
`tests/test_relay_apple_pointer.cjs` separately checks control-packet ordering and
encryption; raw `sendControl` intentionally does not reinterpret key packets.

### Capturing stall evidence without changing playback

With Detailed performance logging enabled and a live Mac media session, run:

```sh
python3 tools/capture_relay_stalls.py --seconds 60 --output .cache/relay-stalls.json
```

The read-only collector samples the rotating protocol log, retains fresh Apple
media timing summaries, and reports sample-weighted means, maxima and threshold
counts by computer and stage. It does not restart Relay, change buffering, or
record media/clipboard content. The first summary can include measurements from
up to five seconds before capture started. A missing stage is missing evidence,
not evidence that the stage did not stall. Five-second intervals are not aligned
across processes; maxima in adjacent summaries do not establish that the same
packet encountered each delay. Kernel arrival gaps versus kernel-to-read delay
separate pre-socket delays from local socket servicing; neither alone identifies
a network device or proves an audible glitch. Use reported playback starvation
alongside upstream measurements, and confirm with the user's observed symptoms.

Relay 0.1.291 also records `relay-phase-timing` while detailed logging is on.
App-owned wrappers time network polling, incoming window messages, preview
storage, desktop/clipboard polling, viewer ticks and their window/input work.
Only synchronous calls taking at least 40 ms are retained, with a bounded queue
of 64 events and a dropped-event count. Five-second reports include empty
intervals. The records include phase, nesting depth, completion wall-clock time,
wall duration, and (Linux only) current-thread CPU duration via clock_gettime.
No arguments are recorded. Nested durations overlap and must not be added.
Low thread CPU relative to wall time can mean blocking or preemption; high CPU
can include JS, native work and garbage collection, not necessarily the named
method's own instructions. Asynchronous operations are outside these spans.
Other OSes retain wall durations and report null thread CPU; native execution
of this instrumentation has only been checked on Linux.

Instrumentation uses extra clock reads and wrappers while enabled; a clean
logging-off comparison is needed before claiming a performance improvement.
The collector includes these phase records alongside existing audio/video
summaries. `tools/install_local_build.py SOURCE EXECUTABLE --watch` replaces a
watched executable without explicitly stopping or launching the application.

Dynamic resolution: the native viewer supplies its monitor dimensions
at startup and on fullscreen entry. Detached windowed remotes scale the image
locally without changing the requested remote resolution; Mac-reported
geometry updates do not resize their local window or initiate another request.
Requests use equal logical/rendered sizes at 1×.
Standard desktop-size and Apple display-layout changes renegotiate media while
keeping the authenticated control and input connection. The Mac can stop the
old stream after a resize, leaving keyframe requests unanswered. Changed codec
parameter sets reconfigure the decoder. During the bounded resize
transition, old-sized UDP pictures are discarded rather than treated as a
codec failure. Validate with `node tests/test_relay_apple_resolution.cjs`,
`node tests/test_relay_apple_decoder_resize.cjs`, and
`node tests/test_relay_apple_resolution_ui.cjs` (Playwright required).

### Relay Remote sender pause

Linux deployment 0.1.523 fixes interrupted reads in the optional audio kernel
timestamp collector. `recvmsg()` returning `EINTR` now leaves the connection open
and retries through socket readiness, matching the ordinary socket reader.
Previously this diagnostic-only path treated a signal interruption as a media
failure and reconnected an otherwise healthy Apple session. Regression check:
`node tests/test_relay_receive_timestamp.cjs`. Other platforms do not use this
Linux timestamp collector.

Only a server named exactly `Relay Remote [video-pause=1]` receives our version-1
video visibility extension (encrypted bytes `22 01 VV 00`). The capability marker
is removed from the displayed desktop name. Hidden viewers allow one bootstrap
picture, then request sender pause; showing the viewer resumes with a keyframe.
Ordinary Apple servers and older Android hosts receive no new commands and retain
the existing decoder-only pause. Visibility includes crop/window state and coverage
by another full-screen remote. Audio is not paused by this extension.
