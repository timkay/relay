# Relay 0.1.624

RDP bitmap updates validate each literal RGB565 run once before decoding.
On Silvy, median synthetic 4K decode time fell from 77 to 54 ms. This
measurement excludes the network and does not cover H.264 sessions.

# Relay 0.1.623 for macOS

In windowed Native RDP sessions to Unix desktops, Relay recognizes Caps Lock
remapped to Control. It also releases shortcut letters before Command when
WebKit omits a key release, preventing stray repeated letters.

# Relay 0.1.622

Linux packages include the Qt viewer resources and owner process. Other
platforms omit those Linux files. RDP workers select the background adapter
for the host OS.

# Relay 0.1.621 for macOS

Windowed Native RDP sessions to Unix and Windows servers now send Option+B
and Option+F as Alt+B and Alt+F for terminal word navigation. Relay also
explains how to reconnect after a locked GNOME desktop ends an RDP session.

# Relay 0.1.619

Returning to a remote window on macOS keeps inactive-window hover effects
local. Detailed logging records viewer visibility changes and pointer input
when the remote cursor enters a screen edge.

# Relay 0.1.618

Linux Qt viewers use software rendering on NVIDIA driver 580.196.07 to
avoid an OpenGL crash when opening or returning to a remote desktop.
This may increase CPU use. Other driver versions retain their usual renderer.

# Relay 0.1.617 and Relay Remote 0.1.95

First independent source checkpoint. The client and the Android host have
separate package identities and versions. Both use the pinned Nicotine
framework for native services. The desktop downloads linked in the README
are the previously published builds. This source move does not republish them.
