# Relay behavior specification

This document defines what Relay should do. It is a working specification;
implementation status and test results belong in separate development notes.
Items under **Decisions to complete** are not settled requirements.

## Terms

| Term | Meaning |
| --- | --- |
| Computer | A remote device, independent of its current name or network addresses. |
| Remote | A display provided by another computer that Relay can show and control. A computer can provide multiple remotes sharing one connection; each has its own tile. |
| Route | A way to reach a computer, such as a LAN address or Tailscale address. |
| Connection | An authenticated protocol session with a remote service. |
| Display tile | One remote display in Relay's layout. One computer can have several display tiles. |
| Protocol | Apple High Performance, VNC, or RDP. |
| Encoding | The transmitted representation, such as H.264, Zlib, or ZRLE. |
| Decoder / viewer | The local implementation that decodes and presents it, such as Qt, WebKit, FreeRDP, or Native RDP. |
| Remote resolution | The pixel dimensions supplied by the remote computer. |
| Display scale | Reduction of those pixels when presented locally. Changing this is distinct from requesting a different remote resolution. |
| Edge strip | A narrow red activation region at a screen edge. On the local desktop it is a small window; inside a remote view it is part of that view. |
| Edge view | A remote desktop that slides onto the local screen from the edge indicated by the tile layout. |
| Workspace | An operating-system virtual desktop used to present a remote separately from the local desktop. |
| Windowed remote | A remote display presented in an ordinary movable, resizable window. |
| Crop window | A window showing a selected region of a remote display. |

## General UI rules

Show all options. Unavailable options remain visible, grayed out, and disabled,
with an accessible explanation of why they are unavailable. Do not hide an option
because the platform, remote, installed dependencies, or current state does not
support it. Apply this consistently to protocols, decoders, display modes, audio,
settings, and actions.

## Remote targets

Target capabilities determine the offered protocols. The operating system running
Relay determines which local viewers and decoders are available. These are
separate decisions: for example, Linux Relay can use RDP to view Windows.

For Apple High Performance and Native RDP, **Play audio** is the only audio
switch. Start playback automatically when checked. If a browser requires
interaction, retry on ordinary viewer input without consuming it. Audio can
continue while video is hidden.

### Mac

- Prefer **Apple High Performance** when the server supports it. Offer standard
  VNC as an alternative when available.
- Offer **Auto** encoding selection, the available H.264 implementations, Zlib,
  and HEVC. Auto tries H.264 implementations in the displayed preference order,
  then Zlib, then HEVC. Qt H.264 is first when that viewer is available on Linux.
  Other H.264 choices reflect the installed platform decoders.
- Show the actual protocol, encoding, and decoder in connection
  details; do not label every H.264 implementation as a different protocol.
- Use the shared display-size choices below. Apple High Performance can request
  a desktop size. Ordinary Mac VNC may use a fixed size. Apply the shared
  Local scaling rules to the image the remote actually supplies.

#### H.264 decoder choices

The H.264 entries select local decoding and presentation implementations. They
all request H.264 from the Mac. Their detail must identify the implementation,
whether decoding uses CPU or GPU, and any reason it is unavailable. The tile's
protocol detail provides the same information as the Connection dropdown.

On Linux, the six entries represented by the installed decoder inventory are:

| Order | Implementation | Viewer and decoding | Availability |
| --- | --- | --- | --- |
| 1 | Qt WebEngine / Chromium | Qt viewer; software-preferred H.264 decoding, with GPU presentation by default. Linux viewers use software presentation on NVIDIA 580.196.07 to avoid an OpenGL crash when mapping a window. | Requires an installed, working Qt WebEngine viewer. |
| 2 | Vulkan (`vulkanh264dec`) | WebKitGTK / GStreamer; hardware video decoding through Vulkan. | Disabled when GStreamer gives it rank 0, indicating it is not enabled for automatic use. Installation alone is insufficient. |
| 3 | FFmpeg (`avdec_h264`) | WebKitGTK / GStreamer; software decoding through FFmpeg's libavcodec. | Requires the GStreamer libav decoder plugin, not merely the `ffmpeg` command. |
| 4 | OpenH264 (`openh264dec`) | WebKitGTK / GStreamer; software decoding through OpenH264. | Requires the installed OpenH264 decoder and support for the requested H.264 profile. |
| 5 | NVIDIA NVDEC (`nvh264dec`) | WebKitGTK / GStreamer; NVIDIA hardware video decoding. | Requires a usable NVIDIA decoder and driver. Hardware decoding is not a guarantee of lower latency. |
| 6 | Fake video decoder (`fakevideodec`) | GStreamer test element, not a usable H.264 decoder. | Disabled: it does not support the required H.264 input. It must never be selected for a connection. |

Auto skips disabled entries. For the enabled choices in this inventory, its
order is **Qt → FFmpeg → OpenH264 → NVIDIA → Zlib → HEVC**. Vulkan joins before
FFmpeg only when it is enabled and compatible. The fake decoder is never part
of the fallback chain.

Fallback finds an implementation that can establish a working connection. Once
an implementation works, intermittent failures must not cause a switch to another
one. Retain that choice, diagnose the failure, and recover the connection.

The list is capability-driven, not a promise that every computer has six H.264
choices. Other eligible non-NVIDIA hardware GStreamer decoders precede FFmpeg;
NVIDIA follows the software choices. On macOS and Windows, the system WebView
offers hardware-preferred and software-preferred H.264 choices rather than the
Linux GStreamer factory list. A preference is not proof of which hardware the
system ultimately uses.

### Windows

- Use RDP when offered by the remote.
- Offer **Auto, Native RDP, FreeRDP**. Auto chooses Native RDP when available,
  otherwise FreeRDP. Preserve explicit implementation selections.
- On Linux, offer Auto followed by **Native RDP + GTK, Native RDP + Qt,
  FreeRDP + Qt, FreeRDP + GTK, Native RDP + FFmpeg, Native RDP + Qt (bitmap)**.
  Auto selects the first available path. Native + GTK uses JavaScript bitmap /
  Progressive decoding without H.264. Native + FFmpeg uses GTK/WebKit with the
  installed GStreamer FFmpeg H.264 decoder, sending decoded AVC420/AVC444
  planes directly to GTK; Native + Qt uses Chromium H.264.
  The Qt bitmap option disables H.264 for a direct viewer comparison. FreeRDP
  decodes in its worker with either viewer presenting the pixels. Keep missing
  dependencies grayed out and explain the client, viewer, decoder and limitations
  in the dropdown and tile hover details.
- Use the shared display-size choices below. Local divides the monitor or window
  content backing dimensions by the selected factor. RDP defaults to the display
  scale for logical dimensions at 100% RDP scaling when resizing is available. Otherwise it fits
  the existing image and explains the fallback when the user selects Local.
- Forward remote cursor shapes, including resize and text-selection cursors.
- Report authentication and certificate failures distinctly. A changed server
  key requires an explicit **Accept new key** action.

### Linux

- Offer VNC and/or RDP according to the services actually detected.
- VNC Auto tries **ZRLE, Hextile, Raw**, in that order. Show the encoding in use.
- Use the shared display-size choices. Where VNC resolution changes are not
  supported, edge Local scales the received image and windowed Local falls back to Fit.
- A VNC desktop containing multiple displays produces a tile per display.
  Selecting one tile shows that display, not the entire composite shrunk into it.
- Support a server-provided virtual 4K display alongside its physical display.
  Relay must not imply that it can create a virtual display on every VNC server.
- When using RDP, apply the RDP sizing and viewer rules above.

### Android

- Identify Relay Remote by its advertised capabilities and identity. Prefer its
  Apple-compatible streaming protocol rather than assuming every phone uses VNC.
- Support other Android VNC servers through VNC when advertised or detected.
- Distinguish a mirrored physical display from a separate virtual display.
  Reflect the dimensions actually supplied by the server.
- Rotation updates the image orientation and swaps the viewing dimensions.
  It must not leave stale letterboxing, a sideways image, or a closed window.
- Audio is offered only when the remote and selected connection support it.

### iOS and iPadOS

Do not advertise remote control or an incoming sharing service unless the device
actually provides it. Relay's role as an iOS viewer is separate from support for
an iOS device as a remote target.

## Discovery, routes, and identity

Discovery runs automatically at startup and periodically, with **Scan now** for
an immediate scan. It includes service advertisements, multicast discovery,
reachable LAN devices, saved endpoints, and Tailscale peers and addresses.
Show discovered computers on every operating system even when remote access is
disabled, unavailable, or not installed. Discovering a computer and detecting its
remote-access services are separate tasks.

A green dot beside a remote tile's name means its session is ready or Relay
received a valid protocol reply on that port within the last 65 seconds.
Hovering the name reveals the protocol and port. Track each local forward
separately. A saved address or service announcement alone never lights the dot.
The dot indicates service availability independently of the Connect action.

Discovery must search beyond a fixed list of default ports. Include advertised
ports, saved ports, and nonstandard ports; an all-port TCP search covers ports
1–65535. Prioritize likely remote-access ports and spread remaining probes over
time with bounded concurrency. Discovery must not block the UI, interrupt a
working session, or overwhelm the network. An open port alone does not establish
which protocol it serves: confirm with the relevant protocol handshake.
Find devices promptly without creating substantial CPU or network load.

Reconcile observations before publishing the tile list:

- Combine multiple routes to the same computer and update addresses when they
  change. Keep the existing tile, layout, credentials, and display choices.
- Use stable device identifiers, validated service identity, available MAC
  addresses, and Tailscale peer identity as evidence. A MAC address is not always
  available across a routed network and may differ between interfaces.
- A matching display name or a reused IP address alone is not proof of identity.
  Two computers with the same name remain distinct.
- A LAN advertisement with a numeric route and a discovered DNS hostname that
  matches one saved DNS endpoint for the same protocol, backend, and port reuses
  that tile. A current DNS address record for the saved hostname also matches a
  numeric LAN probe, even when the probe reports only a NetBIOS name. Keep the saved endpoint, credentials, and placement, including when
  its last connection used Tailscale. Do not merge conflicting device evidence
  or use this rule to combine separately configured connections.
- Keep multiple services and multiple displays associated with their computer;
  deduplicating a computer must not remove its additional display tiles.
- Prefer a known reachable Tailscale route when available, and show the address
  actually used by the connection. An old route must not bind a new IP owner to
  another computer's saved credentials.
- Do not first render duplicate tiles and then merge them. Unchanged discovery
  results must not resize, flash, or rearrange the layout.
- Exclude this computer from ordinary remote discovery. Explicit **Connect to
  self** is a separate action.

### Identity, discovery, and connection lifecycle

Keep these three responsibilities separate:

1. **Identity** records which computer and service the user configured. Routes
   do not own the tile, credentials, trusted server key, or display preferences.
2. **Discovery** supplies address and service observations, with their source.
   Its states are unknown, loading, ready, or failed. A failed scan is not an
   empty successful scan; neither establishes that the computer is unreachable.
3. **Connection attempts** try eligible routes and report actual transport,
   authentication, or protocol failures. A discovery source cannot veto a
   connection merely because it has no current observation of that computer.

At startup, use the configured endpoint and retained routes while discovery
refreshes asynchronously. Prefer Tailscale, then the configured endpoint and
other LAN routes. Try every eligible route before beginning another retry cycle;
newly discovered routes participate without discarding the user's configuration.
A successful connection clears its failed-route history. Do not move a working
session to another route just because discovery finds a more preferred one.

Retain stable peer identity when a scan misses a peer. Reject an address when
current evidence assigns it to a different computer; a missing or failed
inventory alone is not such evidence. A replacement Tailscale address for the
same peer supersedes its old Tailscale address. A name match can suggest a route,
but cannot transfer credentials or authorize a tile merge. Authentication and
server-key checks still apply to every route; a route change is not acceptance
of a changed certificate or key.

Show the address actually attempted or connected. Errors identify the relevant
route and failure. Log discovery failures separately from connection failures.
“Retrying” means another bounded connection attempt is scheduled; an unreachable
route must not indefinitely prevent alternatives from being tried.

The same ordering and retry policy applies to desktop and mobile viewers.
Mobile uses discovered and authenticated remote addresses; it must not require
an installed desktop Tailscale CLI. Discovery does not create viewer windows,
steal focus, redraw unchanged tiles, or modify a connected desktop's geometry.

Regression checks cover startup before inventory arrives; missing, failing, and
empty inventories; recovery after discovery failure; three or more routes;
address reassignment; duplicate names; retained keys and credentials; and a
working session remaining undisturbed by discovery updates.

### Protocol and discovery ports

Defaults are probe priorities, not restrictions. Service advertisements and
negotiation can supply other ports.

| Protocol or service | Transport | Usual port(s) | Purpose |
| --- | --- | --- | --- |
| VNC / RFB | TCP | 5900; commonly 5900 + display number | Authentication, framebuffer, and input; arbitrary configured ports are valid. |
| Apple High Performance | TCP | 5900 | Initial Screen Sharing connection and control negotiation. |
| Apple High Performance media | UDP | Negotiated dynamically | Encrypted video/audio and feedback; do not assume TCP 5900 is sufficient. |
| Relay Remote on Android | TCP | 5902 | Current default service endpoint; honor its advertised port. |
| Relay Remote media | UDP | Negotiated dynamically | Media endpoints supplied during connection setup. |
| RDP | TCP; UDP where supported | 3389 | Session connection and optional negotiated UDP transport. |
| mDNS / DNS-SD | UDP | 5353 | Local names and service advertisements, including advertised service ports. |
| WS-Discovery | UDP | 3702 | Discover devices, including Windows computers; does not itself prove RDP is enabled. |
| NetBIOS name service | UDP | 137 | Windows-style name discovery where available. |
| DNS | UDP / TCP | 53 | Resolve hostnames using the system resolver. |
| Tailscale peer discovery | Local Tailscale interface | No fixed remote desktop port | Obtain peer identities and routes, then probe the remote service ports over those routes. |

An all-port TCP search does not mean blindly probing all UDP ports. UDP discovery
uses the relevant discovery protocols; media uses negotiated endpoints.

## Desktop presentation

### No letterboxing

Remote views must not show letterboxing or pillarboxing: no unused bands above,
below, or beside the remote image. This applies to edge views, workspaces,
windowed remotes, crop windows, and mobile views, including during opening,
resizing, rotation, and display-mode changes. Preserve image proportions without
stretching. Match the viewing area's geometry to the image or, where supported,
request a remote resolution matching the viewing area. Do not silently crop
content to hide a mismatch; cropping and mobile zoom/pan are explicit user actions.

### Layout and edge views

Display tiles have square corners and touch where their virtual displays touch.
The grid and tiles appear together after loading, using the selected theme.
Discovery and preview refreshes do not change tile geometry.

Tiles connected to Local through touching sides form the edge-navigation layout.
The direction of a neighboring tile determines its activation edge. Two tiles
can touch each other while their entire group remains detached from Local.
New sessions outside this layout start windowed. On **View** or edge-strip
entry, use edge mode only if a chain of side-adjacent, viewable or sleeping
tiles leads back to Local. Otherwise use a window. Moving tiles, refreshing
the layout, and losing or restoring intermediate connections must leave
existing presentations unchanged.

Edge strips appear automatically for viewable neighbors. A strip leading to a connected neighbor is red. A strip leading to a sleeping neighbor is orange and wakes it when activated. Orange indicates that Relay has stopped nudging. Control, video and audio stay connected while macOS manages display power. Its hidden viewer window stays ready; activating the edge displays the connecting message across the entire monitor, including the taskbar, in that same window while the remote resumes. Relay also prepares a hidden viewer for a saved sleeping Mac after restart. The arrangement grid shows orange on both sides of a shared boundary when either tile is asleep.
Place all six pixels of each strip inside the monitor, flush with its edge.
The top strip begins at the monitor’s first row and the bottom strip ends at
its last row.
Show the corresponding boundaries between tiles too. Entering an edge view slides
the remote window over the stationary local desktop, just far enough to place it
entirely onscreen. A smaller remote does not cover the unused local desktop.
The return strip belongs to the remote view, creating the appearance that the
local strip moved with it. Start moving the window as soon as the edge activates.
Video recovery, first-frame presentation and clipboard synchronization must all
allow the slide to finish on time. Do not warp the local pointer as part of the animation.

#### Edge activation and re-entry

1. Entering an eligible strip starts a 500 ms timer for its connected neighbor, in either direction.
2. Each crossing fires once. A strip that appears beneath a stationary pointer
   requires the pointer to leave and re-enter before hover can activate it.
   Inside a newly shown remote, moving into the desktop interior arms its strips.
3. Ignore hover while dragging or while a desktop transition is in progress.
   Returning to Local must not immediately activate another remote.
4. A deliberate primary click on a remote strip can return to Local or continue
   to its connected neighbor without first moving into the desktop interior.

**Ctrl+Shift+Escape** returns to the local desktop independently of edge hover.

In a fullscreen edge viewer, tap either Shift key once for each layer to
bypass, then move to the edge within three seconds of the last tap. A tap is
a press and release within 350 ms without another key or mouse action.
Each viewer consumes its first tap, dims its strips, shows “Passing through”
with a count for multiple taps, and forwards further taps and pointer input.
The inner viewer can then use its ordinary hover or click. Keep passing input
while the pointer stays at the edge so the outer viewer cannot also switch.
Return to normal on moving back inside, losing focus or leaving the viewer.
No session coordination is required. Local desktop strips are unchanged.

#### Edge dwell

The dwell gives someone passing through a strip on the way to the taskbar time
to move back into the desktop. Someone who parks the pointer against the edge
should still switch after 500 ms. The pointer stays onscreen. A leave reported
anywhere on the strip side of its inner edge can occur while the pointer is
still within the strip’s width.

Start the timer on the first eligible hover. An unhover cancels it only when
the reported point lies inside **all four strips’ inner edges**. In monitor-local
coordinates, for strip thickness `s`, that means
`s <= x && x < width - s && s <= y && y < height - s`. The next hover then
starts a full 500 ms. An unhover anywhere in the perimeter band preserves the
original deadline, including a move from the top strip into the left strip at a
corner. A subsequent hover before expiry also preserves that deadline. On expiry,
activate the neighbor at the original edge once without querying the pointer. Keep all four strips fully onscreen.

To diagnose boundary leaves, record the edge, event coordinates, and elapsed time for leaves and
re-entries while the timer is pending. Exclude strip hiding and remapping from
the boundary-leave count. Wayland leave events omit coordinates. On Hyprland
Relay reads the compositor cursor position when handling the leave. If the
position is unavailable, cancel the pending timer.

### Workspaces

Workspace mode presents remote desktops in operating-system virtual desktops.
It is distinct from sliding an edge view over the local desktop. Switching
workspaces must preserve connections, remote sessions, and user-owned tile layout.
Only the visible remote views require video presentation; audio can continue.
The preference must describe platform availability rather than silently doing
nothing on unsupported systems.

### Display size

Edge views offer **Local, Native 1×, Native 2×, Fit**:

- **Local** is the default. Request the local display's pixel dimensions divided by the Local factor when
  supported. If the received desktop fits within the display's backing pixels,
  enlarge it proportionally until one dimension fills the screen. An exact
  match stays at 1×, including above 4K. For larger desktops, use the Native
  reduction of 2× above 4K or 1× otherwise.
- **Native 1×** keeps the remote resolution and presents pixels 1:1 when they fit.
- **Native 2×** keeps the remote resolution and halves both displayed dimensions.
- Both Native choices scale down further when necessary to fit the local view.
- **Fit** keeps the remote resolution and scales up or down to fit.
- Above 4K means the longer dimension exceeds 3840 or the shorter exceeds 2160.
  Portrait is handled identically; exactly 3840×2160 remains 1×.
- Scaling always preserves proportions. The viewing window fits the image;
  unused monitor space remains local desktop, rather than letterboxing.
- Edge and windowed choices persist separately. Moving a tile must not overwrite
  either choice. Protocol options describe the remote service, independently of
  the local decoder or operating system.

### Windowed remotes

A windowed remote is an ordinary movable, resizable window. It uses the shared titleless toolbar style, with minimize,
maximize, and close controls, and no hamburger menu. Reconnecting in the background
must not steal focus. When an interrupted connection recovers, its window returns
on the same remote display with its previous frame and minimized or maximized
state. A session with no window stays in the background. After an explicit
disconnect, the next connection starts according to the layout.
Close follows Relay's background behavior: minimize rather
than discard the connection and its taskbar entry.

The windowed connection dialog and toolbar offer **Local** and **Fit**, independent
of the edge/workspace selection:

- **Local** is the default. Divide the window's content pixels, excluding
  its toolbar, by the Local factor. Update the request after resizing. Hold
  Local to choose 2×, 1.75×, 1.5×, 1.25× or 1×. Share this setting with edge
  Local for the same remote and protocol. Allow
  arbitrary window proportions while the server matches the request.
- If Local is unsupported or the remote does not match the request, use **Fit**
  and indicate that effective mode. Preserve the Local preference for a new
  connection. A failed size request must not disconnect the desktop.
- **Fit** restores the desktop resolution from before Local resized it, then scales its image to the window. For RDP, retain the starting negotiated size separately from the current size across connections.
  Preserve proportions and constrain resizing to avoid letterboxing. Switching
  to Fit preserves width when adjusting height to the image's aspect ratio.
  While maximized, keep the system work area and fit the image within it.
  Restoring returns to the previous window frame.
- Show **1:1** only when native-sized content plus the complete window frame and
  toolbar fits the current monitor's ordinary work area, excluding panels and
  docks/taskbars, and only when it would change the current window size. It
  resizes the window without repositioning it. Hide it while Local matches
  the remote to the window or the image is already at 1:1; never gray it out.
  Both enlarged and reduced images can use 1:1 when native size fits.
  Otherwise omit 1:1; maximize remains available.
- Edge/full-screen windows do not persist geometry. Entering or leaving an edge
  remote must not change the saved position or size of its windowed remote.
- Crop windows retain their separate 1:1 resize-and-reposition action below.

Background discovery, geometry updates, and received frames must not focus or
raise a windowed remote. Explicit user activation may do so.

Moving between windowed and edge presentation must leave correct size, position,
resizing handles, and activation strips. Neither transition may progressively
enlarge the window or leave its title bar offscreen.

### Crop windows

To create a crop window, view the remote and hold **Hyper**—
**Ctrl+Alt+Shift+Super** on Linux/Windows, or **Control+Option+Shift+Command**
on macOS—while dragging with the left mouse button around the desired region.
Show the selection rectangle during the drag. Releasing the mouse button creates
the crop window **in place**: its image occupies the same local screen rectangle
as the selected region immediately before cropping. Place window chrome around
that image; do not shift the image down by the title-bar height, center the window,
or cascade it. Preserve the selection's displayed size and account for monitor
origins and display scaling. Subsequent restores use the crop's last user-chosen
position and size. **Escape** cancels
selection without changing the remote. Handle the selection gesture locally;
do not send its drag or leave held modifiers on the remote computer.

A crop window shows a selected region of a remote display. There can be one crop
window per remote; there is no separate Pin mode. Entering the remote through an
edge shows the full display in a separate native window. Keep the crop window
stationary underneath, including when it belongs to that same remote. Fill its
content area with the theme background while the live view is in the fullscreen
window; do not retain a screenshot or create a second decoder. Returning locally
resumes it without hiding, remapping,
or repositioning the crop. Both presentations share the connection. Full-view and
crop geometry are stored separately.

The crop title bar has a **1:1** action. It restores native pixel size and moves
the crop to the position occupied by that region in the fullscreen remote.
Account for local display scaling and monitor origins. This is a one-time size
and position reset; subsequent movement and resizing remain available. Keep the
action visible but gray it out when both the crop position and size already match
that target. Moving or resizing the crop enables it again.

A visible crop counts as visible video. Hidden or minimized crops do not require
painting. A crop must display its current image immediately, without requiring a
drag or resize to make the image appear.

## Mobile Relay

Show a discovered-host list with a connection-settings control on each entry.
Connect to a remote only while viewing it, rather than maintaining all desktop
connections. Provide a viewer menu to return to the list.

Pinch and pan operate locally. A tap clicks the corresponding remote location;
tap-drag can drag remotely. External keyboard and mouse operation must not force
the software keyboard open. Provide an explicit way to open the keyboard for
remote login fields. Panning must allow the user to bring remote content into a
comfortable reachable position.

## Connections and visibility

For each connection attempt, including retries and return from Sleep, send a unicast Wake-on-LAN magic packet when the MAC and a usable LAN address are known. Start connecting immediately. Discovery probes do not request a wake. Resolve saved .local names through the OS on each scan, including computers without Tailscale. Use fresh LAN replies first for both wake and connection. Keep a working session on its current route. When discovery is silent, use the saved LAN address unless it belongs to another device. A failed connection attempt must not refresh the saved address. A fresh neighbor address may target a wake packet but only a successful session can update the saved hardware identity.

Connected means the session is established. Retrying means a retry is actually
scheduled or underway. Show actionable authentication, trust, and transport errors
in the connection dialog without dismissing it prematurely. The dialog shows
Connecting… during an attempt and counts down to a scheduled retry. Its action
changes from Connect to Stop during either state and to Disconnect once ready.
Stop cancels the attempt and its retries. Close dismisses the dialog while the
connection continues. Reserve space for the status and all three action labels.

Stored passwords appear as dots and cannot be revealed. A newly typed password
may be revealed during that entry. Disconnect does not dismiss the dialog.

Pause unnecessary video work when a view is hidden, minimized, or fully covered
by another remote. Include crop windows in visibility decisions. Audio continues
when enabled. Pausing local decoding must not log out the remote, break input,
stop keep-awake behavior, or require reconnection when the view becomes visible.
Resume with a valid current image, without flashing stale frames.

### Apple video health

Monitor video reception even while decoding is paused offscreen. After 30 seconds
without authenticated video, request a fresh keyframe and allow six seconds for
a response. Do not send these health probes while video continues arriving.
Audio and control traffic do not establish video health. An intentionally paused
Relay Remote transmission is excluded from this silence check.

Validate the response without enabling offscreen decoding. If video remains
silent, renew the media session on the existing authenticated control connection.
If a visible viewer waits six seconds for a requested keyframe, renew media on
the same connection. Allow the replacement 12 seconds after setup for its first
decoded picture (or a validated keyframe while hidden).
Reconnect the whole session only if media renewal fails, retaining the selected
encoding and decoder. A hidden replacement stream must remain undecoded. Healthy
streams must not be reset by periodic endpoint announcements.

Relay Remote advertises `mediaRenewal` in its encrypted device information.
When supported, replace the H.264 keys and packet counters on the existing
session. Keep the display, input and sockets open. Discard feedback from the
previous stream. If the phone supports pause but rejects replacement offers,
pause and resume its encoder once and allow six seconds for a fresh picture.
Rotation already restarts the phone encoder. Request a keyframe only when
visible and keep the existing stream through the size change.

Discovery must skip active and connecting routes even when the saved device
ID differs from the discovery ID. Only an authenticated viewer may replace
the current viewer. Reading a service banner must never interrupt playback.

Before replacing or closing a failed stream, record packet, picture, keyframe,
decoder submission and presentation counts, plus the time since the last video
packet. When recovery was in progress, include the counters from its start.
Record unexpected Qt viewer exits from the supervising process. Keep these
events in Relay’s log and in a bounded `video-failures.jsonl` beside its
settings so ordinary traffic cannot rotate the failure evidence away.

## Settings

**Settings…** contains Relay-specific preferences. **Settings…** opens the shared
Nicotine dialog, including theme, logging, and update controls. The menu ends,
from bottom upward, with Quit, About, Settings, Settings; app actions may precede
them. About includes the app version.

Preferences persist across restarts and rebuilds. Controls remain in stable
positions. A checkbox changes its checkmark immediately, without closing the
containing menu. Retain existing setting defaults unless specified otherwise.

### User preferences

| Setting | Required behavior |
| --- | --- |
| Use workspaces | Use OS virtual desktops where supported; keep this separate from edge-view presentation. |
| Keep remote awake | While connected, nudge the pointer one pixel and back after each idle minute, including offscreen. The duration sits beside the checkbox and is disabled while unchecked. The duration defaults to **Always**, so the period never expires. Otherwise stop after the configured period since input was last sent to that computer. Keyboard, mouse and scroll input through any of its views, including crops, renew the period. Start the period once on the first connection. Preserve its deadline across reconnects and Relay restarts. An idle Mac using Apple High Performance enters **Sleep** once no visible desktop, crop or audible playback needs its session. Sleep stops nudges and keeps control, video and audio connected. Return wakes the display and resumes decoding on the existing stream. If control was lost or fresh video fails, retry transient connection failures within a 90-second wake deadline. Its edge and View action immediately present the remote window with a spinner above the local waking message and a Close button over the selected tile’s saved preview while it connects. Forward input after the first frame. The opposite edge, Close, or Escape returns the tile to Sleep. On failure, show the reason and Close. Automatic connection attempts remain hidden. |
| Share clipboard | Share supported clipboard contents with the active remote. Apple connections support text and images; large transfers must not starve input or media. |
| Show shared clipboard | Control the clipboard feedback overlay independently of clipboard transfer. |
| Show sent keys, mouse buttons and remote mapping | Control the input feedback overlay. |
| Show current encoding and decoder | Show the actual media implementation and resolution. |
| Show audio buffer size | Show queued milliseconds, target and recent signal activity where supported. |
| Show local always-on-top apps over remote desktops | Control whether those local windows remain visible above remote views. |
| Show local pointer as dot when remote pointer is visible | Default on. Use a dot only when the remote pointer is actually visible; do not substitute an invented remote cursor for one embedded in the stream. |

### Diagnose and optional components

- **Disable GTK acceleration** defaults off. WebKit normally chooses acceleration within its driver restrictions.
- **Force GTK acceleration on NVIDIA** is unavailable while GTK acceleration is disabled and defaults off. Explain that it enables
  WebKit's NVIDIA acceleration and may cause Relay to freeze or crash.
- Detect optional Qt support and explain availability. Installation is an
  explicit user action, not an automatic dependency change.
- Keep **Restart** visible and disabled until a changed setting requires restart.
  Holding Shift enables an explicit restart without a setting change.

## Decisions to complete

- Exact workspace assignment policy, its interaction with detached windowed
  remotes and multiple displays, and whether it reserves workspaces exclusively.
- Whether corner-only adjacency creates corner strips, and how ambiguous corner
  entry chooses a destination. Deferred.

## To do

- **Detect competing remote clients.** When two Relay clients repeatedly take
  over the same remote session, recognize the server's session-replacement reason
  rather than treating it as an ordinary network failure. Stop the automatic
  retry fight, explain that another client took over, and let the user explicitly
  choose to reconnect. Include the other client's identity when the server makes
  it available. Do not infer a takeover from a generic disconnect alone.

### Desktop reconnect and sharing detection (0.1.628)

Keep the last initialized window or edge presentation in memory across failed
handshakes, automatic retries and manual Stop/Connect. Forget it on removal or
endpoint replacement. Restore the window on the first usable framebuffer.
On macOS preserve full display separately from work-area zoom.

For an undecided sharing dialog read the 12-byte RFB greeting without sending
credentials. Select Apple for RFB 003.889. Ignore stale replies, explicit mode
changes and entered credentials. A failed VNC attempt with an Apple greeting
can suggest Apple with a blank password. This does not transport UDP over SSH.
