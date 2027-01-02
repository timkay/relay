# Relay feature guide

## Overview

Put your Mac to the left of your laptop and your Windows PC to the right. With Relay, moving the pointer to the left edge brings up the Mac. Come back to your laptop, cross the right edge, and your keyboard and mouse now control the PC.

You can also work on two computers side by side or bring just one live chart, terminal, or camera feed onto your desktop. Choose a view for each task and switch between them on the same connection.

[Download Relay](https://nicotine.thingcontrol.com/apps/relay/) · [Keyboard shortcuts](KEYBOARD.md) · [Connect your first computer](#automatic-discovery-and-configuration) · [Update Relay](#automatic-updates)

The screenshots use Relay’s interface with sample computers, a demonstration desktop, and an example update. Menus, window controls, and available codecs vary by platform.

## Built with Nicotine

**A remote desktop client with three protocols, live crops, and audio fits in a 1.30 MB Windows download.** Relay is built with Nicotine, an AI-first platform for developing cross-platform apps in JavaScript. Nicotine applications can target Linux, macOS, Windows, Android, and iOS. Developers can share the parts of an app that work the same everywhere and take advantage of what each device does best.

Here’s how the complete Windows x64 downloads compare. The links identify the packages used for this comparison.

| Application | Windows installer | Download |
| --- | --- | ---: |
| [Relay 0.1.617](https://nicotine.thingcontrol.com/downloads/relay/relay_1.1.617.0_x64.msix) | MSIX | **1.30 MB** |
| [1Remote 1.3.2](https://github.com/1Remote/1Remote/releases/tag/1.3.2) | .NET 10 x64 MSI | 16.86 MB |
| [RustDesk 1.5.5](https://github.com/rustdesk/rustdesk/releases/tag/1.5.5) | x86_64 MSI | 26.87 MB |

Relay 0.1.617 for Linux is **1.10 MB** and the 0.1.620 Mac installer is **1.84 MB**. Sizes use decimal megabytes and measure downloads only. Installed prerequisites and feature sets differ. [Relay release catalog](https://nicotine.thingcontrol.com/updates/com.thingcontrol.relay.json)

Relay implements its own Native RDP client in Nicotine JavaScript. For compressed bitmap updates, the client passes the compressed data straight to the viewer, where it’s decoded and drawn. This saves a trip through a separate worker and avoids copying a full decoded desktop between processes. FreeRDP remains available on supported systems.

Small downloads can still deliver high-resolution video. In a local Linux playback test, Relay’s Qt viewer kept pace with a 60 fps, 4K H.264 clip, decoding all 120 frames in order. The test measured decoding and drawing with synthetic video. Network conditions and the remote computer also affect live sessions.

[Explore Nicotine](https://github.com/timkay/nicotine) · [Read about Relay’s built-in RDP client](apps/relay/rdp/javascript/README.md)

## Edge remotes

An **edge remote** is a remote display you reach by moving the pointer through a screen edge. Arrange the tiles the way you want to move between computers.

![Relay with a Mac on the left, a Windows PC on the right, and two other computers above and below the local laptop](screenshots/guide/edges.png)

1. Connect to a computer. Drag its display tile until it shares a side with **Local**. Touching corners alone won't create a crossing.
2. Look for the red line between the tiles. Rest the pointer at that edge of your physical screen for half a second. Move back toward the center to cancel.
3. Once inside the remote, move away from the edge. To come back, rest the pointer on the opposite edge. You can also cross directly to another connected neighbor.

**Press Ctrl+Shift+Esc to return to your local desktop** from anywhere in the layout. An orange edge marks a sleeping remote. Crossing it asks Relay to wake the display.

For a remote running its own copy of Relay, tap **Shift** once and move to the edge within three seconds. The outer viewer shows **Passing through** and lets the inner viewer handle the crossing. Tap once for each layer you want to bypass.

## Cropped remotes

A **cropped remote** is a live, interactive window onto one rectangle of a remote display. For example, you can watch the temperature graph below while writing a report on your laptop.

1. Open the full desktop through an edge. Hold **Ctrl+Alt+Shift+Super** on Linux or Windows, or **Control+Option+Shift+Command** on Mac. On a Windows keyboard, Super is the Windows key.
2. Drag with the primary mouse button around the area you want. The outline shows exactly what the crop will include. Press **Esc** during selection to cancel.

![Selection rectangle around the temperature graph on the remote workstation](screenshots/guide/crop-selection.png)

3. Release the mouse button. The selected region opens in place. Move or resize the window, click inside it to focus it, and interact with the remote controls.

![The resulting live crop contains only the temperature graph](screenshots/guide/crop.png)

Relay remembers one crop per remote. Making a new selection replaces the old one. The crop stays at the same screen coordinates even if an application moves underneath it on the remote computer.

You can visit the full desktop to make a change. The crop pauses while the full view uses the connection, then resumes in its saved position when you return. **1:1** restores the crop’s native size and original position.

## Windowed remotes

A **windowed remote** puts the entire remote display in an ordinary desktop window. Use it when you need to see the remote application’s menus and surrounding windows alongside your local work.

![A windowed remote showing the entire monitoring dashboard, its sidebar, and Relay’s display controls](screenshots/guide/windowed.png)

Drag the tile away from the connected group so there’s a gap between it and the tiles leading back to **Local**. Open the connection and choose **View**. Repeat for any other desktops you want to see at the same time.

Resize the window or use the toolbar to choose **Local** or **Fit**. Maximizing uses the desktop’s available work area, so the Mac Dock or Windows taskbar can remain visible. Relay remembers the window’s position and size. If the connection drops, Relay restores the window even if you stop retries and click Connect later. A minimized window stays minimized. On Mac, a window filling the display returns to that size.

On Mac, click the green button to fill the display in the current Space, covering the Dock and menu bar. Click again to return. Option-click to maximize within the available desktop or restore the window. Hover over green to see both commands. The arrows change to a plus while you hold Option in windowed mode.

## High-performance remote access

**Use Apple High Performance screen sharing from Linux or Windows.** Apple’s own High Performance workflow pairs two Macs. With Relay, only the computer sharing its desktop needs to be a compatible Mac. You can work from a Linux PC, a Windows PC, or another Mac. [Apple’s High Performance requirements](https://support.apple.com/guide/mac-help/mchl1883115d/mac)

| Remote computer | Choose | What to expect |
| --- | --- | --- |
| Compatible Mac with Screen Sharing enabled | **Apple** | High-speed video, optional audio, and desktop size requests. Use your Mac account and password. |
| Windows PC or another RDP server | **RDP** | Auto prefers Relay’s built-in Native RDP client. FreeRDP is an option where installed and supported. |
| Linux workstation, older Mac, or other VNC server | **VNC** | Use the credentials configured on the server. Some servers provide a fixed desktop size. |

When adding a computer, enter its host and port and leave the field. Relay recognizes Apple Screen Sharing from the server greeting. You can still select VNC for a separate VNC password. Relay clears the password when switching methods. An ordinary SSH local forward carries the control connection only. Apple H.264 also needs a working UDP media path.

<img src="screenshots/guide/apple.png" width="480" alt="Apple connection with H.264, Play audio, Local display size and Mac account fields">

Start with **Auto** for encoding. The example selects **H.264** explicitly. If a Mac accepts your credentials but video never appears, check that the connection allows the UDP traffic used by Apple’s media stream.

## Automatic discovery and configuration

Enable screen sharing or remote desktop access on the computer you want to control. Open Relay on the computer you’re using. Relay looks for computers on your network and checks reachable Tailscale peers for remote services.

![The application menu shows Add computer and Scan now above the desktop grid](screenshots/guide/discovery.png)

- **Already on the grid?** Select the computer and choose **Connect**. Check the detected service and enter its credentials. A computer can appear before a sharing service becomes available.
- **Just enabled sharing?** Open the three-line menu at the top right and choose **Scan now**.
- **Have an address?** Choose **Add computer…**, enter a descriptive name and hostname or IP address, then check the port and protocol. The usual ports are 5900 for VNC or Apple and 3389 for RDP.

<img src="screenshots/guide/connection.png" width="480" alt="Add computer dialog for Linux Lab using VNC and port 5900">

Select **Remember password and connect at startup** to have Relay reconnect when it launches. Relay stores the password locally. If you also want Relay to open when you sign in, enable **Start at login**.

## RDP certificates

On desktop, each tile remembers up to five approved certificates per IP address or hostname across all ports. Every SSH forward on the same loopback address on that tile shares this trust. Use separate tiles for unrelated servers. Passwords are saved separately and may need to be entered again.

Before accepting a new or changed certificate, hover over **Accept key** and compare the entire SHA-256 fingerprint with the one shown by the server through a trusted channel. Approving a sixth key removes the least recently used one. Authentication refreshes recency. Checking a certificate or declining it leaves the list unchanged. Removing the tile removes its saved certificates.

## Ubuntu login screen fails to appear

If RDP activates but the graphics channel never opens, Relay may suggest checking the NVIDIA kernel driver. RDP does not report the server’s driver versions. On Ubuntu with NVIDIA, compare the running version from `cat /sys/module/nvidia/version` with the installed version from `modinfo -F version nvidia`. Check the system journal for an NVIDIA API mismatch and a GNOME Shell EGL failure at the connection time. When an update left the older kernel driver loaded, save work and arrange a reboot with a way to regain remote access.

## Connection continuity

**Wake a sleeping computer.** When Relay knows the hardware address and has a usable LAN route, it sends a Wake-on-LAN packet as it starts connecting. The remote computer and its network adapter must support wake and have it enabled. Browsing the list of computers leaves sleeping devices alone.

**Recover from interruptions.** After a temporary network failure, Relay starts retrying within seconds and continues in the background. If the server rejects your credentials or another viewer takes over a session, read the tile’s message before reconnecting. A lost Apple video stream can recover over the existing control connection.

**Keep a session ready.** Open **Settings → Relay** and check **Keep remote awake for**. Choose **Always** or an interval from two minutes to eight hours. Each keyboard, mouse, or scroll action sent to that computer renews the interval, including actions inside a crop.

![Relay preferences showing Keep remote awake for one hour, clipboard sharing and diagnostic options](screenshots/guide/app.png)

The timer applies separately to each connected computer. Reconnecting or restarting Relay preserves the deadline. If you leave a remote running overnight, a time limit lets its usual sleep policy resume after you stop working.

## Seamless interaction

- **Copy and paste across machines.** Enable **Share clipboard** in **Settings → Relay**. Copy text locally, enter the remote, and paste. Copy back the same way. With Native RDP you can also paste a local image into a remote application that accepts bitmaps. Transparency is lost. Image transfer back from the remote is unavailable with Native RDP. The active remote handles clipboard exchange.
- **Keep sound playing.** Choose **Play audio** for Apple High Performance or a supported Native RDP connection. Minimize the viewer to keep listening while Relay pauses unnecessary video work.
- **Keep a local tool visible.** Enable **Show local always-on-top apps over remote desktops** where supported. A local clock or monitoring window can stay visible as you switch.
- **Use desktop shortcuts.** On supported Linux desktops, turn on **Use workspaces**. Relay puts the local desktop on workspace 1 and assigns remotes to other workspaces. Your usual workspace shortcuts take over from the screen edges. [Workspace controls](apps/relay/WORKSPACES.md)

## Mobile devices

**Control a desktop from your phone.** On Android or iOS, tap **Discover** to refresh the host list or **Add host** to enter an address. Tap a host to open it. Use the three dots beside a host to review its connection settings.

<img src="screenshots/guide/mobile.png" width="320" alt="Relay mobile host list with Discover, Add host and a separate menu beside each computer">

Tap to click. Pinch to zoom and slide to pan. To drag an item on the remote, tap once, then quickly touch the same spot again and drag. Use **Keyboard** to type into a remote field, **Fit desktop** to see the whole display, or **Hosts** to return to the list.

**Control an Android device from your computer.** Use the Relay Remote companion on the phone. Pair through Android’s **Wireless debugging** settings, then choose between mirroring the phone and opening a separate Android desktop. Choose **Quit** in Relay Remote to stop sharing. [Relay Remote setup](apps/relay-remote/)

## Application integration

Open Relay’s three-line menu to enable **Start at login** or **Always on top** where available. Closing the main window can keep your sessions running in the background. Use **Quit Relay** to exit the application. In **Settings → Closing apps**, you can find background apps and bring them back into view or quit them.

In **Settings → Themes**, check **Apply to** before changing the appearance. Choose **Relay** for this application or **All apps** to set the shared Nicotine default. Follow the system appearance, choose Light or Dark, or edit a custom palette. The preview shows your colors and text contrast as you work.

<img src="screenshots/guide/themes.png" width="700" alt="Settings with Relay selected as the theme scope, six editable colors and a live contrast preview">

## Display and video optimization

| What you want | Choose | Result |
| --- | --- | --- |
| More working space when you enlarge a window | **Local** | Asks a supported remote to match the viewing area. Relay falls back to Fit if the request cannot be met. |
| The remote’s existing desktop layout | **Fit** | Scales the picture proportionally. Extra space can appear around the image in a maximized window. |
| A pixel-level view | **Native 1×** in edge mode | Preserves the remote resolution and shows one remote pixel per local pixel when space permits. |
| A large desktop on a smaller screen | **Native 2×** in edge mode | Halves the displayed width and height, then reduces further if necessary. |

Hold **Local** on the window toolbar to choose **2×**, **1.75×**, **1.5×**, **1.25×** or **1×**. A short click switches back to Local with your saved size. You can also choose the scale beside **Display size** in the connection dialog. The same scale applies to Local in both edge and windowed views on that computer and protocol.

A higher number makes text and controls larger. For example, with 3000 × 1800 available pixels, 2× requests 1500 × 900 and 1.5× requests 2000 × 1200. RDP defaults to 2× on a 2× Retina display. The remote must support resizing. Protocol limits and rounding can affect the final dimensions.

Relay saves edge and windowed choices separately. In a window, **1:1** appears when the native image and window controls fit on the monitor and the action would change the size.

For video, try **Auto** first. If motion stutters, enable **Show current encoding and decoder** under **Settings → Relay**. Compare the available choices using the same moving scene. Apple connections can offer H.264, Zlib, or HEVC. VNC offers ZRLE, Hextile, or Raw. On Linux, **Optional components** lists detected components and may offer Qt installation instructions.

## Automatic updates

### Spot the dot

An amber dot on the three-line menu in the upper right tells you an update is available. The green **Network** indicator reports connectivity separately.

<img src="screenshots/guide/update-dot.png" width="700" alt="Amber update dot on Relay’s three-line menu button at the upper right">

### Open the update

Click the menu and choose **Update available…**, marked with the same amber dot. You can also go directly to **Settings → Updates** and select **Check now**.

<img src="screenshots/guide/update-menu.png" width="700" alt="Open application menu with an amber dot next to Update available">

### Check the version and install

The **Updates for Relay** panel shows the installed version and the offered version. This example goes from 0.1.619 to 0.1.620. Expand **Details** for more information, then choose **Update**.

<img src="screenshots/guide/update-settings.png" width="720" alt="Updates for Relay showing installed version 0.1.619, available version 0.1.620, and the Update button">

On a Mac with the direct download, Settings closes when macOS Installer takes over. Follow the installer prompts, then reopen Relay and check **About…** for the new version. Store installations use their store’s update process.

To change automatic checks, select **Relay** under **Apply to** and choose **Use global setting**, **On**, or **Off**. Select **All apps** to set the shared check frequency to every 15 minutes, daily, or weekly.

## Diagnostics and troubleshooting

| Symptom | First check |
| --- | --- |
| An edge does nothing | Look for a shared red or orange side. Check whether **Use workspaces** is active. Move inside the desktop and approach the edge again. |
| A computer appears but won't connect | Check that sharing is enabled, confirm the protocol and port, then use **Scan now**. |
| The server disconnected Relay (RDP 0x1) | The server ended the connection without specifying why. GNOME Desktop Sharing does this when the screen locks. If locked, unlock the remote computer and reconnect. |
| Two pointers appear | Enable **Show local pointer as dot when remote pointer is visible** in Relay preferences. |
| A shortcut goes to the wrong computer | Enable **Show sent keys, mouse buttons and remote mapping** and try the shortcut again. |
| A window disappears after reconnecting | Check the taskbar or Dock for a minimized viewer. On Mac, check **About…** for version 0.1.628 or later. |

### Record just the problem you need to investigate

Desktop Relay keeps basic startup and error records. Detailed logging defaults off. Open **Settings → Debugging**, select **Relay**, and clear **Follow all-apps setting** to choose individual categories.

![Relay debugging with Connections and Windows selected for a reconnect investigation](screenshots/guide/debugging.png)

For a missing window after reconnect, select **Connections** and **Windows** as shown. For video or audio, select **Media**. For keyboard and pointer issues, select **Input**. Reproduce the problem after enabling the categories, then restore your previous settings.

If H.264 negotiation succeeds but no image arrives, Native RDP can retry once with Progressive graphics. This leaves the remote display settings unchanged.

A first-image timeout records elapsed time, activation state, desktop size, graphics capabilities, open channel, frame start, mapped surfaces, and byte counts in the basic error log. The basic rdp-first-image event records the first payload encoding separately from capabilities. Complete graphics messages include setup commands. Pending bytes measure an incomplete graphics message. A zero count alone cannot establish whether the server sent pixels.

Choose **Settings → Debugging → Open log…** to inspect the results. Pause and filter the display to locate the relevant event. **Copy** includes the entire retained log, including entries hidden by the filter. Review the text before sharing it.

Under **Settings → Report an issue**, describe what you expected and what happened. Review the system information before choosing **Submit issue** or **Diagnose with AI**. The AI option sends the description and displayed system information to Cloudflare Workers AI.

## Shared SSH profiles (desktop)

Open **SSH Tunnels…** from the Relay menu or **Settings → SSH**. Add one
entry per bastion. Relay stores these entries in its per-user settings.json.

- **Address** accepts `ubuntu@bastion:2222` or `!script`.
  The username defaults to the matching SSH config User, then the local user. The port defaults to 22.
  A relative script path starts in your home directory. Enter any arguments
  the script requires after its name. Quotes group words. Relay adds no
  flags and does not use a shell. Use only a trusted executable. It must
  print one IP address with an optional port, e.g. `192.0.2.1:2222` or
  `[2001:db8::1]:2222`. Include the SSH username before the exclamation
  mark, as in `ubuntu@!script`, if it differs from your local username.
- **Targets** accepts names separated by commas or spaces, for example
  `timkay@acer:3391, timkay@silvy`. The target username prefills desktop
  sign-in. Only the bastion receives an SSH login.
- **Discover…** optionally runs `tailscale status --json` on the bastion.
  Check the peers you want and choose **Use selected**. Relay remembers
  their IPv4 addresses. On a forwarding-only account, enter targets by
  hand. Use the destination IPv4 address for Apple H.264 and audio on
  port 5900. The editor uses tunnel unit 93 and client address 10.253.93.2.
- Verify the SHA256 fingerprint against the bastion's Ed25519 host key
  through an independent channel before accepting. Relay remembers your
  approval even if login or discovery fails. Relay checks the saved
  pin on reconnect and stops if it changes. An explicit profile key takes precedence. Otherwise Relay checks
  the local SSH agent and identity files. To restrict selection to a specific
  key, set IdentityFile in `~/.ssh/config`. For a dynamic address, use the
  script filename as the Host. For example, `!~/acs.sh --address` matches this entry:

  ```sshconfig
  Host acs.sh
      User ubuntu
      IdentityFile ~/.ssh/acs
      IdentitiesOnly yes
  ```

  Keep the matching public file (for example `~/.ssh/acs.pub`) to select
  a configured identity from the agent. With no IdentityFile or
  IdentitiesOnly restriction, Relay offers agent public keys in order
  and requests a signature when the server accepts a key. Relay also
  discovers readable private key files in `~/.ssh`, including custom
  filenames without a companion public key file.
  An encrypted private key needs to be loaded into the local agent.
- **Save** applies changes immediately. Clear **Enabled** and save to
  disconnect the tunnel. Changing a tunnel can interrupt its desktops.

### File-managed profiles

Existing file profiles remain separate. For a custom identity path or
different tunnel unit, create a profile in `~/.ssh/nicotine.json` on the client. On Windows use
the .ssh directory in your user profile. Restart Relay and enable the
profile in **Settings → SSH**. Select a discovered tile to enter the
remote desktop credentials. Its host and port come from the profile.
Disable the profile to close all its forwards. Direct connections and
independently managed local tunnels remain separate.

Each top-level key names a bastion or a local resolver. For example,
replace the placeholder fingerprint with the verified bastion Ed25519
fingerprint and use your existing key path. The worker needs a key it
can read without an interactive prompt. Only use trusted local scripts.

```json
{
  "!~/acs.sh": {
    "name": "Home",
    "username": "relay",
    "port": 22,
    "key": "~/.ssh/relay",
    "fingerprint": "SHA256:REPLACE_WITH_VERIFIED_ED25519_FINGERPRINT",
    "destinations": ["acer", "silvy"]
  }
}
```

For file-managed profiles, a plain hostname connects directly to the bastion. A leading exclamation
mark runs the specified file locally with the single argument `--address`
on every new SSH connection. It must print one IP address. The bastion
key pin remains the same across address changes.

Relay checks RDP on 3389, 3390 and 3391 and VNC or Apple on 5900 and 5901 for
each listed name. To limit a computer to one service, replace its name
with an object such as `{"host":"acer","port":3389}`. The bastion resolves
names for TCP unless an explicit address is given. The worker listens on
ephemeral IPv4 loopback ports. Other local processes can use these
forwards while the profile is enabled. Use a trusted client machine.

### Apple H.264 and audio

For a bastion already configured for point-to-point forwarding, add the
assigned `"unit": 93` and `"local": "10.253.93.2"` to the profile and replace
the Silvy entry with `{"host":"silvy","address":"100.64.1.2","port":5900,"media":true}`.
Use the Mac's actual reachable IPv4 address and the values assigned to
your account. Select **Play audio** for sound. TCP forwarding alone
does not carry Apple media. Each simultaneous profile using media needs
its own tunnel unit. The client needs no system tunnel, administrator
access or Tailscale installation.

### Forwarding-only bastion

Ordinary connections only use forwarding channels. **Discover…** is
the only action that needs remote command access. A dedicated OpenSSH account can use `MaxSessions 0`,
`AllowTcpForwarding local` and `PermitOpen` limited to the configured
destinations. Match the exact hostnames or addresses and ports that
Relay requests. Apple media additionally requires `PermitTunnel point-to-point`
and server routing rules limiting the tunnel's source and destinations.
`PermitOpen` only covers TCP. Keep administrative access separate.

### RDP graphics errors

An RDP error 0x112F means the server could not encode the desktop. Check
the remote computer's graphics logs. On GNOME, look for messages from
gnome-remote-desktop-daemon at the disconnect time. This error alone
does not identify the GPU or prove a memory shortage.

### Recovering from 0x112F with GNOME Remote Login

If you can reach the remote computer through SSH or a local terminal,
sign in as the user who owns the affected desktop. Run this command
without sudo, then reconnect in Relay.

```sh
systemctl --user restart gnome-remote-desktop-handover.service
```

This restarts the user's RDP handover service and may interrupt an active
remote connection. It applies to GNOME Remote Login, not Desktop Sharing.

On Ubuntu, this restored access to an existing desktop without logging
out, rebooting or changing acceleration settings. A CUDA buffer warning
still appeared after recovery. Check that the desktop responds and that
0x112F no longer appears before trying a more disruptive reset.
