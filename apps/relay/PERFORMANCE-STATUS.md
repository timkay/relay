# Relay performance and recovery status

Source audit: October 20, 2026. These findings distinguish implemented controls
from evidence that an observed problem is resolved.

## Offscreen desktops

Ordinary VNC viewers now defer incremental framebuffer requests to at most one
per second while hidden. Initial full updates are immediate. Returning to a
viewer releases a deferred incremental request immediately and restores the
existing one-update-ahead pipeline. Every received update is still decoded and
applied in order, so CopyRect and compression state remain valid. Occasional
updates continue supplying tile previews. A hidden source with an open crop
continues at normal speed so the crop does not become sluggish.

The policy is shared by Linux, macOS and Windows viewer JavaScript. It is not a
network rate cap: an already requested large framebuffer can finish after hiding,
and a server can send unsolicited updates. No additional full-size framebuffer is
retained. A static server may hold an incremental request until pixels change.

Apple compressed video and the private RDP stream remain unchanged. Those paths
need protocol-specific pacing that preserves video references, native session
state and audio. Merely skipping decoded reference pictures is not safe. Their
offscreen network/decode reduction remains pending. Native validation on all
three platforms remains pending; the current check uses a synthetic clock.

## Steady-state audio/video

Mac RDP pixel delivery now sets descriptor-level nonblocking mode after the
private viewer handshake. A local Darwin Unix-socket probe reproduced a large
send blocking despite `MSG_DONTWAIT`; explicit `O_NONBLOCK` avoids that stall.
The worker includes a WinPR writable event only while a pixel packet is pending,
so partial writes resume on socket readiness instead of waiting another 5 ms.
RDP events retain priority, and the existing single-packet backpressure remains.
The event owns a duplicate descriptor because WinPR closes its descriptor when
the event is released. Native socket fill/drain/wake/cleanup checks pass on Mac;
Linux native validation and an interactive post-change latency check remain pending.

The code already has bounded audio reordering and packet ages (`audio-queue.js`),
adaptive PCM recovery and quiet-block trimming (`audio-buffer.js`), contiguous
scheduled blocks and source cleanup (`audio.js`), bounded compositor writes and
older-frame suppression (`video-presentation.js`, `media.js`). The current audio
startup cushion is 20 ms, recovery target caps at 200 ms, and scheduled audio is
bounded at 250 ms. Older checklist notes describing zero-delay or 40 ms startup
do not describe the current code.

Opt-in phase wall/thread-CPU timing, audio delivery timing and video compositor
timing provide evidence for stalls. Packet-loss/keyframe recovery exists and idle
desktops do not count as stalled merely because no picture changes. These are
implemented mitigations and diagnostics; they do not establish that sustained
jitter, all stalls or A/V synchronization problems are resolved. Audio is
scheduled by local Web Audio time; there is no common remote audio/video playout
clock establishing synchronized presentation.

A concrete startup hang was corrected during this audit: decoder timing JSON
previously cancelled the audio readiness deadline before the decoder was ready.
Only readiness or failure now clears that deadline. Missing readiness therefore
times out, allowing video startup to continue through its existing audio-failure
handling. This does not claim to explain steady-state stalls.

## Connection errors and first-key blanking

Automatic connection retries, selected-codec recovery and error feedback exist.
Transient RDP transport failures have retryability classification; authentication
errors can still stop retries. Improving all connection errors is not a concrete
unfinished implementation without a reproducer and expected message.

First-key screen blanking remains unverified: first-frame gating prevents showing
metadata as a picture, but is not evidence that the reported input-triggered
blanking cause was diagnosed. No live reproduction or native experiment was
performed for this audit.

## Focused checks

Run from the repository root:

```
node tests/test_relay_background_updates.cjs
node tests/test_relay_audio_handshake.cjs
node tests/test_relay_audio_buffer.cjs
node tests/test_relay_audio_queue.cjs
node tests/test_relay_audio_startup.cjs
node tests/test_relay_audio_scheduling.cjs
node tests/test_relay_video_presentation_timing.cjs
node --experimental-default-type=module tests/test_relay_stall_timing.mjs
node tests/test_relay_rdp.cjs
node tests/test_relay_rsa_flow.cjs
```

These synthetic protocol, scheduling and cleanup checks passed. No build,
deployment, runtime modification or app restart was performed by this audit.
