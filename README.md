# Relay

Arrange your computers like extra monitors. Put a Mac to the left of your laptop, a Windows PC to the right, and a Linux workstation above it. Move your pointer to the corresponding edge of the screen to switch desktops.

![Relay’s display grid with a laptop in the center and four connected example computers around it](screenshots/overview.png)

## Move between desktops

Connect to a computer and drag its tile beside your local display. The red line marks the edge they share. Rest your pointer there for half a second to bring the other desktop into view. Cross back the same way, or press **Ctrl+Shift+Esc** to return to your local desktop.

For side-by-side work, place a tile away from the group and choose **View** to open it in a resizable window. If you only need to watch one part of the remote screen, open a crop window. You can keep a build log in sight while working in your local editor.

## Connect your devices

[Relay](apps/relay/) supports RDP, VNC and Apple High Performance screen sharing on Linux, macOS and Windows. It can discover computers on your local network and look for services on online Tailscale peers.

[Relay Remote](apps/relay-host/) lets you mirror an Android phone or open a separate Android desktop from Relay. Setup requires pairing through Android’s Wireless debugging settings. Choose **Quit** in Relay Remote to stop sharing.

[Development guide](DEVELOPMENT.md)

Built with [Nicotine](https://github.com/timkay/nicotine).

[Desktop downloads](https://nicotine.thingcontrol.com/apps/relay/)

## License

Copyright (c) 2026 Tim Kay. Licensed under the [MIT License](LICENSE).
Third-party components retain their own copyright notices and licenses.
