# Relay

Arrange your computers like extra monitors. Put a Mac to the left of your laptop, a Windows PC to the right, and a Linux workstation above it. Move your pointer to the corresponding edge of the screen to switch desktops.

![Relay’s display grid with a laptop in the center and four connected example computers around it](screenshots/overview.png)

[Illustrated feature guide](GUIDE.md) · [Keyboard shortcuts](KEYBOARD.md) · [Connect your first computer](GUIDE.md#automatic-discovery-and-configuration) · [Update Relay](GUIDE.md#automatic-updates)

## Three ways to use a remote desktop

| View | How it works |
| --- | --- |
| **Edge remote** | Drag a remote display’s tile against the left, right, top, or bottom of your local display. Rest the pointer at their shared edge for half a second. The remote desktop appears and receives your keyboard and mouse. Cross the edge back, continue to another neighboring remote, or press **Ctrl+Shift+Esc** to return home. |
| **Windowed remote** | Choose **View** on a tile away from the group to open the full remote desktop in a movable, resizable window. Keep a Windows tool beside your Mac editor, for example. Fit the desktop to the window, or let a supported remote change its resolution as you resize. |
| **Cropped remote** | Draw a rectangle around just the part you want, such as a build log or camera preview. That region becomes a live window on your local desktop. You can visit the full remote and return to the crop in its saved position on the same connection. |

To make a crop, open the full remote desktop, hold **Ctrl+Alt+Shift+Super** on Linux or Windows (**Control+Option+Shift+Command** on Mac), and drag with the primary mouse button. Release to keep the region or press **Esc** to cancel. Relay remembers one crop per remote.

## Find, wake, and reconnect

Relay discovers computers on your local network and checks online Tailscale peers. It automatically detects available remote services, including **VNC**, **Remote Desktop Protocol (RDP)**, and **Apple High Performance screen sharing**. On a compatible Mac, High Performance streams video and optional remote audio. Relay can select an available H.264 decoder on the viewing computer. Each display gets its own tile and preview, so you can recognize the screen you want before opening it. [Supported connections](apps/relay/SPEC.md#remote-targets)

- **Wake-on-LAN.** When you connect to a computer with a known MAC address and usable LAN route, Relay sends a wake packet and starts connecting immediately. The remote must support Wake-on-LAN and have it enabled.
- **Automatic reconnect.** When an eligible session drops, Relay retries in the background within seconds. You can keep working locally while a computer restarts or its network returns.
- **Keep remote awake.** Turn on **Keep remote awake for** to keep the connected computer from idling to sleep, even while its viewer is offscreen. Choose **Always** or a time limit. Using the remote’s keyboard or mouse renews the timer.

## Work across computers

- **Copy here, paste there.** Share clipboard text with the active remote, and images on supported connections such as Apple High Performance. Background connections leave your clipboard alone.
- **Listen while you work locally.** With **Play audio** enabled on an Apple High Performance or supported native RDP session, remote sound can continue while its video is hidden.
- **Keep local tools in sight.** Let local always-on-top windows, such as a clock, stay visible over a remote desktop where the window system supports it.
- **Switch by keyboard.** On supported Linux desktops, assign remotes to virtual workspaces and use your usual workspace shortcuts. [Workspace controls](apps/relay/WORKSPACES.md)
- **Bring an Android device onto your desktop.** Pair the Relay Remote companion through Android’s Wireless debugging settings to mirror the phone or open a separate Android desktop. Choose **Quit** in Relay Remote to stop sharing. [Relay Remote](apps/relay-remote/)

[Download Relay for Linux, macOS, or Windows](https://nicotine.thingcontrol.com/apps/relay/) · [Development guide](DEVELOPMENT.md) · [Built with Nicotine](https://github.com/timkay/nicotine)

## License

Copyright (c) 2026 Tim Kay. Licensed under the [MIT License](LICENSE).
Third-party components retain their own copyright notices and licenses.
