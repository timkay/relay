# Android host feasibility probes

These are diagnostics, not a shipping Android Relay host or framework component.
No changes to Nicotine's runtime or platform host are needed to run them.

- `MediaCapabilities.java` checks built-in codec startup and encodes synthetic
  AAC silence through shell-hosted Java. It captures no screen or microphone.
- `DisplayProbe.java` runs as an ordinary temporary app. A second package tests
  cross-app launch. The probe creates independent displays, reads known-color
  synthetic presentation pixels, and encodes animated synthetic content.

Run the maintained host tools from the repository root:

```sh
python3 tools/probe_relay_android_media.py --serial DEVICE
python3 tools/probe_relay_android_displays.py --serial DEVICE
```

See [the assessment](../../../../docs/RELAY-ANDROID-HOST-FEASIBILITY.md) for measured
TCL limits, permissions, configurable test modes and remaining work. Neither
codec startup nor display creation alone establishes a functioning remote desktop.
