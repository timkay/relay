// Async RDP connection. The caller supplies TCP/TLS, cryptography and timers;
// protocol modules remain independent of Node, WebView and native adapters.
import {connectionRequest,connectionConfirm,TpktReader} from './negotiation.mjs';
import {CredSspReader} from './credssp.mjs';
import {CredSspAuthentication} from './authentication.mjs';
import {RdpSession} from './session.mjs';
import {RdpLogin} from '../login.mjs';
import {RdstlsAuthentication,verifyRedirectionCertificate} from './rdstls.mjs';
import {clearRedirectionCredentials} from './redirection.mjs';

const desktopFrame = event => event.stage === 'bitmap' ||
  event.stage === 'graphics' && ['avc420','avc444'].includes(event.message.type);

export class JavascriptRdpClient {
  constructor(options) {
    this.options = {...options};
    this.login = new RdpLogin(options.username);
    this.redirects = 0;
    this.closed = false;
    try { this.open(); }
    catch (error) { this.close(); throw error; }
  }
  get session() { return this.connection?.session; }
  open() {
    if (!this.options.certificateProbe) this.options.event({stage:'login-attempt',provider:this.login.account.provider});
    this.connection = new RdpConnection({...this.options,username:this.login.account.username,event:event => {
      if (this.closed) return;
      // AVC capability support does not tell us what the server will encode.
      // Keep GFX for GNOME and offer only Progressive on the fresh connection.
      const timeout = event.error?.firstFrame;
      if (event.stage === 'error' && timeout?.activationComplete && timeout.capabilities?.startsWith('H.264') &&
          !timeout.pendingGraphicsBytes && !timeout.partialChannel && !timeout.extensions &&
          this.options.avc420 && !this.receivedDesktop && !this.options.redirection) {
        this.options.avc420 = false;
        this.options.avc444 = false;
        this.options.event({stage:'graphics-negotiation', firstFrame:timeout,
          detail:'No first image with AVC capabilities enabled. Retrying once with Progressive graphics.'});
        this.reopen();
        return;
      }
      if (event.stage === 'error' && event.error.graphicsCodecUnsupported === true &&
          (this.options.avc420 === true || this.options.avc444 === true) && !this.receivedDesktop && !this.options.redirection) {
        // Only codec negotiation can take this path. Authentication and pin
        // failures remain terminal, and consumed RDSTLS tokens are never replayed.
        this.options.avc420 = false;
        this.options.avc444 = false;
        this.options.graphicsPipeline = false;
        this.options.event({stage:'graphics-negotiation',detail:'Server selected an unsupported video codec; retrying once with bitmap graphics',codec:event.error.codec});
        this.reopen();
        return;
      }
      if (event.stage === 'redirect') {
        if (++this.redirects > 4) {
          clearRedirectionCredentials(event.redirection);
          event.redirection.routingToken?.fill(0);
          this.close();
          this.options.event({stage:'error',error:Error('RDP server redirected too many times'),retryable:false});
          return;
        }
        this.options.redirection = event.redirection;
        this.options.host = event.redirection.targetAddress || event.redirection.targetFqdn || this.options.host;
        this.options.password = '';
        this.options.event({stage:'server-redirection',detail:'Following the authenticated server’s login-session handoff'});
        this.reopen();
        return;
      }
      if (event.stage === 'error' && event.error.graphicsPipelineRequired === true && !this.options.graphicsPipeline) {
        this.options.graphicsPipeline = true;
        this.options.event({stage:'graphics-negotiation',detail:'Server requires the RDP graphics pipeline; negotiating it once'});
        this.reopen();
        return;
      }
      if (event.stage === 'error' && this.login.advance(event.error)) { this.reopen(); return; }
      if (event.stage === 'authenticated') {
        this.login.authenticated = true;
      }
      // The broker may require one graphics negotiation retry before the
      // desktop exists. Retain credentials only through that setup, then erase.
      if (desktopFrame(event)) { this.receivedDesktop = true; this.options.password = ''; }
      if (event.stage === 'error' || event.stage === 'certificate' || event.stage === 'server-key-verified') {
        this.closed = true;
        this.options.password = '';
      }
      this.options.event(event);
    }});
  }
  reopen() {
    try { this.open(); }
    catch (error) {
      this.close();
      this.options.event({stage:'error',error,retryable:false});
    }
  }
  close() {
    this.closed = true;
    this.options.password = '';
    this.connection?.close();
    clearRedirectionCredentials(this.options.redirection);
    this.options.redirection?.routingToken?.fill(0);
  }
}

class RdpConnection {
  constructor({net,tls,crypto,setTimer,clearTimer,event,host,port,username,password,
    serverKey,width = 1280,height = 720,timeout = 15000,authenticateOnly = false,decodeBitmaps = true,certificateProbe = false,audio = false,graphicsPipeline = false,avc420 = false,avc444 = false,redirection = null}) {
    this.event = event;
    this.clearTimer = clearTimer;
    this.password = password;
    this.redirection = redirection;
    this.closed = false;
    if (!certificateProbe && !redirection && (serverKey?.host !== host || serverKey?.port !== port || !/^[0-9a-f]{64}$/i.test(serverKey?.fingerprint || '')))
      throw Error('JavaScript RDP requires an explicitly approved server certificate');
    const requestedProtocols = redirection ? 4 : 3;
    let waitingFor = 'the server to accept the connection';
    const beginSession = (account,domain) => {
      waitingFor = 'desktop activation';
      this.event({stage:'security-negotiated',protocol:this.negotiation.protocol,flags:this.negotiation.flags});
      // GFX requires network autodetection, which uses extended GCC client data.
      const enabledGraphics = graphicsPipeline && Boolean(this.negotiation.flags & 1);
      if (graphicsPipeline && !enabledGraphics)
        this.event({stage:'graphics-negotiation',detail:'Server does not support extended client data; using bitmap graphics'});
      this.session = new RdpSession({width,height,decodeBitmaps,audio,
        graphicsPipeline:enabledGraphics,avc420:avc420 && enabledGraphics,avc444:avc444 && enabledGraphics,username:account,domain,
        selectedProtocol:redirection ? 4 : 2,requestedProtocols,redirectedSessionId:redirection?.sessionId,
        write:data => this.secure.write(data),event:value => {
          if (this.closed) return;
          if (this.timer !== undefined && value.stage === 'graphics-pipeline') this.capabilities = value.codec;
          if (this.timer !== undefined && desktopFrame(value)) {
            value.firstImage = {
              capabilities:this.capabilities || 'unconfirmed',
              encoding:value.stage === 'graphics' ? value.message.type : value.progressive ? 'Progressive' : 'bitmap',
              elapsedMs:this.activated ? Date.now() - this.activationTime : 0,
            };
            this.clearTimer(this.timer);
            this.timer = undefined;
          } else if (this.timer !== undefined && value.stage === 'demand-active' && !this.activated) {
            // A large first image over a tunnel gets a full interval after login.
            // Later resize notifications must never renew this deadline.
            this.activated = true;
            this.activationTime = Date.now();
            waitingFor = 'the first desktop image';
            this.clearTimer(this.timer);
            this.timer = setTimer(timedOut, timeout);
          }
          if (value.stage === 'redirect') this.close();
          this.event(value);
        }});
    };
    let progress = 0, extensions = 0;
    const timedOut = () => {
      // Check reassembly only at the deadline. Audio, cursor and keepalive
      // traffic cannot prolong a stalled first image. Cap the wait at four
      // intervals, even if the server keeps trickling graphics data.
      const received = this.activated && this.session.graphics?.pendingBytes;
      if (received > progress && extensions < 3) {
        progress = received;
        extensions++;
        this.timer = setTimer(timedOut, timeout);
        return;
      }
      const error = Error('RDP timed out waiting for ' + waitingFor);
      if (this.activated) {
        const {graphics, width, height, activationComplete} = this.session;
        error.firstFrame = {
          elapsedMs:Date.now() - this.activationTime, extensions, width, height,
          activationComplete:!!activationComplete, capabilities:this.capabilities || 'unconfirmed',
          graphicsChannelOpen:!!graphics?.write, frameStarted:graphics?.frame !== undefined,
          mappedSurfaces:graphics ? [...graphics.surfaces.values()].filter(surface => surface.output).length : 0,
          surfaces:graphics?.surfaces.size || 0, pendingGraphicsBytes:received || 0,
          partialChannel:!!this.session.dynamic.wire.pending,
          previousPendingBytes:progress, completeGraphicsBytes:graphics?.graphicsBytes || 0,
        };
        // A failed GNOME greeter can leave the broker active without GFX.
        // RDP cannot tell us the installed or loaded driver version.
        const frame = error.firstFrame;
        const unix = this.session.serverCapabilities?.osMajorType === 4;
        if ((unix || (redirection && !this.session.serverCapabilities?.osMajorType)) && frame.activationComplete && !frame.graphicsChannelOpen &&
            frame.capabilities === 'unconfirmed' && !frame.partialChannel && !frame.completeGraphicsBytes &&
            !frame.pendingGraphicsBytes && !frame.frameStarted && !frame.surfaces && !extensions)
          error.message += '. On Ubuntu, check for an NVIDIA kernel driver mismatch. A reboot may be required after an update.';
      }
      this.fail(error, true);
    };
    this.timer = setTimer(timedOut, timeout);
    this.tcp = net.connect({host,port});
    this.tcp.on('error',error => this.fail(error, true));
    this.tcp.on('end',() => { if (!this.secure) this.fail(Error('Server closed before TLS'), true); });
    this.tcp.on('connect',() => this.guarded(() => {
      waitingFor = 'the RDP negotiation response';
      this.tcp.write(connectionRequest(requestedProtocols,redirection?.routingToken));
    }));
    const packets = new TpktReader();
    const receive = bytes => this.guarded(() => packets.feed(bytes,packet => {
      this.negotiation = connectionConfirm(packet,requestedProtocols);
      if (this.secure || this.negotiation.protocol !== (redirection ? 4 : 2))
        throw Error(redirection ? 'Expected RDSTLS handoff negotiation' : 'Expected CredSSP negotiation');
      this.tcp.removeListener('data',receive);
      waitingFor = 'the TLS handshake';
      this.secure = tls.connect({socket:this.tcp,rejectUnauthorized:false,minVersion:'TLSv1.2'});
      this.secure.on('drain', () => this.guarded(() => {
        this.session?.dynamic?.wire.drain();
        this.session?.soundWire?.drain();
        this.session?.clipboardWire?.drain();
      }));
      this.secure.on('error',error => this.fail(error, true));
      this.secure.on('end',() => this.fail(Error('RDP server closed the connection'), true));
      this.secure.on('secureConnect',() => this.guarded(() => {
        const certificate = this.secure.getPeerCertificate();
        const fingerprint = certificate.fingerprint256?.replaceAll(':','').toLowerCase();
        if (!/^[0-9a-f]{64}$/.test(fingerprint || '')) throw Error('RDP server did not provide a valid certificate fingerprint');
        if (certificateProbe) {
          this.close();
          this.event({stage:'certificate', host, port, fingerprint});
          return;
        }
        waitingFor = 'authentication';
        if (redirection) {
          // The already pinned broker supplied this certificate inside TLS.
          // Verify it before forwarding its one-time encrypted handoff token.
          verifyRedirectionCertificate(redirection,new Uint8Array(certificate.raw));
          this.authentication = new RdstlsAuthentication(redirection);
          this.secure.on('data',chunk => this.guarded(() => {
            if (this.session) { this.session.receive(chunk); return; }
            const result = this.authentication.receive(chunk);
            if (!result) return;
            if (result.bytes) {
              const bytes = result.bytes;
              this.secure.write(bytes, () => bytes.fill(0));
              return;
            }
            if (result.authenticated) {
              this.event({stage:'authenticated'});
              beginSession(redirection.username,redirection.domain || '');
              this.authentication.close();
              this.session.start();
              if (result.remainder?.length) this.session.receive(result.remainder);
            }
          }));
          return;
        }
        if (fingerprint !== serverKey.fingerprint.toLowerCase() &&
            !(Array.isArray(serverKey.fingerprints) && serverKey.fingerprints.includes(fingerprint)))
          throw Object.assign(Error('Certificate differs from the approved server key; no credentials sent'), {untrustedFingerprint:fingerprint});
        this.authentication = new CredSspAuthentication({certificate:new Uint8Array(certificate.raw),
          username,password:this.password,host,crypto});
        this.password = '';
        const parser = new CredSspReader();
        this.secure.on('data',chunk => this.guarded(() => {
          if (this.session) { this.session.receive(chunk); return; }
          parser.feed(chunk,reply => {
            const result = this.authentication.receive(reply);
            if (!result.serverVerified) { this.secure.write(result.bytes); return; }
            this.event({stage:'authenticated', fingerprint});
            if (authenticateOnly) {
              result.bytes.fill(0);
              this.event({stage:'server-key-verified',host,port,certificatePinned:true,
                ntlmAuthenticated:true,credsspVersion:reply.version,credentialsDelegated:false,desktopSessionStarted:false});
              this.close();
              return;
            }
            beginSession(this.authentication.username,this.authentication.domain);
            this.secure.write(result.bytes);
            this.session.start();
          });
        }));
        this.secure.write(this.authentication.start());
      }));
    }));
    this.tcp.on('data',receive);
  }
  guarded(operation) {
    if (this.closed) return;
    try { operation(); } catch (error) { this.fail(error); }
  }
  fail(error, retryable = false) {
    if (this.closed) return;
    this.close();
    this.event({stage:'error',error,retryable});
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer(this.timer);
    this.authentication?.close();
    this.secure?.destroy();
    this.tcp?.destroy();
    this.password = '';
    this.redirection?.password?.fill(0);
    this.redirection?.guid?.fill(0);
    this.redirection?.routingToken?.fill(0);
  }
}
