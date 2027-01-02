import {SSHProfile} from '../../../js/network/ssh/forward.js';
import {sshAddress,sshDestinations} from '../../../js/network/ssh/profiles.js';
import {isIPv4} from '../../../js/network/ip.js';
import {Storage} from '../../../js/nicotine/storage.js';
import {discoverProfiles,ports,profileId} from './ssh.js';

const channelId = 'ssh-editor';

function list(app) {
  const {sshEnabled,sshTunnels} = app.relayPreferences;
  return sshTunnels.map(({id,address,targets})=>({address,targets,enabled:sshEnabled.includes(id)}));
}

function recordFor(request,settings,previous,inventory) {
  const {address,targets} = request;
  const id = 'via:'+settings.username+'@'+settings.host+':'+settings.port+'#'+(settings.fingerprint || '').slice(7);
  const destinations = targets.split(/[\s,]+/).filter(Boolean).map(entry=>{
    const match = /^(?:([\w.-]+)@)?([\w.-]+)(?::(\d+))?$/.exec(entry);
    if (!match) throw Error('Enter targets as host or user@host with an optional port.');
    const host = match[2].toLowerCase();
    if (id.length+host.length > 238) throw Error('SSH host and destination names are too long.');
    const selected = request.selected?.some(name=>name.toLowerCase() === host);
    const saved = previous?.settings.destinations.find(item=>item.host === host);
    const ip = selected ? inventory?.find(peer=>peer.host.toLowerCase() === host)?.address : saved?.address;
    return {host,username:match[1],port:match[3] ? Number(match[3]) : undefined,
      address:isIPv4(host) ? host : ip};
  });
  const profile = {...settings,unit:93,local:'10.253.93.2',destinations};
  sshDestinations(profile,ports);
  return {id,address,targets,settings:profile};
}

function commit(network,old,record,enabled) {
  const app = network.app;
  const prefs = app.relayPreferences;
  const tunnels = prefs.sshTunnels.filter(item=>item !== old);
  if (record && tunnels.some(item=>item.id === record.id || item.address === record.address))
    throw Error('That SSH address already has a tunnel.');
  const active = new Set(prefs.sshEnabled);
  if (old) active.delete(old.id);
  if (record) {
    tunnels.push(record);
    if (enabled) active.add(record.id);
  }
  const next = {...prefs,sshTunnels:tunnels,sshEnabled:[...active]};
  app.writeText(app.preferencesPath,JSON.stringify(next)+'\n');
  app.relayPreferences = next;
  if (old) {

    app.sshEditor.inventory = undefined;
    network.close(profileId(old.id));
    app.sshProfiles.delete(old.id);
  }
  if (record) app.sshProfiles.set(record.id,{name:record.address,settings:record.settings,
    targets:sshDestinations(record.settings,ports)});
  discoverProfiles(network);
  return {profiles:list(app)};
}

export function editSSH(network,message) {
  const app = network.app;
  const reply = result=>app.evaluate('window.sshEditResult('+JSON.stringify(result)+')');
  const fail = error=>reply({error:error.message || String(error)});
  try {
    if (message.operation === 'cancel' || message.operation === 'open') {
      network.close(channelId);
      app.sshEditor = undefined;
      if (message.operation === 'open') {
        app.sshEditor = {};
        app.evaluate('window.openSSHTunnels('+JSON.stringify({profiles:list(app),error:app.sshProfileError})+')');
      }
      return;
    }
    const state = app.sshEditor;
    if (!state || network.channels.has(channelId)) return;
    const pending = state.pending;
    state.pending = undefined;
    if (message.operation === 'trust') {
      if (!pending || pending.fingerprint !== message.fingerprint) throw Error('Request the fingerprint again.');
      message = pending.request;
      const prefs = app.relayPreferences;
      const sshTrust = {...prefs.sshTrust,[pending.identity]:pending.fingerprint};
      app.writeText(app.preferencesPath,JSON.stringify({...prefs,sshTrust})+'\n');
      prefs.sshTrust = sshTrust;
    }
    const {operation,address,original,enabled} = message;
    const records = app.relayPreferences.sshTunnels;
    const old = records.find(item=>item.address === original);
    if (original && !old) throw Error('Reopen SSH Tunnels to refresh this address.');
    if (operation === 'remove' && old) return reply(commit(network,old));
    if (!['discover','save'].includes(operation)) throw Error('Unknown SSH action.');
    const storage = new Storage();
    const settings = sshAddress(address,storage.environment(storage.windows ? 'USERPROFILE' : 'HOME'),
      storage.environment(storage.windows ? 'USERNAME' : 'USER'));
    settings.defaultUser = !/^[\w.-]+@/.test(address);
    const previous = records.find(item=>item.address === address);
    if (previous && previous !== old) throw Error('That SSH address already has a tunnel.');
    const identity = JSON.stringify([settings.host,settings.port,settings.resolverArgs]);
    settings.fingerprint = previous?.settings.fingerprint || app.relayPreferences.sshTrust?.[identity];
    const peers = state.inventory?.address === address &&
      state.inventory.fingerprint === settings.fingerprint ? state.inventory.peers : undefined;
    let record;
    if (operation === 'save') {
      record = recordFor(message,settings,previous,peers);
      if (previous || peers) return reply(commit(network,old,record,enabled));
    }
    const ssh = new SSHProfile(network,settings.host,[],[],{settings,editor:operation});
    const stream = {
      writable:()=>true,error:fail,
      connected() {
        network.close(channelId);
        const result = ssh.result;
        if (result.fingerprint) state.pending = {identity,request:message,fingerprint:result.fingerprint};
        if (result.peers) state.inventory = {address,fingerprint:settings.fingerprint,peers:result.peers};
        if (record && !result.fingerprint) {
          try { return reply(commit(network,old,record,enabled)); }
          catch (error) { return fail(error); }
        }
        reply({...result,diagnostic:ssh.diagnostic});
      }
    };
    network.channels.set(channelId,{socket:ssh.listener,host:settings.host,port:settings.port,stream,ssh,queue:[]});
    network.watchSockets();
  } catch (error) { fail(error); }
}
