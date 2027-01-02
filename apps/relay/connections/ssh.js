import {SSHProfile} from '../../../js/network/ssh/forward.js';
import {sshDestinations} from '../../../js/network/ssh/profiles.js';
import {Storage} from '../../../js/nicotine/storage.js';

export const ports = [3389,3390,3391,5900,5901];

export function loadProfiles(app) {
  const storage = new Storage();
  const home = storage.environment(storage.windows ? 'USERPROFILE' : 'HOME');
  const profiles = new Map();
  if (!home) return profiles;
  const data = JSON.parse(app.readText(home+'/.ssh/nicotine.json') || '{}');
  for (const [host,settings] of Object.entries(data)) {
    if (!host || host.length > 253 || /[\s\0]/.test(host)) throw Error('Invalid SSH host');
    const name = String(settings.name || host).slice(0,100);
    const targets = sshDestinations(settings,ports);
    if (targets.some(item=>host.length + item.host.length > 238))
      throw Error('SSH host and destination names are too long');
    profiles.set(host,{name,targets});
  }
  for (const record of app.relayPreferences?.sshTunnels || []) {
    profiles.set(record.id,{name:record.address,settings:{...record.settings,defaultUser:!/^[\w.-]+@/.test(record.address)},targets:sshDestinations(record.settings,ports)});
  }
  return profiles;
}

export function profileId(host) {
  return 'ssh-profile:'+host;
}

export function sshRoute(network,computer) {
  const worker = network.channels.get(profileId(computer.sshHost))?.ssh;
  const route = worker?.routes?.find(({target}) => target.host === computer.host && target.port === computer.port);
  if (!route) {
    const profile = network.app.sshProfiles?.get(computer.sshHost);
    const enabled = network.app.relayPreferences?.sshEnabled?.includes(computer.sshHost);
    if (!profile || !enabled) throw Object.assign(Error('Enable this profile in Settings → SSH.'),{retryable:false});
    if (worker?.ready) throw Object.assign(Error('Destination missing from the SSH profile.'),{retryable:false});
    throw Object.assign(Error(profile.status || 'Waiting for SSH'),{retryable:profile.retryAt !== Infinity});
  }
  return route;
}

export function discoverProfiles(network) {
  const app = network.app;
  for (const [host,profile] of app.sshProfiles || []) {
    const id = profileId(host);
    if (!app.relayPreferences.sshEnabled?.includes(host)) {
      network.close(id);
      continue;
    }
    const existing = network.channels.get(id)?.ssh;
    const probe = () => {
      const worker = network.channels.get(id)?.ssh;
      for (const {target,port} of worker?.routes || []) {
        const tile = 'ssh:'+host.length+':'+host+':'+target.host+':'+target.port;
        if (network.channels.has(tile) || network.javascriptRdp?.has(tile) || app.viewers?.has(tile)) continue;
        const protocol = [3389,3390,3391].includes(target.port) ? 'rdp' : 'vnc';
        const name = target.host+' · '+target.port+' via '+profile.name;
        network.probeService({id:tile,sshHost:host,host:target.host,hostname:target.host,
          name,username:target.username,port:target.port,protocol,discovered:true,
          discovery:{seenAt:Date.now(),source:'SSH',displayName:name}},port);
      }
    };
    if (existing) {
      if (existing.ready) probe();
      continue;
    }
    if (profile.retryAt > Date.now()) continue;
    const fail = (detail,retryable=true) => {
      profile.status = detail;
      profile.retryAt = retryable ? Date.now()+8000 : Infinity;
      app.logProtocol?.({id:'ssh'},{event:'ssh-profile-error',reason:detail});
    };
    try {
      const ssh = new SSHProfile(network,host,ports,profile.targets,{settings:profile.settings});
      profile.status = 'Connecting…';
      const stream = {
        writable:()=>true,
        connected:()=>{
          profile.status = ssh.routes.find(route=>route.mediaError)?.mediaError || 'Connected';
          probe();
        },
        receive:()=>{ throw Error('Unexpected SSH control data'); },
        error:fail
      };
      network.channels.set(id,{socket:ssh.listener,host,port:22,stream,ssh,queue:[]});
      network.watchSockets();
    } catch (error) { fail(error.message); }
  }
}
