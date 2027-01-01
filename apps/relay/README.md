# Relay

The desktop client owns connection policy in `connections/`, viewer presentation
in `windows/`, workspace routing in `workspaces/`, and protocol handling in
`remote/` and `rdp/`. Android and iOS use the same `mobile/app.js` and
`mobile/network.js`. Their platform windows retain discovery and lifecycle
behavior specific to Relay.

Nicotine supplies the platform APIs for desktop clipboard access, LAN interfaces,
keyboard capture, screen edges, FreeRDP library loading and media decoding.
Relay chooses when to capture input, which connection may receive clipboard
data and which decoder to use. The RDP bridge keeps its private clipboard
packet format in `remote/clipboard-packets.js`.

## Logging

Detailed diagnostics use shared Settings → Debugging. Relay declares Connections,
Media, Windows and Input categories in its own `resource.json`; All supports
partial selection. Category choices remain per-app while the detailed-logging
master can follow the all-apps setting. Startup and errors are always recorded.
The shared `application.log` appears at the location shown in Settings; the
bounded `vnc-protocol.log` retains the same filtered protocol entries for replay
diagnosis. Logs contain stage/counter summaries, not credentials or typed text.

## Reconciled desktop clipboard support

Hyprland text reads use installed `wl-clipboard` while a separate remote
viewer is focused. GTK image reads, including Apple PNG transfer, remain
available. Reads are bounded, asynchronous and timed out; see
[clipboard adapters](../../js/nicotine/clipboard/README.md).

Native RDP runs on Linux, macOS and Windows using the shared desktop transport
and OS secure randomness. It supports text clipboard alongside existing cursor
shapes and dynamic resolution. Auto prefers Native RDP, and active tiles
report the actual selected implementation. See [Native RDP](rdp/javascript/README.md).

Online Tailscale peers are probed for VNC/Apple on 5900, RDP on 3389 and Relay
Remote on 5902, plus saved custom ports. Each port has its own service ID;
disconnected saved peers are reprobed. During connection and viewing, discovery skips the
peer across its active socket, saved routes and authenticated device addresses.
A phone can replace its Tailscale peer record with an authenticated device ID.
A banner probe on another route can displace the viewer on older hosts. `tests/test_relay_tailscale_discovery.cjs` covers the
cross-platform discovery logic; no new native discovery test is claimed here.

## Persistent crop windows (0.1.528)

Actual crops and their fullscreen desktops have separate native windows. One
live WebView, connection and decoder move between those windows; the covered
crop remains mapped at its existing position with the Relay theme background
while paused. There is no second remote connection or continuous image-copying
stream. Closing a crop
while its full desktop is active closes only that crop. Whole-display windowed
remotes retain their existing presentation behavior.

The crop's **1:1** action resets native pixel size and places the image where
that region appears in the fullscreen desktop. Later resizing remains available.
Qt and GTK expose it in the title bar; Windows and macOS currently expose it at
the top-right of the crop content alongside their OS title bars.

Isolated native GTK and Qt checks exercise repeated transitions with a single
live browser context, stable crop geometry, and closing the inactive crop.
Windows/macOS adapters require native host validation. The tests live in
`tests/test_relay_crop_transition.cjs`, `tests/test_relay_crop_shells_gtk.cjs`,
`tests/test_relay_crop_shells_gtk_native.js`, `tests/test_relay_qt_shells.cjs`, and
`tests/test_relay_qt_crop_shells.py`.

## Restored Qt crop sizing (0.1.527)

A restored crop waits for its requested content size before treating viewport
events as user resizing. Qt reports the size it applied after fitting the crop
inside the available desktop; replies from an earlier crop transition are ignored.
Intermediate hidden-window and header-layout sizes cannot replace the saved crop
geometry. The sizing regression test covers initial restoration, screen limits,
and returning from the full desktop. Live pointer alignment still needs confirmation.

## Apple video silence recovery (0.1.526)

After 30 seconds without authenticated video, Relay requests a keyframe to check
the stream, including while its view is hidden. Continuing video traffic prevents
these probes. A complete authenticated picture answers the probe without turning
offscreen decoding back on; audio/control traffic and incomplete pictures do not.
Intentionally paused Relay Remote transmissions are excluded.

If no picture answers within six seconds, Relay renews the media session over the
existing authenticated control connection, preserving the codec and current
visibility. A hidden replacement validates its first keyframe without decoding.
If renewal cannot establish media within its startup deadline, the whole
connection retries using the same codec. Media renewal can briefly interrupt audio
because Apple negotiates its audio and video together. Normal periodic endpoint
announcements do not reset a healthy stream.

The detailed Media log records `apple-video-health-probe`,
`apple-video-health-response`, `apple-video-health-renewal`, and
`apple-video-media-ready`. Deterministic coverage is in
`tests/test_relay_apple_video_health.cjs`; native platform and long-running Mac
behavior still need live confirmation.

## Preempted remote sessions (0.1.487)

A Relay Remote host that supports preemption tells the displaced viewer that another viewer connected. Relay stops automatic retries and shows the reason; the user can connect again. Older hosts close the connection without this notice and retain the ordinary retry behavior.

# Current local development checkpoint — 0.1.414

Remote video now pauses when its window is hidden or minimized. A fullscreen
remote also pauses the other remote windows it covers, including crop and
windowed-phone presentations; returning locally resumes them. A visible crop
continues to need its source video. Audio remains connected and playing.
VNC pauses framebuffer requests; RDP uses FreeRDP graphics suppression. Apple
video remains authenticated on the wire, preserving RTP sequence state and
independent audio, but decoding and presentation pause after the initial picture.
Resuming Apple video requests a fresh keyframe. Its remote transmission is not
paused because no verified macOS video-only pause command is established.


Recent presentation fixes: every native show request now starts a new browser
entry, even when the page retained an older visible state. Native entry resets
keyboard capture and rejects delayed acknowledgements for off-screen windows.
This repairs the stale active-viewer state that suppressed local red edge strips.
Qt crop windows explicitly request a render after exposure and crop-layout
acknowledgement, including when their size is unchanged. Repeated-entry and crop
sizing checks pass; the initial black-crop symptom still needs user confirmation.

A separate resize freeze was observed with Qt's render thread waiting on an
NVIDIA GPU fence. Vulkan and software-compositor experiments were reverted;
0.1.413 uses the original graphics configuration. That GPU stall remains open.


Relay's JavaScript Linux build has been rebuilt in place; the existing process
automatically reloads it. This checkpoint is local, not a website publication.
Native macOS/Windows execution remains deferred.

**View** and edge-strip entry use edge mode only when a chain of usable
strips leads back to Local. Orange wake strips count. If a link is missing,
Relay opens the same session in a regular window. Once a viewer is open,
moving tiles or losing or restoring a neighbor leaves its presentation alone.
The next **View** or edge entry checks the route again.

Window geometry is saved separately
under `relay/windows/<id>/window.json`, with stable IDs in
`detached-windows.json`. Closing the window keeps the session; **View** reopens it.
The titlebar's screen-shaped **1:1** control restores native pixel size. Remote
windows have no hamburger menu. Linux Qt windows support proportional resizing
from every edge/corner; ordinary GTK, macOS and Windows adapter paths retain
their own native handling. Native macOS/Windows parity is untested.

A detached Android whole-display window follows current framebuffer dimensions
immediately. Quarter-turn updates swap content dimensions, preserve its scale,
and update the aspect constraint; native adapters add their titlebar separately.
Pixel's Android host now reports logical physical-display dimensions rather
than shell-context metrics. Repeated rotations have nevertheless produced
intermittent black pictures; successful keyframe recovery logs do not establish
that visible pixels are correct. This remains an open issue.

Connected media sockets can share the same local UDP ports for different remote
IP addresses, allowing TCL and Pixel streams together while the OS filters each
peer. Discovery reuses a saved tile when a confirmed MAC moves to another IP,
including before authentication, preserving layout and saved connection state.
Conflicting observed MACs prevent stale address aliases from claiming a tile.

A Mac audio dropout remains under investigation. Evidence showed a local decoder
WebSocket closing; **0.1.408 adds event diagnostics, not a demonstrated fix**.
Protocol logs record transport closure, viewer display errors and completed
window slides. Native timer phase/error diagnostics distinguish stalled window
polling from a connection failure. Logs live in the per-user Relay directory
(`~/.config/nicotine/relay/` on Linux); private failure reports live beneath
`diagnostics/`. They exclude passwords and clipboard contents. The video
"keyframe displayed" message currently records successful submission to the
browser video writer, not independently confirmed compositor scanout.

The notes below describe earlier features and their original validation scope.

Relay 0.1.288 supports local edge strips and fullscreen remote viewing on
Omarchy's native Wayland session without installing gtk-layer-shell. Its small
Quickshell helper uses Qt Wayland, both included in the current upstream
[Omarchy base packages](https://github.com/omacom/omarchy/blob/master/install/omarchy-base.packages).
The helper exchanges edge state and pointer events over a private Unix socket;
losing Relay closes its strips. Helper failures report an error without blocking
View. No desktop configuration is changed.

Native window sliding is an explicit adapter capability (`supportsWindowSliding`).
New adapters default to immediate fullscreen transitions without window-move
calls. macOS, Windows, and Qt/X11 opt in; GTK uses its position capability.
Native Wayland viewers request fullscreen on the output containing Relay.

Linux reverse discovery asks the system resolver and, on a miss, calls the
local Avahi daemon over D-Bus with a three-second timeout. Both operations are
asynchronous. If neither service has a name, the tile keeps its numeric address.

Remembered credentials and automatic connections survive reloads. Relay reads
`passwords.json` in its per-user settings directory (on this Linux host,
`~/.config/nicotine/relay/`) and reconnects without another password prompt.
A watchdog and the Quickshell edge helper are child processes, not additional
Relay instances. Password values are not included in these diagnostics.

Validated locally on Pinky/Omarchy: the packaged resolver returned tkay.local
for 192.168.68.108; `python3 tests/test_relay_wayland_edges.py` verified all four
strips on the laptop and virtual 4K outputs, hiding, and owner-disconnect
cleanup. The user confirmed the Mac remote display works. Synthetic pointer
activation was inconclusive, so full edge-entry/return behavior still needs a
live check. Other Wayland compositors, macOS, and Windows were not retested.
This is a local development build; website/download publication was not run.

Saved passwords are never populated into the connection dialog's password
field. It shows eight fully opaque dots and retains the credential for
connecting. The eye is enabled only for newly entered text; closing the dialog
clears that text and returns the field to masked mode. This applies to desktop
and mobile dialogs. The desktop browser flow is tested; mobile installation
validation remains pending.

Version 0.1.273 adds **Share clipboard**, enabled by default in preferences.
Plain text moves in both directions between the local clipboard and the active
remote. Local changes are checked once a second, with a snapshot when entering
or switching remotes. Background remote sessions cannot replace the clipboard.
The preference persists with Relay settings. Clipboard contents are never saved
or logged. Apple screen sharing and RDP support Unicode; classic VNC is Latin-1.
Images/files are not transferred; text is bounded to 1 MiB minus 64 bytes.

Version 0.1.307 processes received Apple clipboard archives asynchronously
without pausing the protocol parser. One decode runs at a time; only the newest
waiting copy is retained, and obsolete results cannot replace a newer clipboard.
Disabling sharing or closing the session invalidates pending results. Oversized
archives are drained and skipped without disconnecting. Outgoing clipboard
messages still share the ordered control stream with keyboard and pointer input.
The shared JavaScript change applies to Linux, macOS and Windows; this revision
was built locally on Linux only. `node tests/test_relay_apple_clipboard.cjs`
checks progress during delayed decoding, latest-copy ordering and session cleanup.

The app owns GTK, Win32 and NSPasteboard adapters; the runtime is unchanged.
Linux native and isolated Wine tests pass, along with browser and protocol tests.
Real Mac and Windows clipboard exchanges remain unverified. See the
[Mac handoff](../../docs/HANDOFF-MAC-RELAY-CLIPBOARD.md) for native validation,
build/deploy commands and expected behavior.

Version 0.1.268 protects restored crop dimensions from delayed desktop viewport
reports on GTK, Windows and macOS, matching the existing Qt restore guard.

Version 0.1.267 prevents browser and decoder subprocesses from inheriting Relay
sockets. Closing a Mac session now releases its UDP media ports for reconnects.

Version 0.1.253 removes the tile footer status link's fixed 90px reservation.
Protocol text and connection status share the available width and stay on one
line; RDP · FreeRDP remains visible. Longer labels truncate with hover details.
This is shared HTML for Linux, macOS and Windows. Browser layout checks cover
Failed, Connected, Connecting and Unavailable; Linux auto-reload deployed the
change. Native macOS and Windows have not been tested for this revision.

# Relay — remote desktops

Windows 0.1.102 uses frameless, fixed edge strips and retains the main window's
native DWM frame without custom clipping. Its caption requests dark mode where
supported. The Windows WebView adapter passes high-bit popup styles explicitly
as 32-bit values. The user confirmed the improved Windows framing.

Windows executable replacement previously closed Relay and then crashed while
disposing remote WebViews, before the reload monitor could launch the new copy.
The shared WebView2 adapter now closes each controller once, destroys its native
window before releasing COM references, and skips bounds/position notifications
after controller closure. This is an app adapter fix; the existing runtime is
unchanged.
macOS, GTK and Qt use separate native lifecycles; native execution on those
platforms was not tested for this revision.

The offline Windows regression opens a main WebView and child viewer, replaces
the executable, and checks cleanup, a new process, and preserved command-line
arguments. It uses temporary profiles and no remote desktop connection:

```powershell
$env:NICOTINE_CONSOLE_RUNTIME = 'work/ci-36910225276/nicotine.exe'
python -m unittest tests.test_webview_reload_windows tests.test_app_reload.AppReloadTests.test_embedded_executable_replacement
```

Relay’s arrangement window has no OS titlebar. Drag its header to move it;
use the upper-right menu for settings, About and Quit. Nicotine’s shared custom
chrome supplies resize edges. The shared page and infinity-mirror logo use purple, pink,
blue and mint accents while keeping desktop previews and edge markers clear.
The tile area fills the space below the header without page scrollbars as the
window resizes. Keyboard tile focus remains visible; dropping a tile with the pointer does not
focus it. Window geometry and preferences continue using the existing storage.

The Linux Nicotine UI was rebuilt, automatically reloaded, and visually inspected;
the user confirmed the post-drop rectangle was gone. JavaScript syntax checks passed.
Native macOS/Windows GUI operation remains unverified. No broader test suite was run for this
visual change.

Arrange 16:9 computer tiles around the local computer. Tiles show the hostname,
latest known IP, reported screen resolution, protocol and connection status.
**Connect** opens a dialog for the saved name, address, port and password.
Connecting saves an edited address across launches and discovery. Dragging follows the pointer smoothly;
a snapping drop preview marks the destination. Arrow keys move a focused tile.
The arrangement automatically centers occupied tiles with at least a small portion
of the adjacent empty slots visible. It refits after drag/drop, keyboard placement,
discovery, and window resizing, reducing tile size only when necessary to show all
occupied tiles together. Status updates retain the current view. Discovery runs
automatically at startup, every 30 seconds, and after focus/network recovery.
The menu offers **Scan now** and **Add computer…**. The grid keeps its centering
and drag navigation without displaying scrollbars.

Hostnames and resolved IPs are separate. Each connection/reconnection reports
the numeric destination returned by the OS resolver, including failed TCP
attempts. That address takes priority over discovery while the session exists.
Relay quietly discovers advertised services and queries saved `.local` names
and correlates discovery records by MAC address. Startup and subsequent saves
remove unconfigured duplicate advertisements while retaining the configured
tile's ID, position, backend, credentials and expected server key. Distinct
ports, conflicting identities, active sessions, saved credentials and crop/display
records are preserved; sharing an IP alone does not merge computers.

New Apple-compatible endpoints default to Apple HP when their RFB greeting is
`RFB 003.889`, regardless of port. Relay Remote also advertises
`connection=apple` and `profile=relay-android` through Bonjour. Later discoveries
can upgrade an unconfigured tile's default, but do not change a user's saved
mode. The greeting identifies the Apple protocol family; login still verifies
the required authentication support. Android performs its greeting probe on a
worker with bounded socket waits. Mac, Windows and Linux share the desktop
discovery implementation.

Relay queries saved `.local` names
at startup, every 30 seconds, after regaining focus and when the browser reports
the network online; focus/network triggers are limited to once per five seconds.
Connect also queries the saved `.local` name. Other DNS names resolve through
the normal connection path. No network scan or extra blocking DNS lookup is
added. Named connection targets stay names as their IP changes.

`computers.json` retains the last resolved address and timestamp, bound to the
saved host. Offline tiles retain that IP with its last-resolution time on hover;
unknown addresses show `IP unknown`, rather than repeating the hostname.

Nicotine names the local tile after the machine and uses its current desktop
wallpaper behind a readable text overlay. It checks the operating system's
wallpaper preference every two seconds, loading a new local image when the path
changes. GNOME settings, AppKit desktopImageURLForScreen and Windows desktop
wallpaper preferences supply the paths. JPEG, PNG and WebP are supported up to
8 MiB. A deep teal background marks the active local computer when no image
is available. Relay reads wallpaper locally and never captures the local
screen for this tile.

Remote tiles use the most recent desktop preview, sampled from the existing
decoded canvas every ten seconds when frames have changed. A separate
192 × 108 canvas fits the entire desktop without stretching; it produces a
small JPEG with a dark overlay to keep tile text readable. The tile keeps its
previous pixels until the next JPEG has decoded, then draws onto the same small
canvas without clearing it or replacing its CSS background. Login and desktop
changes replace the preview during the session. The last image remains after
disconnecting and is restored on launch from `previews.json` beside
`computers.json`. Removing a computer deletes its saved preview. These private
images stay in per-user settings and are never included in app bundles.

**Scan now** finds advertised VNC/RDP services on the LAN. Only VNC
connects today. You can add an address manually. Computers are saved in
`computers.json` beside the stable per-user app window settings. Passwords are optionally remembered for startup connections. Standard VNC uses its eight-byte password key even though the dialog
accepts longer passwords; traditional VNC traffic is unencrypted.

Nicotine keeps its layout/settings WebView in place and creates a separate
WebView per connected remote. Each remote runs its own RFB parser and canvas.
Its VNC bytes travel over a binary WebSocket to Relay's QuickJS-owned native
TCP connection. Desktop data and input no longer cross the WebView's script
bridge as base64. Only occasional tile thumbnails use that text bridge. A private, temporary loopback URL identifies each viewer's
selected computer. Native socket notifications drive reception and writes;
the UI poll remains for animation, status and timeout housekeeping.
Connected computers automatically enable red edge strips wherever their tiles share a side with the local tile. A sleeping Mac has an orange strip that wakes it. Both sides of its shared boundary are orange in the arrangement grid. Tiles touch and have square corners. Diagonal tiles do not share an edge; reach them through a side-adjacent connected computer or use View in their connection dialog.

Small red native windows mark those local desktop edges. Hover for half a second
to open its remote. A matching strip drawn in that remote's WebView slides with
the desktop to its return edge, giving the illusion of one strip. Connected
neighbors have onward strips. Changing the layout updates strips immediately.
A strip moved beneath a stationary pointer waits for a fresh touch.
Remote strips retain a six-pixel red line with a twelve-pixel hit area inside
the displayed image. Clicking a strip switches immediately without requiring
an initial move into the image; hover switching still requires that departure
to prevent an accidental second switch during entry. This behavior is shared
by the Mac, Linux and Windows viewers.

The “Show local always-on-top apps over remote desktops” preference permits
floating local windows, rather than normal local windows. On Mac the remote
stays at floating window level when that preference is enabled and above
floating windows when disabled. The preference does not affect crop windows.

Remote desktops slide over the stationary local desktop. Desktops that fit use
native resolution; larger desktops scale down to fit while preserving their
aspect ratio and showing the entire image. Smaller desktops leave local space
visible around them. Scaling is local to the viewer and does not change the
Mac's display mode or reduce VNC network traffic. Pointer coordinates map back
to the original framebuffer. Tiles update and save the server's reported
resolution as soon as it arrives, including later display changes.
Ctrl+Shift+Escape returns to the local desktop. While a remote is visible and
focused, Nicotine captures the keyboard so Windows/Super acts as Command on a
Mac and Alt acts as Option. Function, navigation, keypad, lock and available
media keys are forwarded too. Capture ends on return, loss of focus, disconnect
or quit; held remote keys are released. The native escape handler returns
locally without waiting for the remote WebView to handle that keystroke.

Linux uses a keyboard-only GDK grab and a per-window XWayland shortcut-inhibition
request. Windows installs a low-level keyboard hook only during capture and
passes input through when another window is foreground. macOS uses AppKit window
events and key equivalents, temporarily disabling local app switching. Native
callbacks queue keys for the existing 20 ms host poll; no keystrokes are logged.
OS-protected shortcuts remain reserved, and a compositor can refuse capture.
GNOME keyboard priority is granted specifically to Relay remote windows. The old KVM input/clipboard and monitor
preview panels remain removed; no InputCapture portal or libei is used here.
Native macOS/Windows behavior is not yet exercised.

External dependencies: Linux GTK3/WebKitGTK and X11. The default XWayland path
positions borderless windows explicitly. Native Wayland strips need
Quickshell and a compositor supporting layer-shell; GNOME uses XWayland.
On Linux, the Apple encoding menu lists optional Qt WebEngine / Chromium H.264
first. A hidden Qt 6 view checks the installed QML launcher, WebEngine imports,
and X11 platform plugin at startup, with a five-second deadline. The entry stays
visible but disabled while checking or when unavailable; its tooltip explains
why. Auto skips unavailable entries. An explicit saved decoder remains selected.
Known software decoders and previously saved decoder choices also remain in the
list when missing; installed incompatible or disabled H.264 factories are gray.
A decoder that fails during negotiation becomes gray for that connection, with
the failure reason on hover. A fresh Connect clears those temporary failures.
No package is installed automatically. Typical distro packages are `qml-qt6`,
`qml6-module-qtquick`, `qml6-module-qtquick-window`, and
`qml6-module-qtwebengine`; Relay uses their installed dependencies rather than
bundling Qt/Chromium. `NICOTINE_QML` can select a different installed QML launcher.

The grid remains GTK/WebKit. Each Qt remote uses a separate QML process through
a Relay subclass of the framework's `QtWebViewAdapter`. `RemoteWindow` retains
shared connection and slide behavior; Linux selects its GTK or Qt session
adapter. A private loopback WebSocket carries bounded window messages. Video
keeps the existing binary transport and decodes in Chromium. The Qt window uses
a per-window X11 keyboard grab, released on return, loss of focus, disconnect,
or exit. Qt launch/decoder failure advances to the existing implementation
fallbacks. Tile protocol tooltips use the same implementation descriptions as
the encoding menu. This Qt session path is Linux-only; Windows and macOS
client work is deferred.

On Linux, a dedicated 16 ms GLib timer drives edge-window motion. Relay defers
the clipboard snapshot until the slide finishes. On Acer, two entries into
tkay took 333 and 335 ms against a 320 ms target. Before the change, one
entry took 1,523 ms, including a 1,284 ms gap between movement steps. Native keyboard capture
starts at arrival so Ctrl+Shift+Escape can return before a busy viewer responds.
Qt X11 code alone owns movement and fullscreen; QML no longer receives slide
coordinates. Input waits for the receiving WebView to report the full viewport,
and transitions leave the local cursor in place, including at arrival and return. The normal
local arrow is explicitly requested in both the page and GTK window.

During fast scrolling, the Apple viewer requests a fresh keyframe when decoding
falls behind. It can keep presenting decoded pictures while waiting. Under
load it skips eligible non-reference pictures and presents the newest decoded
picture at repaint. After a keyframe, Relay waits for the decoder to catch up
only within 100 ms of the last draw. At the next available repaint it can show
the newest decoded picture from that keyframe onward even if input continues.
Relay batches wheel events while preserving scroll distance.

The Apple viewer allows 25 ms for each missing packet sequence and checks
incoming packets before declaring the 128-packet reorder window full.
Video progress logs count skipped sequences, authenticated late arrivals and
full-window gaps. A skipped sequence alone cannot identify where loss occurred.
When visible playback requires a keyframe, Relay checks again after 300 ms
and allows one early retry if still waiting. Routine requests stay limited to
one per second. Run `node tests/test_relay_apple_reordering.cjs` and
`node tests/test_relay_apple_video_health.cjs` to exercise these cases.

macOS uses AppKit/WebKit/CoreGraphics/QuartzCore. Windows needs an installed
WebView2 Runtime and the component-declared loader. Libraries remain external.
The local WebSocket handshake uses installed GLib, CommonCrypto or Windows
BCrypt; no additional server process or package is required.
Native macOS/Windows viewer and strip behavior still needs platform testing.

Run `build/linux/relay --fg`,
`build/macos/relay --fg`, or `build/windows/relay.exe`.
Runtime-free source is `bundle/relay.nic`. The menu provides Always on top,
Start at login, About and Quit. Window geometry and saved computers survive
moving/rebuilding the executable; live connections end at exit, and remembered passwords reconnect at startup.

See the
[platform handoff](../../docs/HANDOFF-RELAY-REMOTE-DESKTOP.md).

## Roadmap

Saved per-connection reduction and automatic Retina compensation are implemented;
add enlargement beyond the current 1×–4× reduction choices. Preserve aspect ratio
and input alignment. See the
[connection scaling roadmap](../../docs/ROADMAP.md#relay-connection-scaling-and-retina-compensation).

The local binary WebSocket server and native socket notifications now live in
[the reusable framework transport](../../js/nicotine/websocket/README.md).
Relay supplies authorized destinations, Apple media sockets, VNC diagnostics and
retry policy through app-owned callbacks. Linux packaging and launch completed;
macOS and Windows native execution remains deferred.

Improve the display transition after remote login. When the server clears or
replaces its desktop, use a neutral solid gray background while the new desktop
fills in, avoiding the current disappearance and distracting partial redraw.
Framebuffer initialization and explicit resize/reset events now clear to gray.
The experimental Apple path also recognizes user-session and display-layout
transitions. Smooth handling of unannounced clears on ordinary VNC remains open;
ordinary incremental updates and legitimate black pixels retain their meaning.

Nicotine Relay 0.1.105 discovers computer presence separately from remote
sharing: mDNS workstation, device-info, SMB, SSH/SFTP and Apple disk announcements
join VNC/RDP discovery. Results merge by hostname into existing tiles, preserving
saved identities, credentials and placement. Saved .local hostnames are queried
even without services. After a five-second scan window, a visible host without
VNC/RDP announcements shows **No sharing**, with its last-seen time on hover.
The connection dialog explains enabling sharing or configuring a port manually.
An existing connection keeps its selected endpoint. Discovery uses the DNS-SD
[service enumeration query](https://www.rfc-editor.org/rfc/rfc6763#section-9).

Local 0.1.297 refreshes discovered display names from advertised workstation or
device-info service names, preserving capitalization independently of DNS keys.
Presence-only announcements can refresh an existing remote tile's display name.
Hostname-only replies do not replace a known service name. Names are labels;
the refresh retains the saved ID, credentials, endpoint and layout. This shared
JavaScript change is installed locally on Linux; broad testing, other platform
builds and deployment are deferred.

Desktop Relay also checks `127.0.0.1` ports **13390–13399** on each discovery
pass, including **Scan now**. It skips ports already in use by a local RDP
viewer and resumes checking them after disconnect. An RDP negotiation reply creates a tile such as
**RDP tunnel 13390**. The probe sends no credentials. Start the SSH forward
on the computer running Relay and keep it open while connected. Saved tiles
can remain after a tunnel closes. Mobile Relay does not support RDP.

Other computers that announce nothing and have no saved .local name still need
**Add computer…**; this is not an exhaustive network inventory. IPv6-only
presence and additional discovery mechanisms remain future work. The shared
Nicotine logic applies to all OS adapters. Native Windows/macOS execution
remains deferred. Linux packaged and
reloaded before documentation. No tests or sharing-toggle experiments were run.

Apple Screen Sharing uses the Mac's built-in service, RSA-SRP account
authentication and encrypted control records. The connection dialog offers
**Apple at 1×** and a Mac account field. Account passwords are separate from
VNC-password authentication and bound to the saved endpoint, mode and account.

Relay requests a virtual display matching the viewer's local monitor
in physical pixels, with equal rendered and logical dimensions (1×). Fullscreen
and workspace viewers retain that request. Detached windows and source crops
scale the image locally; resizing them does not resize the remote desktop. Mac-reported
geometry changes update the image without resizing the local window or sending
another resize request. Returning to fullscreen requests the monitor size again.
Dimensions are rounded down to even pixels and bounded to 16 megapixels.
Video geometry changes renegotiate media and reconfigure changed codec
parameters while retaining the control connection. Local display-scale preferences
remain presentation-only. The live Linux/Qt H.264 connection delivered
1920 × 1080 after requesting this laptop's size; protocol and browser tests
cover subsequent resize requests. Native macOS and Windows are untested.
See the [Apple component notes](remote/apple/README.md).

Relay prefers H.264 4:2:0 over SRTP/UDP with installed
WebCodecs decoding. Linux lists installed decoder implementations separately
in the encoding dropdown, with names on hover. On the current NVIDIA system,
the order is FFmpeg, OpenH264, NVIDIA H.264, Zlib, then HEVC. System-disabled
experimental factories are excluded. Other enabled hardware factories precede
the software choices. FFmpeg uses explicit no-reorder headers; OpenH264 retains
its reference-selection correction. Decoded pixels stay inside WebKit. No codec
is installed or bundled; FFmpeg availability means its GStreamer plugin, not
just the command-line program. Missing codecs are skipped, and Zlib uses the
WebView's built-in decompressor.

Auto follows the listed order. Explicit choices are tried first, followed by the
remaining implementations in listed order. A failed decoder reconnects with the
next choice; transport failures retry the same choice. Exhaustion stops instead
of cycling. Each Linux viewer gets an isolated decoder selection at launch, so
existing connections keep their implementation. On macOS/Windows the options
represent the WebView's hardware/software preferences; the actual engine is
chosen by the OS. Work on those native apps is currently deferred.

Since 0.1.242, the shared native host retries a higher-priority failed decoder
after one minute of stable fallback playback. Each decoder's retry delay grows
from 1 to 2, 4, 8 and at most 15 minutes after repeated failures. Five minutes
of successful playback resets that decoder's failure history. Explicit encoding
preferences and unavailable decoders are respected; manual Disconnect cancels
recovery, and a fresh Connect resets the history. The existing window tick runs
this policy, without another timer or watchdog.

Switching reconnects the computer's single bridge stream. It retains the current
session password in memory (including when Remember password is off), restores
crop records and the previously visible desktop, and returns to fallback if the
trial decoder fails. An ordinary transport failure after the selected decoder
has produced video still uses normal network recovery. No additional connection
or decoder library is installed. Seamless parallel handover is not implemented.

Validation: `node tests/test_relay_decoder_recovery.cjs` exercises fake-clock
backoff, failed trials, session-only credentials, preference ordering, window
restoration and disconnect; `tests/test_relay.cjs` checks the reconnecting UI.
A live Linux/Mac test terminated the Qt viewer, observed GTK fallback, and
verified automatic Qt H.264 recovery with Web Audio running after the one-minute
wait. The reconnect interrupted playback for about eight seconds. Native macOS
and Windows execution remains untested.

The encoding dropdown remains beside Connection without widening the dialog.
Preferences
are saved per computer and connection mode in `computers.json` as `encodings`;
missing or invalid preferences default to Auto. Changing encoding automatically
reconnects an active connection and closes the dialog. The active session
retains its password in memory for this replacement, including when Remember
password is off; that does not enable disk storage or startup connection.
Disconnected computers only save the choice and keep the dialog open. Port sits
beside the hostname with a hover label.
Media socket failures retry video. A fresh Connect clears Auto's failed-codec
history and negotiates again. Logs identify the actual reason for Zlib.
Resolution remains 4K; chroma subsampling reduces color detail.
HEVC 4:4:4 is available explicitly, as Auto's last choice after Zlib, and
for the HEVC capture diagnostic. Both use the same immediate canvas drawing.
Decoder buffering, draw cost, sustained loss recovery and native macOS/Windows
validation remain. The earlier NVIDIA path held several pictures even with
`optimizeForLatency`, so hardware decoding alone did not solve latency.
Preserve ordinary VNC support for other servers. Use
[iShareScreen](https://github.com/renegadelink/iShareScreen) and its
[reverse-engineered protocol documentation](https://github.com/renegadelink/iShareScreen/blob/main/docs/apple_vnc_rfc.md)
as protocol references. See the [HEVC capture and replay notes](remote/apple/README.md#hevc-media-and-local-replay)
for the current evidence and decoder requirements.

Also planned: an RDP backend and remote virtual displays matching the local
display size on other platforms.

## Existing validation

Before the latest tile/settings redesign, isolated Linux/VNC checks exercised
separate WebViews, native entry strips, return/onward strips, exact pixels,
ordinary keyboard input and layout updates. Protocol tests cover RFB 3.3–3.8,
Apple's 3.889 greeting, None/VNC password authentication, Hextile, Raw, CopyRect and
DesktopSize. Native TCP checks passed on Linux and Windows/Wine. The user
requested building/running subsequent UI changes without further test runs;
those changes await interactive feedback.

Remembered passwords live in `passwords.json` alongside Relay settings, separately
from `computers.json`. They are bound to the saved host and port and reconnect
when Relay starts. Changing the endpoint prevents reuse of its previous password;
removing the computer deletes its password. Uncheck “Remember password and connect
at startup” and connect to forget it. Storage is local plaintext, with atomic
owner-only (0600) files on Linux/macOS and inherited user-folder permissions on
Windows; it does not use an encrypted OS credential vault. Remembered connections
retry after transport failures and handshake timeouts, including when Screen
Sharing is restarted. Retries begin after two seconds, back off to at most thirty
seconds, and read the saved password again for each attempt. Disconnect or Remove
cancels retries for the current launch. Authentication and protocol errors stop
for manual correction. Reconnecting does not open the remote screen automatically;
its edge strip becomes available again when the desktop is ready.
Red strips also mark usable shared sides between connected tiles.
Changing the connection type disconnects immediately and cancels pending retries.
Disconnect leaves the dialog open; its actions are View, Remove, a flexible gap,
Connect/Disconnect, Cancel. Clicking its backdrop dismisses it and clears the
password field. The local SPA suppresses GTK's Ctrl+/ and Ctrl+\\ select/unselect
aliases; Ctrl+A and remote-session keyboard forwarding retain their behavior.

Display size is saved per computer and connection type in `computers.json`.
Auto uses the received backing/logical dimension ratio when available. For VNC
without that metadata, a framebuffer exceeding 3840 × 2160 (in either orientation)
defaults to 2× reduction; otherwise Auto uses 1×. This is a presentation heuristic,
not a measured Retina ratio. Explicit 1×, 2×, 3× and 4× settings override Auto and
display at 100%, 50%, one third and 25% before any additional fitting.
Aspect ratio, pointer mapping and return-strip placement follow the displayed
image. This changes presentation without requesting a new remote resolution.
The native viewer window still covers the monitor. Clicking the transparent
margin outside its scaled desktop returns locally while keeping the connection.
Tiles show the attempted connection type in italics while it is being
established, such as Apple · H.264, Apple · HEVC or Apple · Zlib, then show the actual encoding
normally once the first image arrives.

`vnc-protocol.log` beside the settings contains a bounded protocol summary:
negotiated RFB version, authentication type, desktop dimensions, received bytes,
frame/rectangle counts and input event counts. It contains no passwords, pixel
payloads or key values. The remote window takes native keyboard focus when its
slide finishes, and a connection is offered for entry after its first full frame.

The local tile shows a `.local` hostname only after an asynchronous mDNS response
matches its LAN IP; otherwise the actual machine name and numeric IP remain.
This advertises an address, not proof that VNC is enabled on the local machine.
First-frame transfer has a separate two-minute limit after authentication, with
Connected on the tile and loading progress with received megabytes in the status panel while it arrives. On X11,
remote windows use a dock-type overlay to cover the full monitor rather than
being constrained to the panel/dock work area; native focus is granted on entry.

VNC choices are **Auto, ZRLE, Hextile, Raw**. Auto advertises ZRLE before Hextile
and Raw; explicit choices advertise the selected encoding plus RFB's required
Raw fallback. CopyRect is an auxiliary operation, not a separate codec choice.
The server determines the actual encoding, shown on the tile. ZRLE uses one
continuous zlib stream and lossless 64-pixel tiles; no codec library is bundled.

The infinity-mirror logo beside Relay and the packaged app icon share the
maintained vector source `icon.svg`. `icon.png` is its 256-pixel raster rendering
for native packaging; Linux librsvg/Cairo was used to render it. Both app entry
points embed the SVG locally, with no external image request. The mirror recedes
toward an offset upper-right vanishing point. The standard Nicotine cigarette,
glowing ember and smoke sit in the lower-right corner.

The status panel shows cumulative received megabytes, current receive Mbps,
average receive Mbps and frame rate. Current Mbps and fps use approximately
one-second intervals and drop to zero while idle. Frame rate counts decoded
video pictures drawn or completed VNC framebuffer updates, not monitor refreshes.
Average receive Mbps remains
received framebuffer-transfer bytes × 8 divided by active transfer time, excluding
idle time between updates. The protocol log retains these rates for diagnosis.
QuickJS encodes received socket data and RDP cursor pixels with its built-in
Base64 encoder on all three desktops. Relay reads up to 64 KiB per chunk
and spends up to eight milliseconds per poll to keep the UI responsive.

Remote entry now slides the native WebView window itself; the canvas stays fixed
inside it. Fullscreen coverage is enabled at arrival and disabled before return.
Free positioning of remote windows requires X11 or XWayland; Qt viewers use
a separate display connection. The main window uses native Wayland on Wayland
desktops and shares standard GTK presentation with Inspector. macOS and Windows adapters have equivalent
positioning paths but this revision has only been built and launched on Linux,
without tests.

TCP writes now flush immediately when the WebView posts outgoing protocol/input
messages, with a 2 ms GUI work budget and queued retries for blocked sockets.
TCP_NODELAY prevents TCP from holding small input packets for coalescing. This
transport change is shared across Linux, macOS and Windows;
only the Nicotine Linux build was rebuilt and launched, without tests.
# Rendering settings

The current Linux checkpoint is Relay 0.1.132. The header explicitly directs users
to the edge of their screen, rather than an edge in the arrangement UI.

Settings → **Performance → Detailed performance logging** is off by default.
Enable it to record audio, video, packet and tile-preview timings for troubleshooting.
The preference persists in `settings.json` and applies immediately to current and
future viewers. Disabling it stops detailed collection, including Linux kernel
receive timestamps and compositor timing callbacks. Error and connection/recovery
logs remain enabled; overlay preferences are independent. The policy is shared by
native and browser code in `remote/diagnostics.js`. Linux operation, native timestamp
toggling and browser/preference regression tests passed. Native macOS/Windows
GUI operation was not tested for this change.

Relay’s **Settings… → Relay → Diagnose** includes two Linux rendering overrides.
Both default off. **Disable GTK acceleration** selects software rendering.
**Force GTK acceleration on NVIDIA** overrides WebKit’s driver restrictions
and uses shared-memory transport. Forcing acceleration can cause hangs or
crashes. The override is unavailable while GTK acceleration is disabled.
Qt availability is listed under **Optional components**.

When GTK acceleration is enabled, Relay uses a worker-generated video track
for Apple H.264/HEVC pictures. Qt retains its existing direct-video path and
remains first in Auto when available; the GTK checkboxes do not affect Qt.
Unsupported GTK video-track APIs or presentation failures fall back to canvas.
No application pixel mirror or delayed rendering queue is added.

The checkboxes save immediately in `~/.config/nicotine/relay/settings.json`
(or the equivalent path under `XDG_CONFIG_HOME`). Changing either GTK option
enables **Restart** because WebKit caches renderer requirements at startup.
Holding Shift also enables **Restart** without changing any preferences;
releasing Shift disables it again unless a rendering change requires a restart. Restarting
disconnects remote viewers; saved connections reconnect through the ordinary
startup flow. Unchecking acceleration disables GTK compositing and generated video tracks.
The GTK-specific checkboxes are disabled on other client operating systems, whose
implementation and validation remain deferred.

Settings also reports Qt availability. If the launcher/modules are missing on
Ubuntu/Debian and a terminal is available, **Install Qt…** shows the package
command and offers to open an installation terminal. Installation requires an
explicit user action; `sudo apt` owns authentication, confirmation, download
and disk-space reporting. Relay neither bundles Qt nor installs packages at
startup. Restart Relay after a successful installation to detect it.

## Saved renderer failure reports

Relay opts into the framework's GTK WebView failure capture and restoration.
Reports are stored under `~/.config/nicotine/relay/diagnostics/`, or the equivalent
app directory under `XDG_CONFIG_HOME`, without a recovery popup. The layout page
restores from native-owned connections, layout, previews and session state; a
manual disconnect remains disconnected. Reports omit passwords, typed keys,
preview pixels and bridge payloads. They include rendering settings and a bounded
connection/viewer summary for later analysis. No crash was deliberately injected
to validate the new capture path.

The installed WebKitGTK/NVIDIA path has shown both a texture-cleanup hang while
rendering and an EGL context-destruction crash during application restart. Manual
OS reports and debugger evidence are saved privately beside the diagnostics.
The NVIDIA acceleration override now defaults off. This avoids forcing the
restricted path; it does not establish that either underlying defect is fixed.
An upstream WebKit shutdown-race fix is relevant but has not been verified against
these incidents. Relay continues to use the installed WebKit.

## Several displays on one VNC connection

Nicotine Relay 0.1.129 requests ExtendedDesktopSize screen metadata. A server
reporting several screens creates a tile for each screen, labelled with the
computer name and a display number. Each tile has its own preview, reported
resolution, saved position, and display scaling. The server's screen ID identifies
the saved display; its pixel coordinates are independent of its Relay grid position.

The tiles share one authenticated connection, decoder, and native viewer window.
Entering a tile clips the decoder's existing canvas to that screen. Moving to
another screen on the same connection reuses the window and slides its new view
in. Input coordinates still refer to the complete framebuffer, including the
screen's offset. CopyRect and compression history retain the full desktop state;
no second full-size framebuffer or duplicated VNC connection is introduced.

**Disconnect** on either tile disconnects the shared connection. **Remove** hides
only that display tile and persists that choice across discovery and reconnects.
Missing screens retain their saved tile positions and appear **Unavailable**.
Servers without screen-boundary metadata retain one combined desktop tile.
Relay observes the server layout; it does not request changes to the remote
monitor configuration. Independently advertised endpoints remain separate
connections, including obsolete advertisements a server still publishes.

Built and automatically relaunched on Linux without tests or injected remote
input. The normal connection to `pinky.local:5900` reported a 5760 × 2160 desktop
containing screen 0 at (1920, 0), 3840 × 2160, and screen 1 at (0, 0), 1920 × 1080.
Both display previews were saved while the existing ZRLE stream continued.
Visual navigation and input await user confirmation. Native
macOS/Windows validation remain deferred.

## Encrypted VNC and connection feedback

Nicotine Relay 0.1.111 supports NeatVNC/WayVNC RSA-AES and RSA-AES256, using
the installed WebView's Web Crypto and readable app-owned helpers. No additional
crypto package is required. Legacy Mac VNC and Apple account authentication keep
their established paths. See [VNC security](remote/vnc-auth/README.md).

The connection dialog stays open until authentication and valid desktop
information have arrived, then closes while the first image can still load.
Failures appear in red in the credentials-note area and persist when the dialog
is reopened. A changed server identity offers the red, underlined **Accept new
key** link. This explicitly remembers the replacement presented by that endpoint
and reconnects, preserving the computer's other settings. Tile state links remain
blue without underlines or trailing ellipses.

The server's credential subtype is learned during its first handshake and
remembered for the host/port. A username-and-password subtype requires Username
in the dialog; password-only authentication does not. WayVNC's configured
credentials may differ from the OS login.

The user confirmed successful Pinky authentication, dragging and ZRLE operation.
A ZRLE parser-resume fix preserves queued plaintext after asynchronous inflation.
Later local clicking/typing failures also occurred physically on Pinky and remain
a host-session issue to investigate. No automated tests were run. Linux packages
were rebuilt for automatic reload; native macOS/Windows are
deferred.

Pinky currently advertises **Pinky** at `pinky.local:5900` and **Pinky 4K** at
`pinky.local:5901`; both answered with RFB 3.8. Live sessions reported
1920 × 1080 and 3840 × 2160 respectively. Relay 0.1.113 gives each
advertised remote endpoint its own tile and grid position. Connect each tile
independently; placing connected screens beside one another enables edge
navigation from the local screen to one Pinky screen and then to the next.
Dropping a tile on another remote tile swaps their positions; the local tile
stays fixed. Dragging near any viewport edge scrolls toward vacant slots. Dropping
a tile refits the arrangement. Text selection is suppressed during a drag and
restored after release or cancellation. The grid has room for two columns and
two rows on either side of local.

Discovery deduplicates aliases by hostname, protocol and port, preserving
separate ports on the same hostname. Existing saved tiles match their endpoint
first, retaining IDs, position, passwords and preview; a presence-only tile can
be upgraded to its first sharing endpoint. Additional endpoints prefer a free
neighboring cell. Server keys and credentials remain bound to each endpoint.
Live startup discovery confirmed separate saved Pinky and Pinky 4K tiles.
Logs record onward navigation between Pinky screens and a return to local;
visual transition quality awaits user confirmation. No automated tests or
injected pointer/keyboard actions were run.

Relay 0.1.120 forwards GTK right-button events before WebKit default handling,
ordered alongside captured keys. The user confirmed Super+right-drag works on
Pinky. Failed connections retain a red Failed link and their error in the
connection dialog; background reconnect attempts show Retrying. A connection
that fails before its first picture reopens its manually initiated dialog.
The VNC parser also consumes clipboard payloads when no clipboard callback is
installed, preventing clipboard text from being mistaken for message types.

Relay 0.1.121 moves Add computer… into the menu beside Scan now and removes
the old toolbar. Selecting it closes the menu and opens the connection dialog.

Arrangement fitting and drag selection are shared by all three native adapters.
Browser validation: `PLAYWRIGHT_MODULE=/path/to/playwright
node tests/test_relay_arrangement.cjs`. Native macOS/Windows execution
remain unverified for this change.

Retrying and Connecting tile links use the normal link color. Failed uses the
error color; the latest error remains available in the tooltip. This presentation
is shared across Linux, macOS and Windows. Native macOS/Windows
execution remain unverified for this change.


### Offline regression testing backfill

The deferred testing backfill exercises maintained production JavaScript without
connecting to the Mac or Pinky or sending remote input. Earlier tests had stale
script dependencies, incomplete canvas mocks, and assertions for superseded UI
behavior. These fixtures now follow the current requirements.

Run from the repository root:

```sh
node tests/test_relay_remote.cjs
node tests/test_relay_zrle.cjs
node tests/test_relay_displays.cjs
node tests/test_relay_preview.cjs
node tests/test_relay_decoder.cjs
PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay.cjs
PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay_arrangement.cjs
PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay_video_replay.cjs /path/to/private-capture.json
```

The dependency-free protocol, ZRLE, display, preview and decoder lifecycle
checks also run in the Nicotine Linux build-and-tests CI job. Browser and private
recording checks remain explicit local commands.

The protocol tests split RFB input at every byte, verify authentication against
OpenSSL, and check Raw, CopyRect, Hextile, continuous-dictionary ZRLE, clipboard
consumption, and ExtendedDesktopSize parsing. Layout tests cover independent
screen tiles, persistent arrangement/reduction/removal, unavailable screens,
invalid geometry, scaling and pointer coordinates. Browser tests cover layout,
dialog lifetime, error feedback, username requirements, disconnect on protocol
change, and reconnect on encoding change. Preview tests cover per-screen crops,
ten-second sampling and unchanged-image suppression. Decoder lifecycle tests
check that overload requests a keyframe without resetting reference pictures.

The optional private H.264 replay runs the real depacketizer and decoder with
ordinary, low-delay SPS, and translated-reference configurations. It compares
SHA-256 hashes of every decoded RGBA picture. Captured desktop data stays outside
the repository. Chromium must provide WebCodecs for this test; this validates
stream transformations using an installed decoder, not WebKit/OpenH264-specific
native integration or hardware performance. Native window sliding, GTK/Qt GPU
behavior, live latency, macOS/Windows adapters remain untested by this
offline suite.

These tests would have caught protocol desynchronization and decoded-pixel
regressions earlier, and protected changed dialog and display behavior. They
cannot establish whether a remote Mac login session is healthy or replace live
measurements of input-to-display latency.

Verified on Linux on 2026-10-04: all eight commands above passed. The private
H.264 recording contained 7,378 packets and 982 pictures. Ordinary, low-delay,
and translated-reference configurations each decoded all 982 pictures without
decoder errors or recovery requests; every decoded RGBA hash matched the
ordinary configuration. No production fix or application rebuild was required.
The CI workflow parses and includes the five dependency-free checks; its remote
execution has not been run as part of this local backfill.

### Checkpoint: reconnect and local crop windows

Relay 0.1.133 offers Connect while a connection is retrying. Explicit Connect
starts a fresh attempt immediately and clears its previous retry timer; an
established connection still offers Disconnect.

Relay 0.1.136 adds multiple local crop windows to the Nicotine viewer. Hold
Hyper (Ctrl+Alt+Shift+Super/Command) and drag with the left pointer button to
select a rectangle. Escape cancels. Crop… in the viewer’s menu offers the same
selection without the chord. Each crop is an ordinary movable, resizable local
window. Its remote pixel bounds stay fixed: resizing scales those same pixels
locally and maps pointer coordinates through that scale and the crop offset.
Closing one crop leaves the session and other crops running.

The first crop reuses the desktop's existing WebView and decoder canvas. It
becomes a normal local window and clips that canvas without reading/copying
pixels into another WebView. Touching the edge for that screen share dismisses
the unpinned crop and restores the full desktop in the same window.

Choose **Pin** in its menu to preserve the crop in an independent WebView and
return to the full desktop, where another crop can be selected. Pinned WebViews
receive RGBA pixels through Relay’s process-private loopback bridge and send
input to the original decoder. They receive no credentials and open no remote
sessions. Both kinds offer Always on top, Start at login, About and Quit Relay;
pinned crops also offer Crop… and Close window. Focus changes release remote
held input; all crops share the remote desktop’s single pointer and keyboard.

Selected bounds persist in `crops.json` under Relay’s settings directory:
`~/.config/nicotine/relay` on Linux (or `$XDG_CONFIG_HOME/nicotine/relay`),
`~/Library/Application Support/nicotine/relay` on macOS, and
`%LOCALAPPDATA%\nicotine\relay` on Windows. Each crop’s geometry/preferences
live in `crops/<id>/window.json` there, with live placement records managed by
the shared framework. Closing or dismissing a crop removes its selection; quitting Relay or
reconnecting preserves it. Saved crops reopen when their computer connects.
Wayland controls absolute window placement and stacking; Always on top is
disabled there. Selection stays fixed when the remote desktop changes size;
a pinned crop outside the new framebuffer reports that it is unavailable; an
unpinned crop is dismissed.



Crop source: `remote/crops.js` owns selection and geometry; `crop-stream.js`
owns bounded pixel delivery; `crop-window.js` owns crop records and native
window lifetimes; `crop-view.js` owns presentation/input. Each OS adapter opens
ordinary windows; GTK crops can coexist with a Qt decoder host because delivery
uses the private bridge. No installed native library or runtime feature was added.

Source reuse and Pin were built and applied on Linux without additional
behavioral tests. GTK/Qt, macOS and Windows adapters implement the transition;
interactive validation remains pending on each. The native smoke fixture
exercises independent pinned windows, not the source-window transition.

Validation commands:

```sh
node tests/test_relay_crops.cjs
node tests/test_relay_crop_sizing.cjs
node tests/test_relay_crop_stream.cjs
PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay_crop_viewer.cjs
XDG_CONFIG_HOME=/tmp/relay-crop-smoke-config .cache/development-linux/nicotine apps/relay/crop-smoke.js --fg
XDG_CONFIG_HOME=/tmp/relay-crop-smoke-config .cache/development-linux/nicotine apps/relay/crop-smoke.js --restore --fg
```

Use an empty temporary config directory for the first smoke run and the same
directory for its restore run. The local-only smoke entry reads no remote
credentials and creates no upstream connection. On Linux, two real GTK crop
WebViews showed exact synthetic source pixels, resized locally, survived sibling
closure and restored bounds/window size both on reconnect and in a fresh process.
Browser checks cover Hyper drag (including native key messages), local modifier
and mouse suppression, menu selection, Escape cancellation and ordinary remote
shortcuts. macOS/Windows execution, first-click behavior on macOS, live VNC crop
input, mixed Qt/GTK hosting and large-crop performance remain unverified.

Delivery uses full crop snapshots at at most 30 Hz, skipping unchanged decoder
frames and keeping one pixel packet in flight per crop. This bounds queued data
and presents only complete snapshots. Dirty-region delivery remains a future
optimization. Up to 16 remembered crops are allowed, each at most 16 million
remote pixels. Resizing never changes remote resolution, crop bounds or the
VNC stream.

Relay 0.1.143: new crop windows inherit the visible desktop’s scale, recorded
in `crops.json` as CSS pixels per remote pixel. Native resize constraints keep
the crop’s content aspect ratio, accounting for title bars, borders and display
scaling; window resizing continues to scale the same remote pixels. The menu
uses the existing `WebViewWindow` title-bar integration on Linux/Windows.
The native Linux smoke check now verifies a 0.75 source scale, title-bar menu
attachment and a filled viewport after resizing. macOS/Windows execution
remains unverified; their adapters use equivalent content-size calculations
and existing shared aspect constraints.

Relay 0.1.240 fixes initial crop enlargement: viewport messages from the old
desktop are ignored until the browser reaches the requested crop content size.
Native adapters report any size adjustment so the initial transition can finish;
subsequent user resizing still preserves the crop's aspect ratio. Windows uses
the WebView's pixel ratio rather than comparing rectangles from different times.
No debounce timers are involved. Linux Qt checks reproduced the old 320×240 to
800×600 enlargement and verified exact 320×240 and 640×480 content afterward.
GTK checks passed inherited scale, pixels, resizing and saved-window restoration.
Native macOS and Windows execution remains unverified.

GTK sets native window-manager aspect hints for the entire decorated surface,
recalculating them as the content scales to account for the fixed title bar
and shadow dimensions. Content-size correction also handles programmatic
resizing. The native smoke check passed resizing and persisted restoration;
automated interactive pointer dragging has not been verified on this desktop.
The local smoke harness reports assertion failures to the terminal.


### Hang watchdog

On Linux, run `python3 tools/test_gui_isolated.py dbus-run-session -- python3 tests/test_relay_renderer_recovery.py`
to test the current `build/linux/relay` on a private desktop with an empty profile.
The test terminates that instance’s WebKit renderer after initialization and checks
that the replacement page acknowledges restoration in the original Relay process.
Append `--hang` to suspend the renderer instead and verify timeout detection,
the unresponsive report, and page restoration by the same host. Add `--vnc` to
connect to a loopback test desktop and verify another framebuffer request arrives
on the original socket after the page recovers. Add `--repeat` to exhaust the
recovery budget and verify that the native Error dialog opens and can be
dismissed while Relay keeps running.


Relay opts into the shared Nicotine GTK watchdog. Every five seconds it probes
the page's JavaScript event loop. While the UI window is active, the probe also
waits for two animation callbacks; background pages are checked without waiting
for painting. The page acknowledges JavaScript execution before waiting for
paint, so a timeout report identifies which stage stalled. If the window loses
focus while waiting for paint, the watchdog schedules another probe. A missing
reply for 30 seconds while that stage is required, or WebKit remaining unresponsive
for 30 seconds, saves a private failure report before terminating the stuck
renderer. The existing restoration path reloads the UI from native-owned state,
keeping the native remote connections alive. If loading the replacement page throws,
Relay records the load error and starts application recovery immediately. If the
load starts but the page never acknowledges restoration, the timeout is 30 seconds.

An independent copy of the same bundled executable, invoked with
`--window-watchdog`, monitors the native event loop's five-second heartbeat.
If that heartbeat stops for 30 seconds, it saves the last native/application
snapshot before signaling the parent. It allows five seconds for termination,
then forces termination if necessary. The helper calls `execvp` with the original
app arguments, so its PID becomes the replacement application's PID. A failed
exec changes the report outcome from `relaunching` to `relaunch-failed`.
A Linux pidfd pins the signal target, and the helper checks that its parent is
still the original host before signaling. Normal shutdown and
automatic code reload stop/reap the helper and remove its heartbeat file.
The launch directory is removed when empty. Launches that captured a failure
keep their reports.
Relay checks that the helper is still running at each five-second heartbeat.
If monitoring fails to start, the helper exits unexpectedly, or a heartbeat
cannot be saved, Relay stays open and shows the native Error dialog with the
reason. Restarting Relay starts monitoring again.
The helper uses installed libc and bundled JavaScript; no Python or extra
watchdog package is needed.

Reports stay under `~/.config/nicotine/relay/diagnostics/<launch>/`. Renderer
reports use numbered JSON files; native-loop failures use `host-watchdog.json`.
The rolling `watchdog.json` is a private snapshot used by the independent
monitor. Reports include app version, window state, recent event names, native
engine/system details and Relay's credential-free connection summary. They do
not include passwords, key events, bridge payloads or desktop pixels. A native
hang report necessarily contains the last snapshot from before the host stopped
responding. Existing stack and memory-dump limitations remain unchanged.

Recovery is bounded: three renderer reloads in two minutes stop further renderer
recovery, and three consecutive application watchdog restarts stop further
restart attempts. Two minutes of healthy native heartbeat clears the application
restart budget. When GTK can still process events but automatic page recovery
stops, Relay opens its native Error dialog with the saved report path.
When the native event loop itself stays frozen through the restart limit, the
independent helper displays the Error dialog itself, using kdialog if GTK
cannot open it. Close leaves the process alone. Restart checks the host's
heartbeat and identity again before replacing it. Evidence is retained in both cases. A full process
restart reconnects saved sessions; it cannot preserve live unsaved credentials.
This monitors GTK UI/page and native-loop hangs, not an idle remote peer or a
Qt remote decoder that stops producing frames while the UI remains responsive.

For a reported freeze, inspect the numbered reports from that launch in time
order. A `terminated` report with reason `api-request` immediately after
`terminating-unresponsive-renderer` records the watchdog terminating WebKit.
A following `restoration-timeout` means the replacement page missed its
30-second deadline. The first report's probe phase, when available, identifies
whether JavaScript or painting missed the original deadline. A later healthy
host heartbeat only establishes that the native event loop resumed.

The Linux regression test in `tests/test_gtk_watchdog_restart.mjs` checks that
210 subsequent ticks produce a single restoration timeout and verifies when
the Error dialog opens. The isolated GTK test in
`tests/test_gtk_host_recovery.py` suspends an Inspector fixture using the shared
watchdog and verifies the replacement responds to keyboard input. Native
macOS/Windows watchdogs remain deferred.


### RSA-AES transport credit

The encrypted VNC receiver now acknowledges ciphertext only after it has been
consumed from the decryption queue. Arrival alone does not grant new transport
credit. The bounded queue allows one 64 KiB socket read beyond the bridge's
4 MiB credit boundary; consumption wakes acknowledgement delivery. This avoids
unbounded queued ciphertext when decryption is slower than reception. The
focused regression is `node tests/test_relay_rsa_flow.cjs`.


New crop windows open at the selected rectangle's screen position. The viewer
reports the rectangle's viewport offset, including canvas/display offsets, and
the native owner converts it through the visible window's frame and display
scale. First creation bypasses cascading; restored crops retain their saved
window geometry. AppKit converts the shared top-down selection position to its
upward frame coordinates. Wayland may override absolute window placement.
Built and automatically reloaded on Linux. No additional tests run; native
macOS/Windows execution remains deferred.

## Native RDP connections

Native RDP supports SHA-384 for TLS certificate channel binding alongside
SHA-256 and SHA-512. Certificate pinning remains in force. The macOS adapter
produced the expected binding for a GNOME Remote Desktop SHA-384 certificate.
Run `node tests/test_relay_js_rdp_certificate.mjs` to check the digest and
certificate rejection paths.

The desktop connection dialog checks installed FreeRDP libraries when opened and
every two seconds while open. Installing FreeRDP enables its option without
restarting Relay or discarding edits in the dialog. Closing the dialog stops
these checks. This uses shared desktop code on Linux, macOS and Windows;
mobile clients use their bundled Native RDP implementation.
On macOS the search includes `HOMEBREW_PREFIX`, the standard Homebrew prefixes,
and `~/.local/homebrew` for a per-user installation.

The Nicotine Linux and Mac clients offer RDP through installed FreeRDP 3 libraries,
with account/password authentication, explicit TLS certificate approval, and a
separate worker feeding the existing remote viewer and crop windows. See
[the RDP component](rdp/README.md) for dependencies, source ownership, tests,
and current limitations. The local GNOME RDP connection passed development
testing without sending input. The user also verified a usable Windows RDP
connection to Bluey; non-Linux clients remain unverified. VNC and Apple keep their existing protocol paths.

### Windows network discovery

Relay also sends WS-Discovery 2005/04 SOAP probes to IPv4 multicast
239.255.255.250:3702 on each discovery pass. Windows computers with Network
Discovery enabled can appear without advertising an mDNS RDP service. Relay
accepts correlated Computer replies, shows their source IP, and checks only
those discovered addresses on TCP 3389 with an RDP negotiation request. The
check sends no credentials or input and creates no authenticated session.
Printers and unrelated WSD devices are ignored; metadata URLs are not fetched.
A computer that answers discovery but not RDP remains a presence-only tile.
Windows Network Discovery/firewall configuration can prevent responses.

The new native socket path is shared across Linux, macOS and Windows; this
release was built on Linux. macOS/Windows clients and a live Windows responder
remain unverified. Protocol fixtures: `node tests/test_relay_ws_discovery.cjs`.

Desktop Relay resolves connection hostnames through the shared asynchronous
network resolver with a ten-second deadline. Numeric IPv4 destinations connect
immediately. Disconnecting or replacing a pending connection cancels its lookup.
Reverse discovery uses GIO on Linux and CFHost on macOS. Run the native discovery probe with `--test-host=Silvy.local`
to resolve that name and read the remote screen-sharing server's greeting.

### LAN remote-desktop probes

Each discovery pass also schedules nonblocking checks of TCP 3389 and 5900
on Linux. The scan uses the interface selected for local multicast, excludes
this computer and subnet network/broadcast addresses, and respects its netmask.
It scans at most that address's /24 (253 other computers); larger networks are
not swept in full. Eight service checks run concurrently, each with a one-second
deadline. A pass already in progress is allowed to finish before another starts.

RDP checks send only an X.224 negotiation request; VNC checks read only the
server's RFB greeting. Neither authenticates or sends remote input. Closed ports
are ignored. Verified services become tiles, initially named by their IP when
no name was advertised. Matching numeric addresses merge with existing named
tiles without replacing their hostname or title. No external scanning utility
is required. Linux interface enumeration is implemented; native macOS/Windows
clients remain deferred. Test scan bounds with
`node tests/test_relay_lan_discovery.cjs`.

After a successful LAN probe, Linux runs a reverse hostname lookup in the
resolver worker and updates the tile if NSS/DNS supplies a name. Numeric
fallbacks are not treated as hostnames. Failure to resolve a reverse name leaves
the discovered IP tile intact; forward mDNS resolution can work independently
of reverse-name publication (as observed with Bluey).

### RDP performance checkpoint

Bluey (Windows) was discovered by the bounded LAN service scan without its
name or address being supplied. WS-Discovery received no replies in independent
2005/2009 multicast and directed probes. Bluey resolves forward as bluey.local,
but reverse NSS/DNS, mDNS PTR and NetBIOS checks supplied no name; its newly
discovered tile therefore initially shows its IP.

RDP input latency was low but desktop output backed up. The worker now continues
FreeRDP decoding during nonblocking pixel writes, retains at most one 256 KiB
output packet, and keeps unsent changes as bounded rectangle metadata. Fully
covered pending rectangles are removed; partial overlaps remain. Pixels are read
from the latest GDI buffer when transmitted, without a second framebuffer.
The user reported this made the Windows desktop fully usable. Small updates
then gained complete-update presentation; the user reported some improvement
in smoothness, with visible unevenness still remaining. No measured Windows
frame rate or latency claim is made. See rdp/README.md for the tested boundaries.

### Remote sent-key display

The remote WebView shows a small upper-left overlay with the last six sent key
transitions: readable names and modifier combinations, down/up arrows, and the
RFB keysym in hex. For example, `Ctrl+Shift+c` is `0x0063` with the separately
sent Control and Shift keys held; `Win/Command+v` uses Super for Mac Command.
This is a local, memory-only display of submitted events, not an acknowledgement
from the Mac. It does not intercept clicks or synchronize clipboards.

### Keyboard priority and Mac interpretation

Relay identifies its X11 remote windows as `NicotineRelayRemote` and registers
that class in GNOME's `org.gnome.mutter.wayland xwayland-grab-access-rules`.
Existing rules are preserved. The grant persists across launches; active grabs
are limited to focused remote windows and are released when leaving, closing,
or losing focus. This covers both the GTK and Qt adapters. A successful
XGrabKeyboard alone did not suppress custom GNOME shortcuts on the tested
Ubuntu 26.04/GNOME 50 desktop; an explicit class grant did. Native Wayland GTK
uses a keyboard-only seat grab to request GDK shortcut inhibition.

Capture retries at 100 ms after transient failure or revocation while focus
stays on the remote. A persistent failure is reported after one second. The
Mac key overlay now shows the original RFB key and the Apple interpretation,
for example `Super+v → Mac ⌘V` and `Ctrl+Shift+c → Mac ⌃⇧C`. Hex keysyms still
show the exact submitted values. The Apple path sends unchanged X11 keysyms,
matching iShareScreen: Alt is labeled Option, Super is labeled Command, and
Control and Shift retain their names. These labels express intended keys, not
confirmation from the remote application. No Meta substitution is applied to Alt.

Verified locally with `tests/test_relay_keyboard_priority.py`: an owned Qt
window captures real virtual-keyboard Super+F12 events while a temporary GNOME
shortcut is installed, and that shortcut resumes after release. The temporary
shortcut is removed in finally. Capture retry, overlay, crop input and RFB
regression checks also passed. Native GTK Wayland, macOS and Windows execution
remain untested for this change; existing Mac/Windows capture implementations
and the shared focus/retry logic are retained.

## Local floating apps over remote desktops

Settings → User preferences includes **Show local always-on-top apps over remote
desktops**, enabled by default. Uncheck it to raise the active remote desktop
above local floating windows. Changes take effect immediately and survive
relaunch; local apps retain their own Always on top preferences. This setting
applies to full remote desktops, not pinned source-crop windows.

JavaScript stores `showLocalApps` in Relay's existing `settings.json` in its
per-user app directory (`~/.config/nicotine/relay` on Linux). Missing or invalid
values use the enabled default.

The app-owned adapters change the remote's window level: GTK/X11's above state,
AppKit's normal versus shielding level, or Windows' non-topmost versus topmost
placement. Operating systems control final stacking; another explicitly raised
window at the same or higher level can still appear above the remote. Normal
macOS/Windows placement can also allow system UI above it. The runtime is
unchanged. The Qt/XWayland stacking test passed both choices and switching
back on Mutter 50.1 (`tests/test_relay_stacking.py`). On Openbox, a focused
fullscreen remote remained above a local always-on-top window even after
Openbox removed the above state from the remote. Native GTK
(including Wayland), macOS and Windows remain untested.

## Optional sent-key display

Settings → User preferences includes **Show sent keys and remote key mapping**.
It is enabled by default to preserve the diagnostic overlay. Uncheck it to remove
all existing sent-key displays immediately; key forwarding and capture continue.
Re-enabling starts a fresh six-event history on the next sent key. The preference
`showSentKeys` is saved alongside `showLocalApps` in the same `settings.json`.
Existing sessions and newly opened desktops use the saved choice. This browser
logic is shared across OS adapters and both runtime editions. Displays remain
memory-only and show submitted keys, not remote application acknowledgements.

### Keep remote awake

Under **Settings → Relay → User preferences**, **Keep remote awake for** is off by default. When enabled, Relay moves the pointer one pixel and back after each idle minute, including while the desktop is offscreen. The duration defaults to **Always** (no expiry). Choose a duration from 2 minutes to 8 hours to stop nudging after that much time without input. Turning the checkbox off disables the duration and stops the nudges. A key, pointer movement, button or scroll sent to the computer restarts its timer, including input from a crop window. The first connection starts the timer for a new computer. Reconnecting, restarting Relay or revealing the remote keeps the existing deadline. Relay skips nudges while a key or button is held.

After the period expires, Relay parks an offscreen Mac using Apple High Performance and labels its tile **Sleep**. Relay stops nudging and keeps the full session connected. On return, it wakes the display and resumes decoding on the same stream. A lost connection or failed recovery triggers a reconnect. A visible workspace, window or crop keeps the connection open, as does audible playback. Relay allows a minute of silence between sounds. The activation edge and **View** open the remote window with a spinner above **Waking** and the computer’s name while it connects. The desktop accepts input once its first frame arrives. The opposite return edge, Close, or Escape puts the tile back to Sleep. The return edge also works after a connection failure. If waking fails, the window shows the reason and a Close button. A sleeping Mac with saved credentials stays asleep when Relay restarts.

The desktop clients share the pointer-nudge behavior for Apple, VNC and RDP. The remote server controls its own lock policy. Relay stores preferences in the per-user `settings.json` and the latest activity time for each remote in `awake-activity.json`. That file contains only computer IDs and times.

### October 5: local viewer accept failure

Relay 0.1.191 retries interrupted loopback accepts on POSIX and Windows.
Other accept failures include the OS socket error code and are written to stderr
before the framework closes the windows and shows its error dialog. The prior
message, Cannot accept local viewer connection, did not preserve that code, so
the exact trigger of the observed disappearance remains unconfirmed.
A process waiting in this error dialog is still alive but no longer has its
Relay windows or remote sessions.

Shutdown stops native socket notifications before dropping clients; late and
reentrant polls cannot accept on a closed listener or rearm its watches.
Bridge/network shutdown is idempotent. This shared JavaScript logic covers all
three client OSs. Regression
fixtures cover POSIX/Windows interrupted accepts, diagnostic error codes, and
late/repeated shutdown. Native Windows/macOS execution remains unverified.

### Idle network work (0.1.195)

Native socket callbacks now identify the ready descriptor on Linux, macOS and
Windows. Relay services the matching upstream or viewer connection instead of
scanning every TCP/UDP socket for each notification. A periodic fallback still
covers discovery, deadlines and queued work. Adapters with a separate native
viewer timer (currently Linux) use a 250 ms main-page fallback, replacing the
redundant 20 ms browser/native round trip. Other adapters retain the fast viewer
timer path.

Temporary counters found around 300 wakeups/second spending 27–37% of a core in
whole-network scans. After selective dispatch, the main process measured about
4% with a quiet stream, then 21–27% while the idle Mac supplied about four
pictures/second with no input changes. The idle CPU issue remains open; the
quiet-stream result does not establish a fix. Viewer subprocesses have their
own CPU use. Temporary profiling code was removed. Native Linux checks
verify ready-descriptor delivery, idle loopback accepts, error diagnostics and
shutdown; fixtures check selected-client/upstream dispatch and fallback cadence.
Native Windows/macOS interaction remains unverified. The historical idle
disappearance remains open until a further failure provides its original OS code
or sustained idle operation confirms it is resolved.

### Media credit batching (0.1.206)

Apple video, audio datagrams and decoded PCM now return cumulative WebSocket
credit in batches: within 50 ms for small packets, immediately at 64 KiB.
This does not delay media delivery or input. Pending credit timers stop when
the stream closes. All client OSs include the same browser
implementation. JavaScript native media wakeups also avoid reading the idle
browser socket; empty LAN scans return without allocating a channel list.

Temporary Linux profiling showed packet-related polling fall from roughly
300–440 to 250–260 callbacks/second. After removing the profiler, one 15-second
main-process idle sample measured 19.7% CPU, versus about 22% before this pass.
This modest reduction does not resolve high idle CPU; keep that checklist item
open and measure comparable streams before claiming more. The temporary
profiler is removed from shipped source. The existing exit monitor remains
alive; the earlier idle-disappearance cause is still unconfirmed.

Linux live deployment and native loopback, browser UI, audio playback, selected
media dispatch, credit batching/burst/shutdown regressions passed. Both
languages' Linux, Windows and universal packages rebuilt. Native Windows/macOS
execution remains unverified. JavaScript universal source payload SHA-256:
`c6100e6b35b2f8922c317f9121ab3915376f9af931dad82e69f72a65aa92f3e9`.

### Audio jitter diagnostics (0.1.213)

The 0.1.211 Linux trial carried authenticated audio successfully, but the user
heard the same playback artifacts. The maintained app removes native SRTP and
its optional libSRTP dependency rather than retaining another transport path.
Audio returns to WebView Web Crypto authentication/decryption, the existing
native AAC decoder, and WebView PCM playback. The audio channel reconnect fix
and shared bounded packet queue remain. This does not fix playback starvation.

The user authorized the 0.1.213 restart. It restores browser SRTP and records
five-second timing summaries in the existing protocol log. Historical trial artifacts and rollback remain under
`build/experiments/relay-native-audio/`. See
[the audio path](remote/apple/README.md#audio-path).

Relay 0.1.214 adds adaptive PCM recovery while retaining the 40 ms startup
cushion. It grows the target after stalls, lowers it after two stable seconds,
and catches up by removing near-silent blocks. Audible blocks retain their
samples and rate unless an exceptional half-second backlog needs bounding.
See [buffer behavior and timing counters](remote/apple/README.md#adaptive-buffering-and-quiet-recovery-01214).

Linux edge strips restored under the pointer stay blocked until the pointer
leaves and enters again, matching Windows and macOS. Movement along the restored
strip does not reopen the remote desktop.

## Closing and background operation

In the JavaScript app, the titlebar X closes the main window while the Relay
process, remote sessions and connection services continue. **Quit Relay** exits
the process and releases those sessions. Relay opts into the shared framework's
`separateQuitAction`, so these two actions remain distinct even when the global
Closing apps preference is Quit. Windows retains Quit Relay beside native Close;
macOS's application Quit also exits. Reopening restores the existing instance. Settings and TMNG
can show or quit a hidden background app; visible owned windows exclude that app
from background-only actions. Forced update/reload shutdown remains unconditional.

`node tests/test_relay_lifecycle.cjs`, `node tests/test_app_lifecycle.cjs` and
`node tests/test_titlebar_menu.cjs` cover the shared desktop policy, Relay action
dispatch and native menu inclusion. Native macOS/Windows interaction still needs
validation on those systems.

### Bluetooth transport

`tools/bluetooth_tcp_bridge.py` is an optional Linux foreground helper. It binds
only `127.0.0.1:15900` and forwards each TCP connection as an unmodified byte
stream to the specified Bluetooth peer's RFCOMM channel (default 1). The peer
must already bridge that channel to its VNC server. Run
`/usr/bin/python tools/bluetooth_tcp_bridge.py AA:BB:CC:DD:EE:FF`, then connect
Relay to `127.0.0.1:15900`; Ctrl-C stops the helper. It changes no app or Bluetooth
configuration and requires system Python with Bluetooth socket support. Hardware
connection behavior must be checked with the intended peer.

### Shared clipboard overlay

Settings → Show shared clipboard controls a compact, non-interactive preview in
the lower-right corner of each remote desktop or source-crop viewer. It defaults
to on and is saved separately from Share clipboard. Local text is labelled
“Local → remote (queued)”; remote text appears as “Remote → local” only after
the active-session coordinator writes it to the local clipboard. A failed
protocol send displays an error instead. Background remote copies are ignored.

The overlay keeps only the latest preview (four lines, up to 512 characters),
uses literal text, and clears when sharing is disabled. Empty text is identified
explicitly. Clipboard content is neither logged nor saved. Linux, macOS and
Windows use the same overlay; the existing text-only sharing limitations remain.

Build and publish with `python3 tools/build_relay.py`; this reuses the existing
generic runtimes. `--no-deploy` packages without publication. Browser checks:
`node tests/test_relay_clipboard_overlay.cjs`, `node tests/test_relay_clipboard.cjs`.
Set `PLAYWRIGHT_MODULE` for the installed Playwright package when needed.

## Local clipboard and Settings follow-up — 2026-10-12

Relay 0.1.284 loads FreeRDP addins through LoadChannels, after FreeRDP replaces
the channel manager. SynchronousDynamicChannels keeps dynamic channel callbacks
on the JavaScript worker alongside the existing static-channel threading policy.
The Linux Windows-RDP connection and clipboard handshake were observed live;
the user confirmed text copy/paste works. Clipboard images remain a checklist
item, including overlay previews. Clipboard diagnostics record stages, not text.

Settings uses the opt-in shared nicotine/dialog presentation: an upper-right X,
immediate preference persistence, and responsive sections. Restart and its
Shift behavior remain available for settings requiring restart. The initial
claim that Settings blocked Relay was withdrawn; intermittent edge activation
is not established as fixed. Shared markup applies across adapters; only Linux
was rebuilt and exercised in this pass.

These are local builds, not a publication receipt. Apple publication is held
for signing. Runtime and bootstrap sources were not changed.

### Current encoding overlay (0.1.292)

Settings → Show current encoding and decoder enables a compact, click-through
label in the shared lower-left overlay stack of each remote viewer. The preference is saved in
Relay's per-user settings and applies to open and new viewers. It is independent
of detailed performance logging and defaults off. The label starts with
“Waiting for frames…” and updates from actual frame/progress reports; Apple
viewers include the selected implementation only when its encoding matches the
frames. Replaced fallback viewers inherit the preference. RDP displays
“RDP · FreeRDP”: the private Raw pixel bridge is not advertised as an RDP wire
codec. A disconnected viewer stops claiming a running encoding.

The shared viewer and settings code covers Linux, Windows and macOS. Linux was
built locally and the live preference verified; native Windows/macOS execution
has not been tested for this change. No runtime code or deployment changed.

Relay 0.1.293 stacks encoding, clipboard, audio buffer, key events and the sound
button at the lower left of the visible remote picture. Shared flex layout
handles toggles and changing text without overlap or layout polling; source-crop
bounds use the same placement. Source is shared across desktop platforms; only
the Linux build was run for this update.

### Keep the selected decoder (0.1.294)

Apple viewer failures now reconnect using the selected implementation instead of
cycling through fallback decoders. Auto selects the first available implementation
at connection time; explicit choices do not substitute another implementation.
The automatic fallback-upgrade timer policy was removed. Failures remain visible
and use the existing connection retry/backoff. This is shared across desktop OSes.
Built locally only, in place; tests deliberately not run at the user's request.

### Local title presentation (0.1.298)

The main window heading uses Mesh’s 28px icon and 21px title sizing and includes
the bundled app version. JavaScript pages fill the version from
app metadata. Shared presentation covers desktop platforms; only the JavaScript
Linux build is updated locally in place. Other builds, testing and deployment
are deferred.

Local 0.1.299 puts the version below the title in Mesh’s 12px subtitle font.
Centered instructions span the header in two balanced lines. Linux updated
in place only; other platform builds, testing and deployment remain deferred.
# Local discovery improvements

The development Relay enumerates active IPv4 LAN interfaces on macOS, Linux,
and Windows. Discovery checks RDP and VNC on up to a /22 per interface, with
24 concurrent service probes and a total limit of 4096 candidate addresses.
Loopback, down, and point-to-point/tunnel interfaces are excluded. Larger
subnets are restricted to the local /22. Multicast discovery still uses the
OS-selected multicast route; IPv6-only computers are not actively swept.

Numeric discoveries trigger bounded mDNS reverse-PTR and unicast NetBIOS
node-status queries. Replies must match the queried address and transaction;
NetBIOS workgroup names are excluded. Name results are cached for one minute
and supplement existing Bonjour and Windows WS-Discovery results. macOS and
Linux also resolve reverse DNS in isolated background workers; Linux retains
its optional installed Avahi fallback. Windows uses the shared mDNS/NetBIOS
name path without a blocking reverse-DNS call on the GUI thread. No login or
remote desktop session is created during discovery.

Local checks:

```sh
node tests/test_relay_lan_discovery.cjs
node tests/test_relay_interfaces.cjs
node tests/test_relay_discovery_names.cjs
node tests/test_relay_ws_discovery.cjs
.cache/development-macos/nicotine --fg tests/relay_discovery_native.js
.cache/development-macos/nicotine --fg tests/relay_socket_inheritance.js
.cache/development-macos/nicotine apps/relay/app.js
```

macOS native interface enumeration and the background localhost reverse lookup
were tested. Windows adapter structures and Linux/Darwin interface layouts were
tested with fixtures; native Windows and Linux validation remains outstanding.


### Recognizing computers after an address change

Relay records independent computer identity evidence in `computers.json` in its
normal per-user Relay settings directory. It does not depend on Mesh. A tile
can retain a verified VNC server-key fingerprint, a Bonjour service/hostname,
and a directly attached IPv4 neighbor MAC observed after a live handshake.
Names shown on tiles and numeric IP addresses alone are never cleanup evidence.
MACs are local-network hints, not authentication; routed/VPN destinations may
have no MAC available. Newly connected endpoints must establish fresh MAC/key
evidence rather than inheriting the identity previously saved for a reused IP.

When a matching endpoint completes its remote-desktop handshake, Relay removes
its disconnected duplicate tiles, stops their retry loops, and keeps their
placement, display preferences and saved crops. Endpoint-bound credentials and
trust are not copied. A known server key must agree on both endpoints; different
ports, protocols/backends, and two live connections stay separate. Old tiles
with no matching saved identity remain for manual removal. A manually edited
endpoint clears the prior identity evidence.

Linux reads `/proc/net/arp`, Windows calls `GetIpNetTable`, and macOS reads the
Darwin routing neighbor cache with `sysctl`. These operations read local kernel
state only: no blocking DNS, external commands, active ARP probes, or Mesh calls.
Darwin layouts follow Apple's [routing headers](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/net/route.h).

Focused checks:

```sh
node tests/test_relay_identity.cjs
node tests/test_relay_neighbors.cjs
NICOTINE_DEV_RUNTIME=/path/to/development/nicotine python3 -m unittest tests.test_relay_identity_bundles
/path/to/development/nicotine tests/relay_neighbors_native.js --fg
```

Multi-display tiles use compact labels such as `tkay · #1` and `tkay · #2`.

Native validation for v0.1.309: Linux read its real neighbor cache; tkay's
macOS reader matched 32 usable `arp -an` entries and Bluey's Windows reader
matched four `Get-NetNeighbor` entries, with zero MAC mismatches. Broadcast,
multicast and incomplete entries are filtered once by shared identity validation.
Platform bundle checks pass for all three desktop targets. The live Linux Relay
removed the stale `pinky-2.local` endpoint after the working Pinky connection
verified the same server key, and canceled retries for the abandoned endpoint.
No native runtime was changed or recompiled. Only the local Linux app was built
and replaced; no release publication or remote app replacement was performed.

If every display tile for a computer was hidden, use **Scan now** to restore
that computer's display tiles. Normal background scans preserve hidden displays;
Scan now also preserves individually hidden displays when another display is
visible. Recovery reuses saved positions where free and avoids tile collisions.
Stale-endpoint consolidation does not copy an all-hidden display state onto a
visible working connection.

### Capability-selected screen-edge overlays (0.1.312)

Linux checks the connected Wayland compositor for `zwlr_layer_shell_v1` and
checks for the Quickshell executable. When both exist, the red edge strips use
a separate Wayland overlay above desktop panels, even if the main GTK UI and
Qt viewer use XWayland. Monitor connector names bridge the two display backends.
Otherwise X11/XWayland retains its existing GTK strips; a native Wayland UI
without overlay support reports that edge overlays are unavailable. No distro
name controls this selection. macOS and Windows adapters are unchanged.

Validation: `node tests/test_relay_edge_reentry.cjs` exercises the X11 fallback,
hybrid overlay selection, hiding and pointer re-entry. Run
`tests/relay_layer_shell_probe.js` with the development runtime to query the
actual compositor without opening a window. On Hyprland, the probe passed with
GTK forced to X11 and rejected a missing Wayland display. A live Quickshell
strip was verified in overlay layer 3 at 1920×6 above the bar in layer 2.
Ubuntu, native macOS and Windows were not executed for this change.

### Shared window presentation and grid (0.1.319)

The main window uses standard native titlebar controls and the shared
`js/nicotine/app-header/header.js` identity component, also used by Inspector: app icon
and name, followed by Nicotine and app versions. The complete bar layout,
spacing, and drag handling are shared; app-specific actions remain slots in that
bar. GTK waits for the initial document before mapping the window, avoiding an
empty frame at startup. The main GTK window follows the shared native desktop
backend selection.
On Wayland, Qt remote viewers use a separate XWayland display connection;
they do not force the main window onto XWayland. No desktop config is changed.

Validate the split display path with
`GDK_BACKEND=wayland,x11,* .cache/development-linux/nicotine tests/relay_displays_probe.js`.
Launch development on the native desktop with
`python3 tools/run_desktop.py --wayland .cache/development-linux/nicotine apps/relay/app.js --fg`.
The main window uses standard GTK/WebKitGTK on GNOME as well; compositor-specific
workspace and edge-overlay features remain capability-dependent. Ubuntu GNOME
main-window presentation, native dragging, and Qt display separation now pass
in a rootless container; see
[Ubuntu validation](../../docs/TESTING-UBUNTU.md) for commands and limits.

The layout grid fits occupied tiles with at least a quarter of an empty cell
visible on every side for dropping; tiles and grid lines scale together on window resize.
`tests/test_relay_workspace_ui.cjs` checks this at three window sizes.

See [Workspace mode](WORKSPACES.md) for the mode toggle, shortcuts, placement,
flash suppression, desktop support, and validation commands.


Background viewer focus on macOS: connection setup and retries create hidden,
inactive viewer windows. The Mac adapter uses the created window handle instead
of borrowing the application's key window. Crop close uses the shared window
callback, avoiding a duplicate AppKit delegate method. Explicit remote-desktop
entry retains its normal focus action. Run the existing development runtime with
`apps/relay/focus-probe.mjs` to check native hidden-window creation, unchanged
foreground focus, correct window ownership and source-crop close dispatch without
making a remote connection.

### Network response indicator

The header's Network indicator starts off each launch. A valid mDNS response
from another address, WS-Discovery reply, or directed NetBIOS/mDNS name reply
turns the indicator on for that session, including replies over a reachable
Tailscale path. No desktop connection or login is required. Off means
unconfirmed, not permission denied; on records observed reachability rather
than querying macOS privacy settings. Tailscale normally does not carry mDNS
multicast. The indicator is shared by the macOS, Linux, and Windows interfaces.

### Tailscale routing and stale endpoints

Desktop Relay refreshes the installed Tailscale client's peer inventory. A past
connection's `lastAddress` is display history, not proof that the computer now
using that address is the same device. Legacy peer bindings derived from those
addresses are recomputed. Exact Tailscale DNS names and explicitly configured
addresses identify routes; a unique `.local` hostname match is only a routing
hint. Ambiguous same-name peers are not chosen, and hostname hints never merge
tiles or transfer trust. Authenticated Relay Remote device IDs retain their
existing address handling.
Renamed Bonjour advertisements for the same current DNS host, protocol, port,
and backend reuse the saved connection even when its historical advertised name
differs. This removes only unconfigured discovery records, preserves the saved
tile and password, and refuses conflicting MACs, device IDs, or server keys.
Matching display names or numeric addresses alone cannot establish this match.
An established address/DNS-based Tailscale peer binding follows that peer's
current addresses even if another computer takes its old IP. If the peer is
absent from the current inventory, automatic connections wait for that peer;
they do not fall back to its old address or silently adopt the new owner.

Unconnected peers are probed for standard VNC (5900), Relay Remote (5902), RDP
(3389), and their saved ports. For discovered VNC/RDP connections, a failed
saved port can use exactly one freshly probed alternate with the same protocol
and backend. A working saved port, an explicit manual endpoint, or multiple
alternate services prevents that substitution. The effective route is transient:
the original tile, layout, credential binding, and expected server key remain.
Existing authenticated connections are not probed or restarted. After a Relay
Remote identifies itself during authenticated setup, Tailscale discovery skips
that service on its known routes even while disconnected. A probe could
interrupt another computer's session. Explicit connections still work. Connection
attempt logs record the actual selected address and port.

`node tests/test_relay_tailscale.cjs` covers poisoned saved bindings, stale IPs,
same-name ambiguity, authenticated device identities, alternate-port limits,
tile-merging boundaries, and the prepared socket/viewer handoff. These shared
desktop paths cover Linux, macOS, and Windows; mobile Relay does not use the
desktop Tailscale CLI inventory. Native macOS/Windows execution of this change
has not been tested here.

### RDP certificate preflight

Opening an RDP connection dialog checks the TLS certificate without a username
or password. Editing the address or port replaces the check after a short pause;
closing the dialog cancels it. Unknown or changed certificates appear beside
**Accept new key** before Connect. Accepting here saves trust without logging in.
The actual connection checks the certificate again before sending credentials.
Checks use the existing FreeRDP worker on Linux and macOS; Windows RDP support
remains unavailable. Settings is the app menu/dialog name on every platform.

### CPU work and polling (0.1.420)

GTK screen-edge overlays retain up to four native windows and signal sets.
Unchanged edges and monitor geometry do not recreate or remap them; hide/show
retains the pointer re-entry guard. A changed monitor repositions existing strips.
The shared clipboard manager scans focus once per native timer tick on Linux and
macOS, instead of once per viewer. The browser-driven fallback retains its single
shared scan. No video frame rate or input timer interval was reduced.

For repeatable Linux profiling, run:

```
python3 tools/profile_relay_polling.py --seconds 20 --output .cache/relay-polling.json
```

This temporarily enables Relay's shared debugging preference, restores its previous
override, and reports synchronous phase call counts and CPU time. `selfCpuMs`
excludes nested measured phases; profiling itself and detailed diagnostics add
some overhead. Reports contain no media, credentials, or clipboard contents.
Short frequent calls are included even when none crosses the 40ms stall threshold.

### Network allocation reduction (0.1.422)

The shared WebSocket transport reuses empty TCP/media receive buffers and returns
completed media writes to a bounded per-client pool. Queued/partially written
packets retain ownership. This removes repeated 64 KiB allocations from the live
packet path without changing audio priority, frame rate, batching limits, or
socket readiness. Linux is locally deployed; other OS adapters use the same
JavaScript path but have not been exercised natively for this revision.

### Android viewer

The Android Relay viewer uses a host list and one visible remote at a time.
Build, device checks, supported protocols and current limits are documented in
[android/README.md](android/README.md).

Closing the main desktop window minimizes it instead of hiding it, so its
existing taskbar button (or minimized Dock window on macOS) restores it without
starting another Relay process. Remote and crop windows remain independent.
Use Quit Relay to exit. Linux uses GTK iconification, Windows uses native
minimization, and macOS uses AppKit miniaturization.

### Native workspace escape

Linux workspace shortcuts are recognized in the native input queue before
WebView presentation or animation checks. GTK VNC and Qt Apple viewers can
therefore release capture and switch workspaces while fullscreen entry is
stalled. Readable desktop bindings take priority; if Hyprland exposes only
opaque Lua callbacks, Relay retains its Super+number fallback (0 means 10).
An explicitly empty binding list disables that fallback. No compositor
configuration is changed. Regression checks: `node tests/test_relay_keyboard_capture.cjs`,
`node tests/test_relay_workspace_bindings.mjs`, and the Playwright-backed
`tests/test_relay_workspace_input.cjs`. These simulated checks do not establish
that escape works if the native event loop itself is blocked.

## iOS mobile viewer

Android and iOS share the host-list and single-visible-remote presentation in
`mobile/`. See [iOS adapter, storage, dependencies and validation](ios/README.md).
The iOS target is source-implemented; native SDK/device acceptance is pending.


### Edge activation

After 500 ms, a hover switches to the neighbor at the original edge. A leave
into the central rectangle cancels the timer. A leave within the perimeter,
including at a corner, and a subsequent re-entry preserve its deadline. A strip mapped under the pointer waits for a fresh crossing. Inside
a newly opened remote, move into the desktop interior to arm hover switching,
or click the strip to switch directly. Motion along an activated strip does
not switch again.

The native adapters handle local crossings. The Qt and WebKit viewers share
the remote strip handlers. Exercise remapping and timed activation with
`node tests/test_relay_edge_reentry.cjs` and `node tests/test_relay_remote_edge_entry.cjs`.

### Route lifecycle (0.1.542 development)

`remote/tailscale.js` owns route ordering and per-connection failure rotation;
`connections/tailscale.js` reads the installed desktop Tailscale CLI. Peer identity,
route candidates, and connection outcomes are separate. An unknown, failed, or
empty discovery inventory does not erase the configured endpoint or retained
routes. Positive address ownership conflicts exclude a route. Discovery updates
never move an already connected stream just to use a preferred address.

The desktop adapter checks for a running JSON inventory, tries alternate CLI
locations after failures/timeouts, and logs discovery failures under Connections.
Saved peer links remain in `tailscale-peers.json` in the app's existing per-user
storage. Failure rotation is transient. Native RDP transport errors permit route
retry; authentication/certificate errors remain terminal. Mobile uses the same
route ordering and rotation with its discovered/authenticated addresses, without
a desktop CLI dependency.

Regression commands:

```
node tests/test_relay_tailscale.cjs
node tests/test_relay_tailscale_discovery.cjs
node tests/test_relay_identity.cjs
node tests/test_relay_mobile_controller.cjs
node --experimental-default-type=module tests/test_relay_rdp_login.mjs
node --experimental-default-type=module tests/test_relay_js_rdp_certificate.mjs
```

Node's module flag is needed for the RDP test imports of JavaScript ES modules.
Development builds run on Acer (Linux) and Silvy (macOS). Silvy's refreshed Acer
routes are `100.89.45.122`, then `192.168.68.144`; both RDP ports were reachable
from Silvy. Desktop policy tests cover Linux/macOS/Windows configuration; mobile
controller tests cover the shared Android/iOS logic. Live Windows/mobile builds
and end-to-end RDP login through both routes have not been validated in this pass.

Windowed remotes use Local (default) or Fit, independently of edge display
settings. Hold Local to select a divisor for the window content or edge
monitor pixels. The same choice is available beside Display size. Unavailable or ignored
requests fall back to Fit without reconnecting. The effective choice appears in
the toolbar. 1:1 is available only when the complete native-sized window fits the
monitor work area and clicking it would change the size. It is omitted when
Local matches the remote or the window is already at 1:1; it is never disabled.
Crop 1:1 still resizes and repositions the crop at its fullscreen source location.
Background geometry updates do not refocus the canvas. Window logging records
explicit activation requests and observed GTK/Qt focus changes.

Validated with `tests/test_relay_sizing.cjs`,
`tests/test_relay_crop_sizing.cjs`, `tests/test_relay_crop_transition.cjs`, and
`tests/test_relay_remote_document.cjs` (the browser tests use `PLAYWRIGHT_MODULE`).
macOS and Windows work-area implementations are source-reviewed; live validation
of this sizing update was performed only on Linux.

Windowed Fit restores the desktop dimensions recorded before Local resized it,
then scales that image. RDP has no physical-screen reset command: its starting
negotiated dimensions are persisted separately as `nativeResolutions.rdp` in
`computers.json`, alongside the display preferences. Subsequent frame sizes do
not overwrite them. Apple uses the server's connection-time display dimensions.

Unexpected Linux X11 BadAtom errors record `x11-bad-atom`, the resource and
request numbers, and a native call stack in the normal application diagnostics.
The app preserves GDK's existing handler and scoped traps; tracing does not
suppress the error or claim that a failed window operation succeeded.

The windowed-remote toolbar keeps 1:1 to the left of the Local/Fit toggle, so
showing or hiding it does not move the toggle. Outward arrows mean requesting
a matching remote resolution (Local); inward arrows mean scaling the desktop
into the window (Fit). The toggle uses 19.2-pixel-high buttons and 16-pixel icons.

Windowed remotes finish restoring their saved content size before requesting a
matching remote resolution. Initial hidden-view dimensions are not Local size
requests. The connection dialog labels its dismissal button Close once the
session is ready, and Cancel while disconnected or connecting.

Edge/full-screen geometry is transient. The viewer detaches its saved ordinary
window state before native hide/reparent/style changes, and only records geometry
while that state belongs to the active windowed remote or crop. The transition
regression injects native geometry callbacks during departure and after entry
into edge mode, then checks restoration and subsequent ordinary window moves.

Hyper crop selection applies the current modifier transition before interpreting
native modifier snapshots. GTK supplies the pre-event mask; Qt can supply the
post-event mask. The complete chord, including releases, stays local rather than
invoking remote Windows shortcuts. `node tests/test_relay_crop_modifiers.cjs`
covers all 24 press orders with both snapshot conventions and normal shortcuts
following the crop.

Crop 1:1 remains visible and is disabled when both the content size and screen
position match the fullscreen crop region. A move or resize enables it again.
GTK, Qt, AppKit and Windows report the content origin in their adapter coordinates;
shared sizing compares it with the same target used by the reset action.
