# Image clipboard support

Relay's FreeRDP and Apple paths transfer images in either direction. FreeRDP shows an inert canvas
thumbnail with the direction and original dimensions in the clipboard overlay.
Plain text keeps its existing Unicode handling, bounds and empty-text semantics.
Only the active eligible viewer shares the clipboard; background connections do
not replace it. No clipboard contents are written to files or logs.

## Implemented paths

- Linux local clipboard: GTK requests an image asynchronously, copies the
  pixbuf's RGB/RGBA rows into the shared representation, and writes images with
  `gtk_clipboard_set_image`. Text-only selections fall back to the existing
  asynchronous text reader.
- Windows local clipboard: reads CF_DIB or CF_DIBV5 and writes CF_DIB through
  Win32-owned global memory. Text falls back to CF_UNICODETEXT.
- macOS local clipboard: reads PNG/TIFF using ImageIO metadata preflight and
  CoreGraphics RGBA conversion; writes PNG through NSBitmapImageRep. Native
  pasteboard ownership, unchanged-image suppression and text fallback remain in
  the adapter.
- Windows RDP remote: FreeRDP's clipboard channel negotiates CF_DIB/CF_DIBV5;
  outgoing images are offered as CF_DIB. The RDP client currently runs on Linux,
  so the available complete native image route is Linux ↔ Windows RDP. Having
  Windows/macOS local image adapters does not add RDP clients on those hosts.

The bitmap decoder accepts 24/32-bit uncompressed DIB and standard 32-bit RGB
bitfields. It handles row padding, bottom-up/top-down orientation, and explicit
V5 alpha masks. Unsupported masks, compression, indexed palettes and embedded
color profiles are rejected rather than interpreted incorrectly. Outgoing
CF_DIB uses opaque BI_RGB; transparency is not preserved on that path.

Images are limited to 32 MiB of RGBA pixels, at most 8192 pixels on either axis.
This includes a 3840 × 2160 screenshot. The representation contains dimensions
and base64 RGBA pixels, with no executable content or remote URLs. Apple images
instead carry compressed PNG, JPEG or TIFF bytes, their format and byte length;
their overlay shows dimensions and format without transferring a second image.
Native ↔ viewer image messages send one acknowledged 12,000-character piece at a time. The
private RDP facade uses independent 64 KiB pixel chunks, with acknowledgement
for local-to-remote traffic and the existing transport backpressure for incoming
traffic. Image messages never split a declared framebuffer update. Existing
framework queue and WebSocket limits are unchanged. The overlay sends at most
an 80 × 40 thumbnail, fitting its existing 20,000-byte host message limit.

## Protocol gaps

Ordinary VNC remains text-only; Relay does not send its private RDP image
messages to VNC servers. The Apple encrypted pasteboard archive handles text
and compressed images; see [its transport and validation notes](../remote/apple/README.md#shared-clipboard).
Native RDP image clipboard and negotiated rich clipboard support for ordinary
VNC servers remain separate work. Multiple displays within one connection still share a
native viewer and decoder; independent per-display windows remain unfinished.

## Validation

These maintained checks use synthetic pixels or private clipboards:

```sh
node tests/test_relay_clipboard_images.cjs
node tests/test_relay_clipboard.cjs
node tests/test_relay_rdp.cjs
node tests/test_relay_clipboard_mac_images.cjs
python3 tests/test_relay_clipboard.py --runtime .cache/development-linux/nicotine
.cache/development-linux/nicotine tests/relay_rdp_clipboard.js --fg
PLAYWRIGHT_MODULE=/path/to/playwright node tests/test_relay_clipboard_overlay.cjs
```

Linux GTK's native isolated Xvfb image/text round trip passed. Native FreeRDP
callbacks passed image format negotiation, CF_DIB pixel round trips and stale
owner response rejection. Browser/facade tests passed fragmented bidirectional
image transfer, acknowledgements and complete-image publication. The actual
overlay canvas reproduced the synthetic pixels and removed its preview when
sharing was disabled. macOS ImageIO/pasteboard calls passed mocked ABI checks.
Native macOS/Windows image round trips and live Windows application paste remain
unverified; these checks do not establish that every remote application accepts
CF_DIB or that unsupported bitmap formats work. No release or live app restart
is part of these checks.
