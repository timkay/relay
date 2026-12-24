# VNC RSA-AES security

The dedicated Nicotine viewer adds NeatVNC security types 5 (RSA-AES128/SHA-1)
and 129 (RSA-AES256/SHA-256), retaining authenticated encryption for desktop and
input records after login. `ra2.js` wraps the existing RFB parser only when a
server offers RSA-AES without its previously supported None/DES choices. Apple's
account handshake and the base RFB implementation remain unchanged.

`crypto.js` uses the installed WebView's Web Crypto for key generation, AES and
hashes. Small BigInt helpers supply PKCS#1 v1.5 encryption/decryption absent from
Web Crypto, with private-operation blinding and strict padding checks. AES-EAX
uses native AES-CBC for CMAC and AES-CTR for encryption, verifying the record tag
before delivering plaintext. Each direction has an independent little-endian
128-bit nonce counter. Browser Web Crypto and BigInt support are required;
there are no added native libraries or software installations.

On Windows, Relay 0.1.145 loads all dedicated remote viewers through their
existing process-private loopback page. Previously only Apple viewers used that
route, so RSA-AES VNC connections failed with "RSA-AES requires Web Crypto in
this viewer" in WebView2's opaque `NavigateToString` document. The same private
route and native message bridge now serve both backends; no security bypass or
runtime change is needed.

`python -m unittest tests.test_relay_webcrypto_windows` passes with
`NICOTINE_CONSOLE_RUNTIME` pointing to the existing Windows runtime (and its
installed Microsoft Edge WebView2 Runtime). It opens real WebView2 viewers through Relay's
native loopback bridge for both backends, checks their secure contexts, generates
an RSA key, hashes data, and round-trips an AES-EAX record using Relay's crypto
implementation. It uses isolated profiles and no remote hosts or credentials.
Remote authentication remains a separate interactive check. macOS and Linux
retain their existing page-loading paths and were not executed for this fix.

The server's SHA-256 public-key fingerprint is retained after successful login,
bound to the selected host and port. First successful use establishes trust;
later key changes stop before credentials are sent. The connection dialog
offers an explicit Accept new key link; accepting stores the exact pending
fingerprint, bound to the host and port, and retries. The first connection does
not prove the server's identity against an independently known key. The username
is the account configured in WayVNC, which may differ from the OS account. A
server can request username/password (subtype 1) or password-only (subtype 2).
Relay remembers this requirement per endpoint and requires a nonempty username
for subtype 1; a server deliberately configured with an empty username is not
supported by that UI policy. Discovery does not reveal credential requirements. Full UTF-8 passwords
are supported up to 255 bytes, without DES's eight-character truncation.

Wire queues are bounded; encrypted input records are processed in order and
outgoing plaintext is split into 4096-byte records to fit NeatVNC's receive
buffer. No framebuffer copy, decoder change or paint queue is introduced.

Protocol source references:
- [NeatVNC authentication](https://github.com/any1/neatvnc/blob/master/src/auth/rsa-aes.c)
- [NeatVNC encrypted stream](https://github.com/any1/neatvnc/blob/master/src/stream/rsa-aes.c)
- [NeatVNC AES-EAX nonce handling](https://github.com/any1/neatvnc/blob/master/src/crypto/nettle/cipher.c)

Linux packaging and normal launch are the intended verification scope. No tests
or injected input are requested. The user confirmed a successful Pinky login and working window dragging.
Version 0.1.109 fixes a subsequent display stall: asynchronous ZRLE completion
uses an empty feed to resume the plaintext parser, bypassing encrypted ingress.
The user subsequently confirmed ZRLE operation. Sustained operation across
server configurations still needs further user validation.
Authentication failures stop retries and show the server credential error; a
bounded EOF grace lets the browser decrypt a final RSA-AES login rejection.
The same browser source is shipped on Nicotine macOS/Windows, but native
execution is deferred.
