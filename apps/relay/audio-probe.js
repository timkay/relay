import { Decoder } from '../../js/nicotine/media/aac/fdk.js';
nicotine.startup('console');
const decoder=new Decoder();
console.log('AAC-ELD-SBR decoder opened');
for(let index=0;index<3;index++) {
 const result=decoder.decode(new Uint8Array([0,0,0,0]));
 console.log(result?JSON.stringify({rate:result.sampleRate,channels:result.channels,samples:result.pcm.length}):'priming or invalid silence block');
}
decoder.close();
