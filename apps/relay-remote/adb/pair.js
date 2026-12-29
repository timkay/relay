import {Java} from '../../../js/jni/java.js';
import {startAdbSpake2} from './spake2.js';

function readBytes(array) {
  const values = Java.elements('[B', array);
  try { return Uint8Array.from(values); }
  finally { values.fill(0); }
}

// Keep the exchange in one engine through the blocking round trip. Closing
// LocalAdb's socket interrupts the read when the user cancels pairing.
export default function pair(_, [password, seed, input, output]) {
  const transport = Java.type('com/thingcontrol/relayremote/LocalAdb');
  const send = transport.staticMethod('sendPair', '(Ljava/io/DataOutputStream;I[B)V');
  const receive = transport.staticMethod('receivePair', '(Ljava/io/DataInputStream;I)[B');
  const material = readBytes(password);
  let entropy, exchange, key;
  try {
    entropy = readBytes(seed);
    exchange = startAdbSpake2(material, entropy);
    material.fill(0);
    entropy.fill(0);
    send(output, 0, Java.array('[B', Array.from(exchange.message)));
    key = exchange.finish(readBytes(receive(input, 0)));
    const values = Array.from(key);
    try { return Java.array('[B', values); }
    finally { values.fill(0); }
  } finally {
    material.fill(0);
    entropy?.fill(0);
    exchange?.destroy();
    key?.fill(0);
  }
}
