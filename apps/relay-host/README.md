# Relay Remote — Nicotine Android host

## Development checkpoint after Play 0.1.94

The foreground service alerts once when sharing starts. Later updates to the
same notification, including reconnects and video pause or resume, stay quiet.
On Pixel 9a the development APK replaced the Play installation in place with
the same signing certificate. Android recorded one startup vibration and no
additional Relay Remote vibrations while Acer reconnected and resumed H.264.
This local build also includes the text clipboard changes described below.
Play 0.1.94 does not include these development changes.

## Android pairing (0.1.93)

The foreground service calls `adb/pair.js` on its background thread using
`Bridge.callWorker`. The APK contains the readable module graph in
`assets/pair.json`. The service passes the TLS-bound password, fresh random
seed and streams as Java references. The JavaScript SPAKE2 implementation
uses the shared TweetNaCl.js curve and hash functions and returns a byte array.
Android keeps the Keystore identity, TLS, packet framing and final AES-GCM
registration. Closing the socket interrupts a pending read. Pairing rejects
noncanonical and small-order points, zero private scalars and identity shared
points. The service requires a decrypted device GUID record with a nonempty,
terminated identifier before saving the paired state. JNI clears its primitive
array scratch copies on return, including on errors. JavaScript execution
does not guarantee constant timing or erasure of all internal copies.

Build the runtime with `python3 tools/build_android_runtime.py --abis arm64-v8a`
before building the APK. Run `python3 tests/test_relay_host_pairing.py` for 32
synthetic reference exchanges and `python3 tools/test_relay_host_pair_worker.py`
for the APK worker and packet framing on a connected ARM64 Android device.
The latter runs under adb shell without installing the APK or changing pairings.

## Viewer preemption

Only a viewer that completes account authentication and encryption negotiation can take over the display. Discovery probes leave the active session running.

When a new viewer replaces an existing session, Relay Remote sends an encrypted preemption notice if the existing viewer advertised support, then closes the old session. Older viewers receive the usual disconnect. The notice has a bounded send deadline so a stalled viewer cannot prevent the new connection.

Relay Remote now runs its UI, authentication, encrypted control protocol, media
packetization, capture orchestration and input mapping in Nicotine JavaScript.
Android's installed MediaCodec and JCA provide encoding and cryptographic
primitives through Nicotine's existing JNI bridge.
The app-owned Java boundary retains the foreground service, phone-local ADB/TLS
pairing, notification receiver and engine bootstrap. Kotlin and its standard
library are no longer compiled or packaged.

`app.js` uses Nicotine’s Android WebView directly. `sharing.js` owns status,
settings, credentials and pairing actions. The existing Android services and
activities live in `java/`. Nicotine supplies the intent, permission,
preferences and network bindings. `helper/main.js` runs in the user-authorized ADB
shell process. `protocol/` owns the wire format and `helper/` owns networking,
display/encoder orchestration and input. `js/nicotine/android/crypto.js` calls installed JCA.
The UI may close while the foreground service and sharing helper continue.
Existing package/component identities, `host` preferences, sharing credentials
and Android Keystore pairing identity are preserved. A tiny legacy Activity
forwards to the single real Activity, preventing competing Nicotine UI engines.

Build with `python3 tools/build_relay_host.py`. ARM64 is the default; request
`--abis arm64-v8a x86_64` for a local emulator test alongside ARM64. Release APKs contain ARM64 only. APK contents are
compressed. The default debug APK is for local development. Use `--release`
with the existing app signing key and certificate pin for website publication;
passwords are supplied through named environment variables. Never commit keys.
The source and engine hashes are recorded in BUILDINFO receipts.

The release icon adapts Relay's infinity mirror with a phone badge. The same
artwork appears in the launcher and app UI.

Version 0.1.42 was installed over the Pixel's development build without uninstall
or renewed pairing. Startup through both Activity names reused one UI engine;
WebView debugging was disabled, and desktop Relay authenticated, decoded and
presented H.264 video. `tools/verify_relay_host_release.py` records those checks
against the installed APK hash. This does not validate every gesture, rotation,
resizing or repeated unlock transition. TCL remains on the earlier host until
explicitly updated. Website publication uses `tools/deploy.py --app relay-host
--platform android --native-only --scanner-runtime build/linux/nicotine`.

Focused tests: `test_relay_host_js_protocol.cjs`, `test_relay_host_js_network.cjs`,
`test_relay_host_js_input.cjs`, `test_relay_host_capture.cjs`,
`test_relay_host_adb_java.py`, `test_relay_host_pairing.py`, and
`tools/test_build_relay_host_release.py`. The JavaScript protocol tests exercise
the unchanged desktop client; obsolete Kotlin-only protocol fixtures are removed.

## Historical Kotlin prototype notes (through 0.1.40)

The notes below describe the superseded implementation and its measured behavior.

Wireless debugging requires user consent and pairing. The app uses Android's
built-in TLS/crypto, including the public TLS key-export API available since
Android 12, and the JavaScript SPAKE2 implementation. No Shizuku installation
or bundled native TLS library is required. Private pairing keys stay in Android
Keystore; display preferences live in the app's private `host` SharedPreferences.

Build and install with the maintained standalone builder:

```sh
python3 tools/build_relay_host.py --install --serial DEVICE
```

The builder verifies the pinned D8 compiler, uses SDK API 35 and build-tools
35.0.0, and writes a debug APK under `build/android/relay-host/`.
It includes complete readable maintained and dependency source in APK assets.
Its development signer stays in `.cache/build/relay-host-kotlin/`; no release
signing or website publication is performed. Minimum Android version is 12.

Local development checkpoint, 2026-10-27: Relay Remote **0.1.38** is deployed
on the TCL T513V (Android 15) and Pixel 9a (Android 17). Phone-local pairing,
saved-identity startup, discovery and H.264 streaming have worked on both.
The TCL has exercised independent and mirror modes; Pixel mirror rotation now
reports the physical display's logical dimensions directly, avoiding stale
shell-context `Display.getRealMetrics()` orientation. Input obtains Android's
input service through its context rather than the removed static accessor.

Earlier TCL 0.1.19 checks verified mouse, keyboard, modifiers, dragging and wheel
with a separate synthetic app. Those results are historical, not a claim that
all input tests were rerun on 0.1.38 or on Pixel. Repeated Pixel rotation exposed
intermittent black pictures, so rotation is still under investigation despite
successful layout changes and decoder recovery. Audio remains unimplemented.
With Share clipboard enabled, the authenticated viewer exchanges plain UTF-8
text (up to 1 MiB minus 64 bytes) over encrypted control records. Android
clipboard access is subject to system policy. The helper removes its listener
on disable or disconnect. Images are skipped. The protocol test uses synthetic
text and a mock phone clipboard. Live clipboard access is unverified. Native macOS/Windows viewers were not validated here.

Android supplies the secondary launcher and system navigation on the trusted
display. In gesture-navigation mode, primary-button drags starting within 24
pixels of either side or the bottom invoke Android Back or Home on release;
a bottom drag held for 650 ms invokes Recents. Other input retains mouse behavior.
This avoids TCL ignoring injected swipe gestures on its secondary display.
The native Home key was verified; remote edge gestures need user confirmation.

Both display modes follow the phone screen's orientation. Independent mode
preserves the selected pixel count (2560 × 1440 becomes 1440 × 2560 in portrait);
mirror mode uses the physical screen's pixel dimensions and density. Rotation
resizes the capture surface and restarts the hardware encoder in the existing
authenticated connection. RTP source identity and packet counters continue
across encoder replacement. Independent displays keep projection rotation at
zero so dimension changes do not also turn the picture sideways.

Opening Relay Remote starts sharing once pairing and Wireless debugging are
available. Swiping away the Activity keeps its foreground service running;
the menu's Quit command stops it. Display-setting changes start a replacement
helper. That helper discovers older instances by their exact command line,
shell UID and process start time, kills them, and permits up to one second for
kernel resource release before opening the listener. No PID is hard-coded.
Helper startup failures and their stacks are saved in private diagnostics.

Open Relay Remote to share. It advertises **M2 · Relay Remote** on the TCL
and the corresponding device-name prefix on Pixel. Its `_rfb._tcp` advertisement
includes the `relay-android` profile and Apple/H.264 connection hints; desktop
Relay uses those hints instead of treating this host as ordinary VNC. For manual
configuration, select **Apple**, an available **H.264** decoder and port **5902**.
The phone's `Login: name / ****` control opens a name/password dialog; these
are sharing credentials, separate from Mac or phone login. The Wi-Fi address
appears in the app.

The platform surface feeds Android's built-in `MediaCodec` directly; no
`ImageReader`, CPU framebuffer copy or base64 carries production video. The TCL
uses `c2.mtk.avc.encoder`: baseline H.264 4:2:0, an 8 Mbps bitrate request, no B
frames, one-second keyframe interval, and a 30 fps ceiling. These are settings,
not a sustained frame-rate or latency benchmark. Media uses AES-CM-256/HMAC-SHA1
SRTP, with authenticated/replay-protected recovery feedback on UDP 5902 and
video on UDP 5903. The TCP control channel also uses 5902. Only one viewer owns
the encoder; disconnecting detaches its surface and preserves the desktop.

Mouse and keyboard injection stays in the user-authorized shell helper, targeted
to the virtual display. Android 13+ gets an independent display group; Android
14+ gets independent focus. No AccessibilityService is used. Ordinary Latin
keyboard input and standard navigation/modifier keys are covered; not every
Unicode character has a mapping in Android's virtual keyboard. Android reserves
some Meta shortcuts before app dispatch; the historical TCL test compares that
behavior with the native Android input command. Pixel pairing and streaming
success does not establish support for every Advanced Protection configuration.

Android's built-in TLS uses an Android Keystore
RSA key configured for Conscrypt's raw private-key operation; the original
restricted-padding key could not complete the TLS handshake.

Offline regression checks (no phone actions), rerun successfully for this
checkpoint:

```sh
python3 tests/test_relay_host_pairing.py
node tests/test_relay_host_js_protocol.cjs
python3 tests/test_relay_host_adb_java.py
```

These cover SPAKE2 agreement and wrong-code rejection, SRP authentication,
encrypted control records, H.264 negotiation and authenticated/replay-protected
media feedback.

The real Settings/notification pairing tool is
`python3 tools/test_relay_host_pairing.py --serial DEVICE`. It requires explicit
user cooperation with Wireless debugging and the notification's pairing action;
it enters the one-time code without printing or retaining it. Outcomes stay in
`.cache/relay-host-pairing.json`. Private `diagnostics` SharedPreferences hold
status and the latest helper failure stack; no pairing code is stored there.

Live tools are development helpers, not a validated current end-to-end suite.
In particular, **do not run `tools/test_relay_host_startup.py` unchanged**:
it searches removed Start/Stop buttons and an obsolete display name, so its
running-display safeguard no longer applies. `tools/test_relay_host_input.py`
also needs updating because it restores a removed `.DesktopActivity` launcher.
Their old results are retained in versioned evidence, not advertised as current
checks. The reconfiguration tool is only applicable to independent mode, where
the DPI selector is enabled. Live video capture requires an already-running host:

```sh
node tools/test_relay_host_video.cjs --serial DEVICE
```

The video check receives a live encrypted stream, assembles pictures using
Relay's existing JavaScript, and checks the captured bitstream with installed
FFmpeg/ffprobe. Those executables are development-test dependencies, not Android
host dependencies. Captures and reports stay under `.cache/relay-host-live-*`.
The historical input check installed a temporary Kotlin probe on the virtual
display and drove it over encrypted RFB. Its synthetic 150 kB clipboard archive
checked that unsupported transfer data was drained without desynchronizing
subsequent input; clipboard contents were not retained or logged.

To check the captured first picture through the actual browser decoder code:

```sh
PLAYWRIGHT_MODULE=/path/to/playwright CHROME=/path/to/chrome \
  node tests/test_relay_host_video_decode.cjs .cache/relay-host-live-video
```

This uses Relay's unmodified Qt/FFmpeg-compatible software preference and SPS
policy in an isolated Chromium instance. It verifies decoding and canvas output;
it is not an end-to-end test of the running Relay window or a latency benchmark.
This recorded-picture check previously passed on the installed Linux decoder;
it does not establish current live rotation behavior or native macOS/Windows parity.

See [the Android host feasibility notes](../../docs/RELAY-ANDROID-HOST-FEASIBILITY.md) for measured TCL limits and the
remaining protocol/capture work. This prototype is not a validated release.

## Pixel mirror wake checkpoint — 0.1.40

Pixel-only 0.1.39 diagnostics established that an encoder stopped at 425 frames
for over 143 seconds across doze and wake, despite a valid capture surface and
continuing authenticated feedback. Input still reached the unlocked phone.
Version 0.1.40 recreates the mirror encoder and input surface on a known source
display transition from a non-ON state to ON. It preserves authentication, input,
and RTP/SRTP ordering. Initial ON does not restart capture; an accompanying size
change uses the existing resize path instead of restarting twice.

The Kotlin build and Pixel installation succeeded. A real wake invoked the new
path and resumed sustained encoded output in the same session. Confirmation that
the unlocked desktop replaces the lock screen, including repeated cycles, is
still pending. TCL remains on 0.1.38 and has not validated this change. Five-second
Logcat records tagged `RelayVideo` report frame/byte counts, output stage and age,
feedback count, display state, and surface validity without credentials or pixels.

### Hidden-viewer video pause (0.1.54)

Relay Remote advertises `Relay Remote [video-pause=1]` in ServerInit.
Supporting viewers send the four-byte encrypted control `22 01 VV 00`, where
`VV` is 0 to pause video and 1 to resume. Older viewers need not send it.
Pause detaches the encoder surface and releases MediaCodec, retaining the
virtual display, authenticated connection, input, media keys and RTP counters.
Resume starts an encoder with a requested keyframe; resizing while paused updates
the layout without starting video. One initial picture is allowed so a hidden
viewer can finish connection setup and supply a tile preview.

The encrypted device response advertises `mediaRenewal: true`. A replacement
H.264 offer (0x1c) drains queued pictures and feedback, retires the old keys
and starts a fresh RTP sequence with the new keys. The authenticated control
connection, display, input and UDP sockets stay in place. A hidden viewer
remains paused until it resumes.

The setup button uses Set up remote access/Remote access ready. An explicit Android certificate
rejection clears stale pairing state. Successful pairing returns to the existing
Relay Remote Activity through the authorized shell helper; ordinary reconnects
do not foreground the app. The persistent Screenshots folder grant is retained.

### Java bridge review (0.1.55)

Removed the unused individual screenshot-picker Activity, its manifest entry,
JavaScript bridge method, and message action. Pairing uses the persisted
screenshot-folder grant; sharing a screenshot into Relay Remote remains supported.
The exported MainActivity redirect remains for existing installed shortcuts.

The remaining app-owned Java has these responsibilities:

- HostService, receivers, screenshot Activities and folder watcher own Android
  component lifetimes, notification replies, and background callbacks. They must
  continue when the JavaScript UI engine is closed.
- LocalAdb and AdbIdentity own worker-thread TLS, certificate/key storage and
  pairing. The Java cryptography implementation supports that worker path.
- HelperBootstrap loads Nicotine in the authorized shell process, before the
  JavaScript helper can run, and pumps its Android event loop.
- PairingScreenshot performs bitmap access, font-template rendering and OCR in
  the screenshot worker. Moving its loops into the UI engine would couple
  background pairing to an open UI; per-pixel JNI calls would also add overhead.
- HostState, SharingIdentity and DesktopAdvertisement provide state/credentials
  and discovery to the service as well as the UI. Sharing credentials retain
  their existing preferences and defaults.

No additional Java-to-JavaScript move simplified this architecture without
introducing another service-owned engine or cross-thread callback machinery.
The wire protocol, capture/input helper and UI already run in JavaScript.
No runtime or generic Android host changes were made in this review.

### Sharing reconnect (0.1.56)

When an authorized helper/ADB session ends unexpectedly, the service retries
after five seconds while sharing is wanted. A new NSD connection-port update
can restart it sooner. Explicit pairing rejection requires pairing; Stop and
Quit prevent retries. Completion from an old replaced helper cannot restart or
clear the current one. This addresses the missing restart after a disconnect;
Pixel sleep/wake behavior still requires device verification.

### Viewer media failure cleanup (0.1.57)

A rejected media-send promise previously escaped into Capture.poll, triggering
helper-wide shutdown. Session cleanup awaited that same rejected picture and
could prevent shutdown from closing the listener, leaving new viewers stuck in
a handshake. The frame callback now handles send failure at the owning session:
it closes that viewer and settles the picture chain, allowing encoder cleanup
and subsequent connections. Late frames from a closed session do not transmit.

`node tests/test_relay_host_picture_failure.cjs` covers rejection, encoder cleanup
and late frames. Signed 0.1.57 installed on M2 over USB: Relay authenticated again
and reported a fresh decoded H.264 keyframe; the phone reported streaming.
Pixel away-and-return behavior remains unverified. This was a direct development
install, not an automatic-update test.

### Remote access setup (0.1.74)

The UI reports ready only while Wireless debugging is enabled and the helper
has reported that it is listening. Saved pairing alone is not readiness.
Setup preserves the user's instruction text and varies the screenshot-folder
sentence according to the persisted grant. Resolution and Density controls and
labels are disabled and gray in Mirror phone mode.

Both the setup button and menu open Settings through ScreenshotFolderActivity.
The Activity checks for the Wireless debugging intent and falls back to Developer
options; manifest intent visibility declarations allow this check. There are no
phone-model branches. Setup also obtains the folder grant when needed and arms
its screenshot watcher. The menu only opens Settings.

Explicit setup remembers that the user should return to Relay Remote. After
saved access starts sharing, or a screenshot pairs while sharing already runs,
HostService uses a separate authenticated loopback ADB shell command to bring the
existing Activity forward. It does not restart the sharing helper. Ordinary
background reconnects do not foreground the app. Successful setup stops the
folder watcher so its timeout cannot replace the success status. Failures remain
visible without declaring access ready.

Version 0.1.74 was built, signed with the retained development certificate, and
installed/launched on M2 over USB. Previous fresh-pairing cycles and menu Settings
launches were observed working on M2. The revised saved-access return path still
needs a user setup cycle; Pixel has not been updated with these latest changes.
These are local development deployments, not website or Play releases.

### Screenshot recognition

The screenshot matcher is in `java/com/thingcontrol/relayhost/PairingScreenshot.java`.
Java-only device verification remains available through
`python3 tools/test_relay_host_screenshot_ocr.py --serial DEVICE`.


### Pixel 9a update — 0.1.75 (2026-10-29)

Built with the retained signing certificate and installed over Pixel 9a's 0.1.54
using `tools/build_relay_host.py --release --install --serial DEVICE` and the
existing signing configuration. Android confirmed installation of 0.1.75 and a
successful Activity launch. No data or pairing reset was requested. This brings
the reconnect, failed-media cleanup and remote-access setup fixes above to Pixel.
The new input change maps XF86Back to Android KEYCODE_BACK for the Android Relay
viewer. `node tests/test_relay_host_js_input.cjs` covers ordered press/release,
selected-display targeting and released-key state. A live end-to-end navigation
check of this newly installed host was not performed. This was a direct device
update, not a website/Play publication or automatic-update test.

### Play identity — 0.1.76 (2026-10-29)

The user requested the Android application ID `com.thingcontrol.relayremote` to
match Relay Remote. The website APK and Play app now use that ID. The existing
83ec app signing certificate and separate 5ee Play upload certificate are retained.
The internal Java namespace remains `com.thingcontrol.relayhost`; component intents
use the installed application's actual package, independently of Java class names.
The shell helper identifies its owning package from its actual installed APK.

Android treats the previous `com.thingcontrol.relayhost` package as a different
application even with the same signing certificate. No physical installation,
old user data, or original Play draft record is removed by this source change.
A new installation needs its own authorized setup; an old installation should
only be retired after the user chooses the migration. The two copies must not
share the same listening port simultaneously. This rename does not change Relay
viewer's `com.thingcontrol.relay` identity or existing desktop connections.

### Wireless debugging name

Relay Remote advertises its ADB public key as `relay-remote@android`. The comment
is a display name, separate from the RSA public-key bytes. Existing installations
reuse their Android Keystore key and pairing; the historical private key alias
is retained for that purpose. New keys use the certificate subject
`Nicotine Relay Remote`. Android may retain the name recorded when a device was
first paired until that pairing entry is replaced; the app does not silently
forget or recreate a working pairing to change its label.

## Roadmap: helper startup without Wi-Fi

- Investigate enabling legacy ADB with `adb tcpip 5555` through an already
  authorized connection, then using `127.0.0.1:5555` from Relay Remote to launch
  or restart its helper while Wi-Fi is off and cellular carries remote traffic.
  Confirm on Pixel 9a and other supported phones that the listener survives
  Wi-Fi shutdown; determine reboot and Developer options behavior. This is a
  proposed fallback, not implemented or verified. Preserve existing pairing
  and keep the detached helper independent of the launch connection.
  Reference: https://android.googlesource.com/platform/packages/modules/adb/+/HEAD/docs/dev/adb_wifi.md
