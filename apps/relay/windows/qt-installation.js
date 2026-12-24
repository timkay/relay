import { nativeArguments } from '../../../js/nicotine/process.js';

// Only an explicit installation action launches a terminal. The package manager
// owns authentication, confirmation, package downloads and installation output.
export class QtInstallation {
  constructor(app) {
    this.glib = Native.library('libglib-2.0.so.0');
    const release = app.readText('/etc/os-release') || '';
    this.supported = /^(ID|ID_LIKE)=.*\b(ubuntu|debian)\b/m.test(release) &&
      this.program('apt') && this.program('sudo');
    this.terminal = this.program('x-terminal-emulator');
    this.command = 'sudo apt install qml-qt6 qml6-module-qtquick qml6-module-qtquick-window qml6-module-qtwebengine qml6-module-qtqml-workerscript qml6-module-qtqml-models';
  }
  program(name) {
    const path = this.glib.ptr.g_find_program_in_path(name);
    if (Native.isNull(path)) return false;
    this.glib.void.g_free(path);
    return true;
  }
  launch() {
    if (!this.supported || !this.terminal) throw Error('Qt installation requires Ubuntu/Debian and a terminal');
    const script = this.command + '; printf "\nRestart Relay after a successful installation. Press Enter to close.\n"; read answer';
    const args = nativeArguments(['x-terminal-emulator', '-e', 'sh', '-c', script]);
    if (!this.glib.g_spawn_async(null, args.pointers.buffer, null, 4, undefined, null, null, null))
      throw Error('Could not open the Qt installation terminal');
  }
}
