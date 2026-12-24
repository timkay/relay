// Sweep up to 1022 usable addresses per interface (/22), within the actual subnet.
// Larger corporate networks remain bounded instead of scanning an entire /16.
export function scanAddresses(address, mask) {
  const number = text => text.split('.').reduce((value,part) => (value*256+Number(part))>>>0,0);
  const valid = text => /^(?:\d{1,3}\.){3}\d{1,3}$/.test(text) && text.split('.').every(part => Number(part) <= 255);
  if (!valid(address) || !valid(mask)) return [];
  const inverse = (~number(mask)) >>> 0;
  if (((inverse + 1) & inverse) !== 0) return [];
  const own=number(address), subnetMask=number(mask), limited=(subnetMask|0xfffffc00)>>>0;
  const base=(own&limited)>>>0, end=(base|(~limited>>>0))>>>0;
  if (address.startsWith('127.') || address === '0.0.0.0') return [];
  const result=[];
  for (let value=base+1;value<end;value++) {
    if (value!==own) result.push([value>>>24,(value>>>16)&255,(value>>>8)&255,value&255].join('.'));
  }
  return result;
}
export function vncReply(bytes) {
  return bytes.length>=12 && /^RFB \d{3}\.\d{3}\n$/.test(String.fromCharCode(...bytes.slice(0,12)));
}
export function vncBackend(bytes) {
  return String.fromCharCode(...bytes.slice(0,12)) === 'RFB 003.889\n' ? 'apple' : 'vnc';
}
