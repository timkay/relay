import { WebViewWindow } from '../../../js/nicotine/webview-window.js';
import { File } from '../../../js/nicotine/file.js';
import { Adapter } from './window.js';
import { wakeForConnection } from '../remote/wake.js';
import { Network } from './network.js';
import { appleScripts } from '../remote/apple/scripts.js';
import { vncAuthScripts } from '../remote/vnc-auth/scripts.js';
import { deviceInfo, candidateRoutes, RouteAttempts } from '../remote/tailscale.js';

export class Relay extends WebViewWindow {
  constructor() {
    super({adapter:new Adapter(),id:'relay',identifier:'com.thingcontrol.relay',title:'Relay',
      url:'http://127.0.0.1/',page:()=>{},documentHTML:'',reload:false});
    this.routes = new RouteAttempts(); this.hosts = new Map(); this.pending = new Map(); this.pageReady = false;
  }
  run() {
    this.prepare();
    for (const record of this.adapter.load()) if (record?.id && typeof record.host === 'string')
      this.hosts.set(record.id,{...record,status:'Disconnected'});
    this.network = new Network(this);
    this.homeURL = this.network.bridge.origin;
    const scripts = ['write-flow.js','diagnostics.js','displays.js','sizing.js','des.js','zrle.js','overlay-stack.js','key-overlay.js','rfb.js',
      ...vncAuthScripts.map(name=>'vnc-auth/'+name),...appleScripts.map(name=>'apple/'+name),'keyboard.js'];
    this.documentHTML = new File('./mobile/index.html').text()
      .replace('<!-- relay:logo -->',()=>new File('./icon.svg').text())
      .replace('/* relay:protocols */',()=>scripts.map(name=>new File('./remote/'+name).text()).join('\n'))
      .replace('/* relay:mobile */',()=>new File('./mobile/view.js').text());
    this.adapter.discover();
    this.adapter.watch(()=>this.poll(),100);
    this.tick=()=>this.send({paused:false});
    return this.adapter.runWebView(this);
  }
  send(message) {
    if (this.pageReady) this.evaluate?.('window.receive('+JSON.stringify(message)+')');
  }
  notify(message) { this.send(message); }
  logProtocol(route, event) {
    if (event.event !== 'apple-media-socket-error') return;
    console.error('Relay media: ' + event.reason);
    this.send({mediaError:{id:route.id,detail:event.reason}});
  }
  publish() {
    this.send({hosts:[...this.hosts.values()].map(({password,...host})=>({...host,hasPassword:!!password}))});
  }
  persist() {
    this.adapter.save([...this.hosts.values()].filter(host=>host.saved).map(({status,detail,retryAt,attemptedAddress,...host})=>host));
  }
  poll() {
    this.network.poll();
    for (const event of this.adapter.events()) {
      if (event.discovered) {
        if (this.adapter.isLocalAddress(event.address)) {
          this.selfService=event;
          for (const [id,host] of this.hosts) if (host.service===event.service && !host.selfTest) {
            this.network.disconnect(id); this.hosts.delete(id);
          }
          this.persist(); this.publish(); continue;
        }
        const prior = [...this.hosts.values()].find(host=>host.service===event.service || host.address===event.address && host.port===event.port);
        const id = prior?.id || 'service:'+event.service;
        this.hosts.set(id,{...event,...prior,id,address:event.address,service:event.service,
          backend:prior?.saved || prior?.wanted !== undefined ? prior.backend : event.backend || prior?.backend,
          name:event.name,status:prior?.status || 'Disconnected'});
        this.publish();
      } else if (event.resolved) {
        const request=this.pending.get(event.resolved);
        if (!request) continue;
        this.pending.delete(event.resolved);
        if (event.error) this.failed(request.computer.id,event.error);
        else this.open({...request.computer,address:event.address},request.password);
      } else if (event.error) this.send({error:event.error});
    }
    for (const [request, pending] of this.pending) if (Date.now()>pending.deadline) {
      this.pending.delete(request); this.failed(pending.computer.id,'Hostname lookup timed out');
    }
    for (const host of this.hosts.values()) if (host.retryAt && Date.now()>=host.retryAt) {
      delete host.retryAt; this.connect(host,host.password || '');
    }
  }
  connect(computer,password) {
    const host=String(computer.host || computer.address || '').trim(), port=Number(computer.port || 5900);
    if (!host || host.length>253 || /[\s\0]/.test(host) || !Number.isInteger(port) || port<1 || port>65535)
      throw Error('Enter a valid hostname and port');
    if (this.adapter.isLocalAddress(computer.address || host) && !computer.selfTest)
      throw Error('Use Connect to self from the menu for loopback testing');
    if (!['vnc','apple'].includes(computer.backend)) throw Error('RDP is not available on mobile yet');
    const id=computer.id || 'saved:'+host+':'+port;
    const previous=this.hosts.get(id);
    const record={...previous,...computer,id,host,port,status:'Connecting',detail:'',wanted:true};
    delete record.retryAt;
    const addresses = previous?.host === host ? record.remoteAddresses || [] : [];
    const choices = candidateRoutes(host, [...addresses, ...(record.address ? [record.address] : [])]);
    if (!previous || previous.host === host) wakeForConnection(this.network, record, choices);
    record.address = this.routes.select(id, choices);
    if (previous && previous.host!==host) { delete record.address; delete record.service; }
    record.saved=!computer.selfTest && computer.remember !== false;
    record.password=record.saved ? password : undefined;
    this.hosts.set(id,record); this.persist(); this.publish();
    this.network.disconnect(id);
    for (const [key,value] of this.pending) if (value.computer.id===id) this.pending.delete(key);
    record.attemptedAddress = record.address || host;
    const address=record.address;
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address || host)) this.open({...record,address:address || host},password);
    else {
      const request=id+':'+Date.now();
      this.pending.set(request,{computer:record,password,deadline:Date.now()+15000});
      this.adapter.resolve(request,host);
    }
  }
  open(computer,password) {
    try {
      if (this.adapter.isLocalAddress(computer.address) && !computer.selfTest)
        throw Error('Use Connect to self from the menu for loopback testing');
      const socketURL=this.network.viewerURL(computer,password);
      this.send({session:{computer,password,socketURL,platform:nicotine.platform}});
    } catch (error) { this.failed(computer.id,error.message); }
  }
  failed(id,detail) {
    const host=this.hosts.get(id);
    if (!host) return;
    this.routes.failed(id, host.attemptedAddress);
    host.status='Failed'; host.detail=detail;
    this.send({network:{id,state:'error',detail}}); this.publish();
  }
  handleMessage(text) {
    try {
      const message=JSON.parse(text), id=message.id;
      if (message.action==='ready') {
        this.pageReady=true; this.publish();
      } else if (message.action==='connect-self') {
        if (this.selfService) this.send({selfConnection:{...this.selfService,id:'self-test',selfTest:true,remember:false,autoConnect:false}});
        else this.send({error:'No local remote desktop service found. Start Relay Remote first.'});
      } else if (message.action==='discover') this.adapter.discover();
      else if (message.action==='page-hidden') {
        for (const host of this.hosts.values()) {
          if (host.wanted || host.retryAt) this.network.disconnect(host.id);
          host.status='Disconnected'; host.wanted=false; delete host.retryAt;
        }
        this.pending.clear(); this.persist(); this.publish();
      }
      else if (message.action==='view') {
        const host=this.hosts.get(id);
        if (host?.saved && typeof host.password === 'string') this.connect(host,host.password);
      }
      else if (message.action==='connect') {
        const previous=this.hosts.get(message.computer.id);
        const password=message.password ?? previous?.password ?? '';
        this.connect({...message.computer,remember:message.remember},password);
      }
      else if (message.action==='update-display') {
        const host=this.hosts.get(id);
        if (host && [-1,0,1,2].includes(message.displayScales?.[host.backend])) {
          host.displayScales={...host.displayScales,[host.backend]:message.displayScales[host.backend]};
          delete host.displayPreference; delete host.request4k;
          this.persist(); this.publish();
        }
      }
      else if (message.action==='disconnect') {
        this.network.disconnect(id);
        for (const [key,value] of this.pending) if (value.computer.id===id) this.pending.delete(key);
        const host=this.hosts.get(id);
        if (host) { host.status='Disconnected'; host.wanted=false; delete host.retryAt; }
        this.persist(); this.publish();
      } else if (message.action==='device-info') {
        const host=this.hosts.get(id);
        if (host?.backend==='apple') {
          const info=deviceInfo(message.info);
          if (host.deviceId && host.deviceId!==info.id) throw Error('The remote device identity changed');
          host.deviceId=info.id; host.remoteAddresses=info.addresses; this.persist();
        }
      } else if (message.action==='session-status') {
        const host=this.hosts.get(id);
        if (host) { host.status=message.state==='connected' ? 'Connected' : 'Failed'; host.detail=message.detail || '';
          if (message.state==='connected') { delete host.retryAt; this.routes.reset(id); }
          else if (message.state==='error') this.routes.failed(id, host.attemptedAddress);
          if (message.state==='error' && message.retryable && host.wanted && host.saved) host.retryAt=Date.now()+10000; this.publish(); }
      } else if (message.action==='server-key' || message.action==='accept-key') {
        const host=this.hosts.get(id);
        if (host && typeof message.fingerprint==='string') { host.serverKey={host:host.host,port:host.port,fingerprint:message.fingerprint}; this.persist(); }
      } else if (message.action==='selected') { this.selected=id; this.adapter.hideKeyboard(); }
      else if (message.action==='quit' || message.action==='local-back') this.quit();
    } catch (error) { this.send({error:error.message}); }
  }
}
new Relay().start();
