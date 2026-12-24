# Relay on iOS

The entry `../app.js` selects `../mobile/app.js` on Android and iOS. That component
owns the host list, saved logins, connection lifecycle, browser protocol engines,
and touch presentation. Android retains its JNI discovery/storage adapter;
`window.js` extends the existing `IOSWebViewAdapter` with app-owned behavior.
No runtime or platform host entry changes are required.

Tap a host to connect and show its remote; returning to Hosts disconnects it while
keeping a remembered login. The always-visible
hamburger contains Hosts, Keyboard, Connection, Disconnect, Fit desktop and the
existing app actions. Pinch zooms locally;
plain drag pans locally; tap clicks the coordinate under the finger; tap then a
second touch and drag holds the remote button. Fit desktop resets zoom and pan.
RDP remains visible but unavailable. Desktop tile layouts, edge strips, crops and
detached windows are not part of this mobile presentation.

`RelayDiscovery.framework` is a separate app-owned provider built from
`discovery.m`, included in the reviewed component assets and source-hash checks.
It uses Foundation Bonjour browsing (`_rfb._tcp`, `_rdp._tcp`), TXT `connection=apple`,
local-interface checks and asynchronous system DNS. It queues JSON data for the JS
adapter to poll; it never enters JavaScript from a native background thread.
Discover restarts browsing; close stops browsing and suppresses late DNS results.
Like the existing Android path, destinations currently require IPv4; IPv6-only
remote networks are not supported by this implementation.

The initial iOS identifier is `com.thingcontrol.relay`; existing desktop identities
and Android package names are preserved. Hosts and remembered credentials are
stored in this app's sandbox NSUserDefaults under `relay.hosts`, independent of
executable location. Remembering a login has the same semantics as Android;
credentials are stored in the app sandbox, not a Keychain migration. Ordinary
operation does not log passwords or desktop content. Local Network privacy text,
Bonjour declarations and local-network ATS policy are in the manifests.

Networking reuses the shared nonblocking socket/WebSocket bridge and Relay's
existing VNC and Apple protocol engines. Generic JS socket interop selects Darwin
ABI constants and an iOS CFSocket main-run-loop readiness adapter; no socket is
owned or closed by that watcher. The bridge listens only on loopback and uses its
existing process-private capability URLs. Remote TCP and Apple UDP destinations
come from selected/saved hosts. Apple codec support is detected in WKWebView;
Auto falls back to Zlib if WebCodecs H.264 is unavailable. Only OS libraries are
required, with no additional runtime dependencies.

Portable checks from repository root (Node is a test tool, not an app dependency):

```
node tests/test_relay_mobile.cjs
node tests/test_relay_mobile_network.cjs
node tests/test_relay_mobile_controller.cjs
node tests/test_relay_android_gestures.cjs
node tests/test_socket_events_ios.cjs
python3 tests/test_relay_mobile_modules.py --scanner /path/to/host/nicotine
```

Native acceptance is pending: full Xcode/iOS SDK, provider compilation and signing,
Local Network permission grant/denial, real Bonjour discovery, saved-login relaunch,
WKWebView loopback WebSocket policy, VNC and Apple authentication/media, touch,
rotation and suspension/resumption on a device. Portable tests are not evidence of
those native outcomes. Production runtime reuse must pass the maintained iOS
source-hash gates; do not bypass them. No IPA was built, installed or published as
part of this implementation.
