import { Java } from '../../../js/jni/java.js';

// Runs on a temporary Android worker thread so blocking DNS never stalls the UI.
export default function resolveDns({ id, hostname }) {
  const InetAddress = Java.type('java/net/InetAddress');
  const Inet4Address = Java.type('java/net/Inet4Address');
  const Class = Java.type('java/lang/Class');
  const isInstance = Class.method('isInstance', '(Ljava/lang/Object;)Z');
  const getHostAddress = InetAddress.method('getHostAddress', '()Ljava/lang/String;');
  let array, addresses;
  try {
    array = InetAddress.staticMethod('getAllByName', '(Ljava/lang/String;)[Ljava/net/InetAddress;')(hostname);
    addresses = Java.elements('[Ljava/net/InetAddress;', array);
    for (const address of addresses) {
      if (isInstance(Inet4Address.reference, address)) {
        return { resolved: id, address: getHostAddress(address) };
      }
    }
    return { resolved: id, error: 'No IPv4 address found' };
  } catch (_) {
    return { resolved: id, error: 'Cannot resolve ' + hostname };
  } finally {
    if (addresses) for (const address of addresses) Java.release(address);
    if (array) Java.release(array);
  }
}
