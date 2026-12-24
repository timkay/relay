import '../../remote/apple/h264-syntax.js';

// AVC444 uses every encoded macroblock as data, including bottom padding hidden
// by an SPS display crop. Ask FFmpeg to expose those rows; RDP rectangles still
// clip the visible desktop. Slice contents and reference pictures stay intact.
export function uncroppedRdpPicture(bytes) {
  const {sequenceHeader,Header,escape} = globalThis.RelayH264Syntax;
  const replacements = [];
  let start;
  for (let at = 0; at + 3 < bytes.length; at++) {
    if (bytes[at] || bytes[at + 1]) continue;
    const prefix = bytes[at + 2] === 1 ? 3 : bytes[at + 2] === 0 && bytes[at + 3] === 1 ? 4 : 0;
    if (!prefix) continue;
    if (start !== undefined) adapt(start,at);
    start = at + prefix;
    const type = bytes[start] & 31;
    if (type === 1 || type === 5) { start = undefined; break; }
    if (at > 65536) throw Error('RDP H.264 parameter headers exceed limit');
    at += prefix - 1;
  }
  if (start !== undefined) adapt(start,bytes.length);
  if (!replacements.length) return bytes;
  const size = bytes.length + replacements.reduce((sum,item) => sum + item.unit.length - (item.end - item.start),0);
  const output = new Uint8Array(size);
  let source = 0, target = 0;
  for (const item of replacements) {
    output.set(bytes.subarray(source,item.start),target); target += item.start - source;
    output.set(item.unit,target); target += item.unit.length; source = item.end;
  }
  output.set(bytes.subarray(source),target);
  return output;

  function adapt(start,end) {
    if ((bytes[start] & 31) !== 7) return;
    const unit = bytes.subarray(start,end);
    const sequence = sequenceHeader(unit);
    if (sequence.width > 4096 || sequence.height > 4096) throw Error('RDP H.264 coded dimensions exceed limit');
    if (!sequence.crop.some(Boolean)) return;
    if (sequence.crop[0] || sequence.crop[2]) throw Error('RDP H.264 left/top cropping is unsupported');
    const header = new Header();
    header.copy(sequence.bytes,0,sequence.cropStart); header.write(0);
    let stop = sequence.bytes.length * 8;
    while (stop > sequence.cropEnd && !(sequence.bytes[(stop - 1) >> 3] >> (7 - ((stop - 1) & 7)) & 1)) stop--;
    if (stop <= sequence.cropEnd) throw Error('Invalid RDP H.264 SPS stop bit');
    header.copy(sequence.bytes,sequence.cropEnd,stop);
    replacements.push({start,end,unit:escape(unit[0],header.bytes(0))});
  }
}
