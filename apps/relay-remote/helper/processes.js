import {Java} from '../../../js/jni/java.js';
import {utf8} from '../../../js/nicotine/text.js';
const File = Java.type('java/io/File');
const Files = Java.type('java/nio/file/Files');
const Process = Java.type('android/os/Process');
const Os = Java.type('android/system/Os');
const uid = Process.staticMethod('myUid','()I')();

function read(path) {
  const file = File.constructor('(Ljava/lang/String;)V')(path);
  let target, buffer;
  try {
    target = File.method('toPath','()Ljava/nio/file/Path;')(file);
    buffer = Files.staticMethod('readAllBytes','(Ljava/nio/file/Path;)[B')(target);
    return utf8(Uint8Array.from(Java.elements('[B',buffer),byte => byte & 255));
  } finally { for (const value of [buffer,target,file]) if (value) Java.release(value); }
}
function process(pid) {
  try {
    const stat = Os.staticMethod('stat','(Ljava/lang/String;)Landroid/system/StructStat;')('/proc/' + pid);
    let same;
    try { same = Java.type('android/system/StructStat').field('st_uid','I')(stat) === uid; }
    finally { Java.release(stat); }
    if (!same) return null;
    const arguments_ = read('/proc/' + pid + '/cmdline').split('\0');
    if (arguments_[0]?.split('/').pop() !== 'app_process' || arguments_[1] !== '/' ||
      !['com.thingcontrol.relayremote.Helper','com.thingcontrol.relayremote.HelperBootstrap'].includes(arguments_[2])) return null;
    const statText = read('/proc/' + pid + '/stat');
    const fields = statText.slice(statText.lastIndexOf(')') + 2).trim().split(/\s+/);
    return {pid,started:BigInt(fields[19]),state:fields[0]};
  } catch (error) {
    // /proc entries disappear while the process list is being inspected.
    if (/ENOENT|ESRCH|NoSuchFileException/.test(error.message)) return null;
    throw error;
  }
}
export function removePreviousHelpers() {
  if (uid !== 2000) throw Error('Sharing requires user-authorized ADB shell startup.');
  const current = process(Process.staticMethod('myPid','()I')());
  if (!current) throw Error('Cannot identify this sharing helper.');
  const directory = File.constructor('(Ljava/lang/String;)V')('/proc');
  let names;
  try {
    names = File.method('list','()[Ljava/lang/String;')(directory);
    const previous = Java.elements('[Ljava/lang/String;',names).filter(name => /^\d+$/.test(name))
      .map(Number).map(process).filter(value => value &&
        (value.started < current.started || value.started === current.started && value.pid < current.pid));
    for (const value of previous) {
      const live = process(value.pid);
      if (live?.started === value.started && live.state !== 'Z') {
        try { Os.staticMethod('kill','(II)V')(value.pid,9); }
        catch (error) { if (!/ESRCH/.test(error.message)) throw error; }
      }
    }
    return previous;
  } finally { if (names) Java.release(names); Java.release(directory); }
}
export function previousHelpersGone(previous) {
  return previous.every(value => {
    const live = process(value.pid);
    return !live || live.started !== value.started || live.state === 'Z';
  });
}
