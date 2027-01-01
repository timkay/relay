import { rdpFailure } from './retry.js';
import { base64 } from '../../../js/base64.js';
import { RdpClipboard } from './clipboard.js';
import { RdpDisplay } from './display.js';
import { platform } from '../../../js/nicotine/freerdp/adapter.js';
// Installed FreeRDP owns TLS, authentication, codecs, and its software GDI.
// Public FreeRDP 3 structures use 8-byte aligned ABI slots on Linux and macOS LP64.
export function rdpSupport() {
  if (!platform.supported) return {available:false, reason:platform.missing};
  try {
    const {rdp} = platform.libraries();
    const major = new Int32Array(1), minor = new Int32Array(1), revision = new Int32Array(1);
    rdp.void.freerdp_get_version(major.buffer, minor.buffer, revision.buffer);
    if (major[0] !== 3) throw Error('FreeRDP 3 is required.');
    return {available:true, version:`${major[0]}.${minor[0]}.${revision[0]}`};
  } catch (_) { return {available:false, reason:platform.missing}; }
}

export class RdpNative {
  constructor(status) {
    this.status = status;
    Object.assign(this, platform.libraries());
    this.dl = Native.library(platform.loader);
    this.c = Native.library(platform.libc);
    this.callbacks = [];
    this.clipboard = new RdpClipboard(this, text => this.onClipboard?.(text));
    this.display = new RdpDisplay(this);
  }
  at(pointer, offset) { return Native.pointer(Native.address(pointer) + BigInt(offset)); }
  read(pointer, offset, Type = BigUint64Array) {
    const value = new Type(1);
    this.c.ptr.memcpy(value.buffer, this.at(pointer, offset), BigInt(value.byteLength));
    return value[0];
  }
  pointer(pointer, offset) { return Native.pointer(this.read(pointer, offset)); }
  write(pointer, offset, value) {
    this.c.ptr.memcpy(this.at(pointer, offset), value.buffer, BigInt(value.byteLength));
  }
  // FreeRDP replaces context->settings when a broker redirects the session.
  // Never retain the old (freed) settings pointer across native calls.
  get settings() { return this.pointer(this.context, 320); }
  callback(pointer, offset, callback) {
    this.callbacks.push(callback);
    this.write(pointer, offset, new BigUint64Array([Native.address(callback)]));
  }
  setting(name, type, value) {
    const key = Number(this.rdp.i64.freerdp_settings_get_key_for_name('FreeRDP_' + name));
    if (key < 0 || !this.rdp['freerdp_settings_set_' + type](this.settings, key, value)) throw Error('Cannot configure RDP ' + name);
  }
  connect(config, painted) {
    this.addinLibrary = this.dl.ptr.dlopen(this.clientPath, 2);
    if (Native.isNull(this.addinLibrary)) throw Error('Cannot load installed RDP channels');
    const provider = this.dl.ptr.dlsym(this.addinLibrary, 'freerdp_channels_load_static_addin_entry');
    if (Native.isNull(provider) || this.rdp.freerdp_register_addin_provider(provider, 0)) throw Error('Cannot register RDP channels');
    this.instance = this.rdp.ptr.freerdp_new();
    if (Native.isNull(this.instance) || !this.rdp.freerdp_context_new(this.instance)) throw Error('Cannot create RDP context');
    this.context = this.pointer(this.instance, 0);
    this.setting('ServerHostname', 'string', config.host);
    this.setting('ServerPort', 'uint32', config.port);
    let username = config.username, domain = '';
    if (username.includes('\\')) [domain, username] = username.split('\\', 2);
    this.setting('Username', 'string', username);
    this.setting('Domain', 'string', domain);
    this.setting('Password', 'string', config.password);
    this.setting('DesktopWidth', 'uint32', config.width);
    this.setting('DesktopHeight', 'uint32', config.height);
    this.setting('ColorDepth', 'uint32', 32);
    this.setting('RdpSecurity', 'bool', 0);
    this.setting('TcpConnectTimeout', 'uint32', 10000);
    for (const name of ['SoftwareGdi', 'NlaSecurity', 'TlsSecurity', 'SupportGraphicsPipeline', 'SupportDisplayControl', 'GfxH264', 'ExternalCertificateManagement', 'AllowFontSmoothing']) this.setting(name, 'bool', 1);
    for (const name of ['AsyncChannels', 'AsyncUpdate', 'AutoReconnectionEnabled', 'IgnoreCertificate', 'GfxAVC444']) this.setting(name, 'bool', 0);
    // Dynamic channels have a separate threading switch from static channels.
    // Keep graphics channel notifications on this worker's JS thread too.
    this.setting('SynchronousDynamicChannels', 'bool', 1);
    // Channel callbacks must run on this worker's JS thread. AsyncChannels alone
    // does not disable cliprdr's private thread in FreeRDP 3.
    const threading = Number(this.rdp.i64.freerdp_settings_get_key_for_name('FreeRDP_ThreadingFlags'));
    this.clipboardEnabled = threading >= 0;
    if (this.clipboardEnabled) {
      this.setting('ThreadingFlags', 'uint32', 1); // THREADING_FLAGS_DISABLE_THREADS
      this.setting('RedirectClipboard', 'bool', 1);
      this.setting('ClipboardFeatureMask', 'uint32', 0x11); // text in both directions, no files
    } else this.setting('RedirectClipboard', 'bool', 0);
    this.status({action:'rdp-clipboard-status',stage:'configured',enabled:this.clipboardEnabled});
    this.callback(this.instance, 424, Native.callback.i32(null, null, 0n, null, 0, 0, (_instance, data, length) => {
      const fingerprint = new Uint8Array(32);
      const crypto = this.crypto;
      const bio = crypto.ptr.BIO_new_mem_buf(data, Number(length));
      if (Native.isNull(bio)) return 0;
      let certificate = null;
      try {
        certificate = crypto.ptr.PEM_read_bio_X509(bio, null, undefined, null);
        if (Native.isNull(certificate)) return 0;
        const size = new Uint32Array(1);
        if (!crypto.X509_digest(certificate, crypto.ptr.EVP_sha256(), fingerprint.buffer, size.buffer) || size[0] !== 32) return 0;
      } finally {
        if (certificate && !Native.isNull(certificate)) crypto.void.X509_free(certificate);
        crypto.BIO_free(bio);
      }
      const hash = [...fingerprint].map(byte => byte.toString(16).padStart(2, '0')).join('');
      if (config.certificateProbe) {
        this.certificateProbeComplete = true;
        this.status({action:'rdp-certificate', fingerprint:hash});
        return 0; // Stop TLS here; never proceed to account authentication.
      }
      const key = config.serverKey;
      if (key?.fingerprint === hash || Array.isArray(key?.fingerprints) && key.fingerprints.includes(hash)) {
        this.fingerprint = hash;
        return 2;
      }
      this.certificateRejected = true;
      this.status({action:'viewer-key-changed', fingerprint:hash});
      return 0;
    }));
    // Servers can announce a logon/session reason shortly before closing the
    // transport. Preserve it so the UI does not replace a useful server
    // explanation with a generic socket error.
    this.callback(this.instance, 432, Native.callback.i32(null, 0, 0, (_instance, data, type) => {
      this.status({action:'rdp-logon-error',code:data,type});
      return 1;
    }));
    this.callback(this.instance, 384, Native.callback.i32(null, () => {
      this.status({action:'rdp-clipboard-status',stage:'preconnect'});
      // ErrorInfoEventArgs contains a 16-byte WinPR header followed by UINT32
      // code. Retain the server's reason before a later socket error masks it.
      const errorInfo = Native.callback.void(null, null, (_context, event) => {
        const code = this.read(event,16,Uint32Array);
        if (code) {
          // A later logoff must not mask a preceding protocol error.
          if (!this.serverError || ![2,12].includes(code)) this.serverError = 0x10000 | code;
          this.status({action:'rdp-error-info',code});
        }
      });
      this.callbacks.push(errorInfo);
      if (this.winpr.PubSub_Subscribe.variadic(2)(this.pointer(this.context,144), 'ErrorInfo', errorInfo) < 0) return 0;
      const subscribed = Native.callback.void(null, null, (_context, event) => {
        const name = this.c.str.strncpy(new ArrayBuffer(128), this.pointer(event,16), 127n);
        if (name === 'Microsoft::Windows::RDS::Graphics') {
          if (!this.rdp.gdi_graphics_pipeline_init(this.gdi, this.pointer(event, 24))) this.channelError = 'Cannot initialize RDP graphics channel';
        }
        this.status({action:'rdp-clipboard-status',stage:'channel connected: ' + name});
        if (name === 'cliprdr' && this.clipboardEnabled) this.clipboard.attach(this.pointer(event, 24));
        if (name === 'Microsoft::Windows::RDS::DisplayControl') this.display.attach(this.pointer(event, 24));
      });
      this.callbacks.push(subscribed);
      if (this.winpr.PubSub_Subscribe.variadic(2)(this.pointer(this.context, 144), 'ChannelConnected', subscribed) < 0) return 0;
      const disconnected = Native.callback.void(null, null, (_context, event) => {
        const name = this.c.str.strncpy(new ArrayBuffer(128), this.pointer(event,16), 127n);
        if (this.gdi && name === 'Microsoft::Windows::RDS::Graphics') {
          this.rdp.void.gdi_graphics_pipeline_uninit(this.gdi, this.pointer(event,24));
        }
        if (name === 'cliprdr') this.clipboard.detach();
        if (name === 'Microsoft::Windows::RDS::DisplayControl') this.display.detach();
      });
      this.callbacks.push(disconnected);
      if (this.winpr.PubSub_Subscribe.variadic(2)(this.pointer(this.context,144), 'ChannelDisconnected', disconnected) < 0) return 0;
      return 1;
    }));
    // FreeRDP recreates the channel manager after PreConnect and on redirection.
    // Load channels into that new manager, not the one PreConnect will discard.
    this.callback(this.instance, 464, Native.callback.i32(null, () => {
      this.serverError = undefined;
      this.status({action:'rdp-connection-stage',stage:'server redirection'});
      return 1;
    }));
    this.callback(this.instance, 472, Native.callback.i32(null, () => {
      return this.client.freerdp_client_load_addins(this.pointer(this.context, 288), this.settings);
    }));
    this.callback(this.instance, 392, Native.callback.i32(null, () => {
      // RGBA32 gives the internal viewer R,G,B,A bytes without a color copy.
      if (!this.rdp.gdi_init(this.instance, 0x20038888)) return 0;
      this.gdi = this.pointer(this.context, 264);
      const update = this.pointer(this.context, 312);
      this.installCursor(this.pointer(update,176));
      this.callback(update, 72, Native.callback.i32(null, () => {
        const invalid = this.invalid();
        this.write(invalid, 20, new Int32Array([1]));
        const primary = this.pointer(this.gdi,40), hdc = this.pointer(primary,platform.bitmapHdcOffset);
        this.write(this.pointer(hdc,48),4,new Int32Array([0]));
        return 1;
      }));
      this.callback(update, 80, Native.callback.i32(null, () => {
        const invalid = this.invalid();
        if (!this.read(invalid, 20, Int32Array)) {
          this.painted = true;
          painted({x:this.read(invalid, 4, Int32Array), y:this.read(invalid, 8, Int32Array),
            width:this.read(invalid, 12, Int32Array), height:this.read(invalid, 16, Int32Array)});
        }
        return 1;
      }));
      this.callback(update, 104, Native.callback.i32(null, () => {
        const width = this.dimension('DesktopWidth'), height = this.dimension('DesktopHeight');
        const resized = this.rdp.gdi_resize(this.gdi, width, height);
        if (resized) painted({x:0, y:0, width, height, resized:true});
        return resized;
      }));
      return 1;
    }));
    if (!this.rdp.freerdp_connect(this.instance)) {
      if (this.certificateProbeComplete) throw Object.assign(Error('RDP certificate inspected'), {certificateProbeComplete:true});
      if (this.certificateRejected) throw Object.assign(Error('RDP TLS certificate is new or changed. Review it and choose Accept new key.'), {retryable:false});
      const code = this.lastError();
      throw rdpFailure(code, 'RDP connection failed: ' + this.rdp.str.freerdp_get_last_error_string(code), false, 'connection setup');
    }
    if (config.certificateProbe) throw Error('RDP certificate check unexpectedly reached authentication');
    config.password = '';
  }
  dimension(name) {
    const key = Number(this.rdp.i64.freerdp_settings_get_key_for_name('FreeRDP_' + name));
    return this.rdp.u32.freerdp_settings_get_uint32(this.settings, key);
  }
  invalid() {
    const primary = this.pointer(this.gdi, 40), hdc = this.pointer(primary, platform.bitmapHdcOffset);
    return this.pointer(this.pointer(hdc, 48), 8);
  }
  geometry() { return {width:this.read(this.gdi, 8, Int32Array), height:this.read(this.gdi, 12, Int32Array)}; }
  copyRectangle(destination, offset, x, y, width, height, destinationStride = width * 4) {
    const stride = this.read(this.gdi, 16, Uint32Array), pixels = this.pointer(this.gdi, 64);
    const rowBytes = width * 4;
    // Full-width overlays have contiguous pixels. Copy a whole bounded packet
    // in one native call instead of reading GDI metadata for every scanline.
    if (stride === rowBytes && destinationStride === rowBytes) {
      this.c.ptr.memcpy(this.at(destination.buffer, destination.byteOffset + offset),
        this.at(pixels, y * stride + x * 4), BigInt(rowBytes * height));
      return;
    }
    for (let row = 0; row < height; row++) {
      this.c.ptr.memcpy(this.at(destination.buffer, destination.byteOffset + offset + row * destinationStride),
        this.at(pixels, (y + row) * stride + x * 4), BigInt(rowBytes));
    }
  }
  installCursor(pointer) {
    const cache=new Map();
    const announce=cursor=>this.status({action:'rdp-cursor',cursor});
    const color=(data,bpp=24,large=false)=>{
      const fields=large?{index:2,x:4,y:6,width:8,height:10,andLength:12,xorLength:16,xor:24,and:32}
        :{index:0,x:2,y:4,width:6,height:8,andLength:10,xorLength:12,xor:16,and:24};
      const read16=offset=>this.read(data,offset,Uint16Array);
      const width=read16(fields.width),height=read16(fields.height);
      if (!width || !height || width>128 || height>128) return 1;
      const cursor={width,height,x:read16(fields.x),y:read16(fields.y)};
      if (cursor.x>=width || cursor.y>=height) return 1;
      const pixels=new Uint8Array(width*height*4), Length=large?Uint32Array:Uint16Array;
      if (!this.rdp.freerdp_image_copy_from_pointer_data(pixels.buffer,0x20038888,width*4,0,0,width,height,
          this.pointer(data,fields.xor),this.read(data,fields.xorLength,Length),
          this.pointer(data,fields.and),this.read(data,fields.andLength,Length),bpp,null)) return 1;
      cursor.pixels=base64(pixels);
      const index=read16(fields.index);
      if (!cache.has(index) && cache.size>=256) cache.delete(cache.keys().next().value);
      cache.set(index,cursor);announce(cursor);return 1;
    };
    // FreeRDP's LP64 rdpPointerUpdate callback slots begin at byte 72.
    this.callback(pointer,80,Native.callback.i32(null,null,(_context,data)=>{
      announce({system:this.read(data,0,Uint32Array)===0?'none':'default'});return 1;
    }));
    this.callback(pointer,88,Native.callback.i32(null,null,(_context,data)=>color(data)));
    this.callback(pointer,96,Native.callback.i32(null,null,(_context,data)=>color(this.at(data,8),this.read(data,0,Uint32Array))));
    this.callback(pointer,104,Native.callback.i32(null,null,(_context,data)=>{
      const cursor=cache.get(this.read(data,0,Uint32Array));if (cursor) announce(cursor);return 1;
    }));
    this.callback(pointer,112,Native.callback.i32(null,null,(_context,data)=>color(data,this.read(data,0,Uint16Array),true)));
  }
  setVideoVisible(visible) {
    if (this.videoVisible === visible) return;
    // FreeRDP 3 public gdi.h: BOOL gdi_send_suppress_output(rdpGdi*, BOOL).
    // Suppression affects graphics only; transport/channel polling stays active.
    if (!this.rdp.gdi_send_suppress_output(this.gdi,visible ? 0 : 1))
      throw Error('Could not change RDP video visibility');
    this.videoVisible=visible;
  }
  tick(writableEvent = null) {
    if (this.channelError) throw Error(this.channelError);
    const handles = new BigUint64Array(64);
    const count = this.rdp.u32.freerdp_get_event_handles(this.context, handles.buffer, handles.length - (writableEvent ? 1 : 0));
    if (!count) throw this.failure('RDP connection closed');
    // RDP handles come first so decoding retains priority over a writable viewer.
    if (writableEvent) handles[count] = Native.address(writableEvent);
    const ready = this.winpr.u32.WaitForMultipleObjects(count + (writableEvent ? 1 : 0), handles.buffer, 0, 5);
    if (ready === 0xffffffff || ready < count && !this.rdp.freerdp_check_event_handles(this.context)) throw this.failure('RDP connection closed');
    if (this.rdp.freerdp_shall_disconnect_context(this.context)) throw this.failure('Remote RDP session disconnected');
  }
  failure(detail) { return rdpFailure(this.lastError(), detail, true, this.painted ? '' : 'graphics setup'); }
  lastError() {
    const latest = this.rdp.u32.freerdp_get_last_error(this.context);
    if ((latest >>> 16) === 1 && ![2,12].includes(latest & 0xffff)) return latest;
    return this.serverError || latest;
  }
  close() {
    if (!this.instance) return;
    if (this.context) this.rdp.freerdp_disconnect(this.instance);
    if (this.gdi) this.rdp.void.gdi_free(this.instance);
    if (this.context) this.rdp.void.freerdp_context_free(this.instance);
    this.rdp.void.freerdp_free(this.instance);
    this.instance = null;
    if (this.addinLibrary) { this.dl.dlclose(this.addinLibrary); this.addinLibrary = null; }
  }
}
