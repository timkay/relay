import { utf8 } from '../../../js/nicotine/text.js';

// WS-Discovery 2005/04 is used by Windows Function Discovery. Replies go
// directly to our ephemeral UDP socket; no multicast listener or helper needed.
export function wsProbe(id) {
  const xml = `<?xml version="1.0"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery"><s:Header><a:MessageID>${id}</a:MessageID><a:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</a:To><a:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</a:Action></s:Header><s:Body><d:Probe/></s:Body></s:Envelope>`;
  // The probe contains only ASCII literals and a generated UUID.
  return Uint8Array.from(xml, character => character.charCodeAt(0));
}
function leaf(xml, name) {
  const match = xml.match(new RegExp('<(?:[\\w.-]+:)?' + name + '\\b[^>]*>([^<]*)</(?:[\\w.-]+:)?' + name + '\\s*>'));
  return match?.[1]?.trim();
}
export function wsComputers(bytes, address, probeId) {
  if (bytes.length > 65507 || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(address)) return [];
  const xml = utf8(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  // Never expand entities, follow metadata URLs, or accept unrelated replies.
  if (/<!DOCTYPE|<!ENTITY/i.test(xml) || leaf(xml, 'RelatesTo') !== probeId) return [];
  const computers = [];
  for (const match of xml.matchAll(/<(?:[\w.-]+:)?ProbeMatch\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?ProbeMatch\s*>/g)) {
    const body = match[1], types = leaf(body, 'Types') || '';
    // Avoid printers and other WSD devices. Windows publishes pub:Computer.
    if (!types.split(/\s+/).some(type => /(?:^|:)Computer$/.test(type))) continue;
    const endpoint = leaf(body, 'Address');
    if (!/^urn:uuid:[0-9a-f-]{36}$/i.test(endpoint || '')) continue;
    computers.push({id: 'wsd:' + endpoint.toLowerCase(), discovered:true,
      name:address, hostname:address, host:address, address, port:5900, protocol:'none',
      discovery:{seenAt:Date.now(), complete:true, sharing:[], source:'WS-Discovery'}});
  }
  return computers;
}
// X.224 Connection Request with RDP negotiation (TLS or CredSSP). No login,
// credentials, input, or desktop session is created by this service check.
export const rdpProbe = new Uint8Array([3,0,0,19,14,224,0,0,0,0,0,1,0,8,0,3,0,0,0]);
export function rdpReply(bytes) {
  return bytes.length >= 11 && bytes[0] === 3 && bytes[1] === 0 && bytes[5] === 0xd0;
}
