# Relay on Android

Relay is the viewer (`com.thingcontrol.relay`); Relay Remote is the separate host
(`com.thingcontrol.relayremote`). No Wireless debugging or Accessibility setup is
needed to view a remote. Mobile Relay connects only while viewing a desktop;
returning to Hosts or leaving the app disconnects it while keeping a remembered
login. Hosts in the always-visible hamburger menu returns to the list; Android
Back sends XF86Back while viewing a desktop. Relay Remote 0.1.75
maps this to Android Back. On the list, Back dismisses a dialog/menu or exits.

`../mobile/app.js` owns discovery results, saved credentials, connection creation and retries.
`../mobile/view.js` owns the list, dialogs, touch/keyboard input and selection. Both use the
existing desktop VNC/RSA-AES and Apple browser protocol/decoder components. The
app requests video only for the selected visible session. No desktop layout,
edge strips, crop or detached
windows are involved. Orientation changes resize the page without recreating the
Activity or dropping sessions.

`window.js` uses the shared Android WebView adapter, private SharedPreferences,
and pure-JS JNI discovery (`discovery.js`, `dns-worker.js`). Android DNS-SD discovers `_rfb._tcp` and
`_rdp._tcp`; DNS resolution runs off the UI thread and queues results for Nicotine.
There is no Android LAN sweep or WS-Discovery yet. Add host accepts an address or
hostname. Saved credentials are private app data, not included in discovery/UI
list messages or logs. A remembered connection starts when its host is selected.
The options control on each host opens its connection dialog without connecting.
Discovery
names and server errors render as text, never HTML.

`../mobile/network.js` uses the shared Android Looper socket adapter and Relay's existing
binary loopback WebSocket bridge, including peer-bound Apple UDP media sockets.
Only registered routes are reachable, with private per-route tokens. Android JCA
provides secure random tokens and RFC 6455 SHA-1 in the shared JS WebSocket adapter.
The installed Android WebView supplies rendering, WebCrypto and WebCodecs.

## Initial support and limitations

- VNC: Raw, Hextile, ZRLE and the desktop password/RSA-AES authentication paths.
- Apple / Relay Remote: existing account authentication and H.264/Zlib/HEVC paths.
  Availability comes from the installed WebView. The connection dialog offers
  4K (3840 × 2160), 2K (1920 × 1080), and Fit (the usable phone viewport).
  Android requests software H.264 for 2K and Fit because the Pixel 9a hardware
  decoder stalled on Silvy's portrait stream. 4K retains `no-preference` so the
  installed WebView can choose hardware. The software path can use more CPU.
  A captured portrait sequence decoded in software, but long-running live
  playback and the separate media-socket closure still need verification.
- RDP appears as unavailable; no Android RDP backend is included yet.
- Audio, clipboard and multi-display selection are not exposed in this first UI.
- Touch press/drag, hardware keys and a visible software-keyboard control are present.
  The remote image does not identify text fields, so use the keyboard control to
  enter a password on a remote login screen. Pinch and pan use the full remote
  view, and zoomed desktops can be dragged past the viewport edge.
  This is an initial phone interaction model, not a full desktop gesture parity
  claim. A remote OS may not assign meaning to the XF86Back key.

## Build and install locally

```
python3 tools/build_android.py --app relay --prebuilt \
  --scanner-runtime build/linux/nicotine --abis arm64-v8a
ANDROID_SERIAL=DEVICE python3 tools/install_android_development.py relay
adb -s DEVICE shell am start -W -n com.thingcontrol.relay/org.nicotine.android.HostActivity
```

APK: `build/android/relay/relay-arm64-v8a-debug.apk`. This is a local
signed debug build, not a website or Play release. The Android port begins with
the app's existing 0.1.425 metadata; desktop artifacts have not been rebuilt.

## Verification

M2 discovered both local Relay Remote Android devices and both Macs. The debug
WebView reported a secure loopback context and available WebCodecs. A controlled
VNC server verified handshake, a full decoded frame, pointer press, Android Back,
Hosts breakout and retained authentication when reopening the remote:

```
ANDROID_SERIAL=DEVICE python3 tools/test_relay_android_viewer.py
```

The fixture uses temporary ADB reverse routes and dummy pixel data, never a real
remote's credentials or input. Network adapter mocks also cover bounded queues,
backpressure, partial connect, timeout, EOF and cleanup. Actual Apple video and
RSA-AES interoperability need device sessions; they are reused paths, not claimed
as verified solely by the VNC fixture. Pixel and desktop platform runtime checks
remain outstanding for this port. Build module graphs verify both desktop and
Android entry points; desktop source remains in `../desktop.js`.

Local services are excluded from normal discovery and automatic connections by
checking their IPv4 address against this device's network interfaces. The menu's
**Connect to self** action opens the discovered local service explicitly for
loopback testing. These test connections are never saved or automatically retried.
This prevents the Android viewer from competing with another viewer for its own
Relay Remote host's single session.

Touch gestures control the local viewport: pinch zooms from fit size up to 8×,
and one-finger dragging pans without sending remote pointer input. A stationary
tap sends a remote click. Mouse dragging retains remote input. **Fit desktop**
in the menu resets local zoom and pan. Zoom applies to the whole presentation
surface, including the Apple video element. Gesture checks:
`node tests/test_relay_android_gestures.cjs`.
Tap, then touch again within 350 ms near the same point and drag to send a remote
mouse drag. Releasing or cancelling the second touch releases the remote button;
adding a second finger releases it and switches to local pinch zoom.


Checkpoint recorded 2026-10-29: the development viewer was built and installed on
M2 using the existing runtime. Synthetic VNC checks covered pixels, pointer input,
Android Back, Hosts breakout and reopening an authenticated session. Gesture
checks cover local pan/pinch, tap-to-click, tap-then-drag and cancellation. Native
rotation is handled by the app manifest without restarting its Activity. The
H.264 probe now allows WebView to select hardware/software rather than requiring
4K hardware support. No actual H.264 remote session was verified on M2.

Normal discovery excludes local interfaces; deliberate loopback tests use
Connect to self. A previous saved self-connection competed with Acer because
Relay Remote permits one viewer. Updating M2 removed that self entry; Silvy
reconnected. Desktop-only Relay work present in the shared development worktree
was excluded from this Android checkpoint. macOS and Windows were not rebuilt.

The mobile controller, page and network transport now live in `../mobile/`,
shared with iOS. Android retains `window.js`, `discovery.js`, `dns-worker.js`, its manifest
and compatibility entry modules. Existing touch gestures and styling are retained.
