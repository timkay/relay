import { viewerRendering } from './qt-rendering.js';
import { BoundedLog } from '../../../js/nicotine/bounded-log.js';
import { encodeText } from '../../../js/nicotine/encode-text.js';
import { nativeArguments, restartArguments } from '../../../js/nicotine/process.js';
import { PosixWindowProcess } from '../../../js/nicotine/window-process/posix.js';

// Qt runs in a private process group supervised by a small copy of Relay.
// Only the GUI owner holds the lifetime pipe's write end. Closing it (including
// SIGKILL/crash) wakes the supervisor without involving either browser renderer.
export class QtViewerProcess {
  constructor(program, path, version = null, onExitError, logPath, accelerated = false) {
    this.onExitError = onExitError;
    this.c = Native.library('libc.so.6');
    this.g = Native.library('libglib-2.0.so.0');
    const args = restartArguments();
    const owner = this.c.getpid();
    const stat = new PosixWindowProcess('libc.so.6', 19).readText(`/proc/${owner}/stat`);
    const ownerStart = stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/)[19];
    args.splice(args.length - nicotine.args.length, 0, '--qt-viewer-owner', JSON.stringify({program, path, owner, ownerStart, version, logPath, accelerated}));
    const argv = nativeArguments(args), pid = new Int32Array(1);
    const input = new Int32Array(1), output = new Int32Array(1);
    const environment = this.g.ptr.g_get_environ();
    try {
      // DO_NOT_REAP_CHILD | CLOEXEC_PIPES: later RDP/reload helpers must not
      // inherit the write end and accidentally keep an abandoned viewer alive.
      if (!this.g.g_spawn_async_with_pipes(null, argv.pointers.buffer, environment, 2 | 256,
          undefined, null, pid.buffer, input.buffer, output.buffer, null, null))
        throw Error('Cannot start Qt viewer supervisor');
    } finally { this.g.void.g_strfreev(environment); }
    this.pid = pid[0]; this.lifetime = input[0]; this.output = output[0];
    this.viewerPid = 0;
    this.reply = new Int32Array(1);
    if (this.c.fcntl.variadic(2)(this.output, 4, 2048) < 0) { // F_SETFL, O_NONBLOCK
      this.close(); throw Error('Cannot monitor Qt viewer startup');
    }
  }
  readPid() {
    if (!this.viewerPid && this.output !== null &&
        this.c.i64.read(this.output, this.reply.buffer, 4n) === 4n)
      this.viewerPid = this.reply[0];
  }
  poll() {
    if (!this.pid) return true;
    this.readPid();
    return this.wait(1); // WNOHANG
  }
  wait(flags) {
    const status = new Int32Array(1);
    for (;;) {
      const result = this.c.waitpid(this.pid, status.buffer, flags);
      if (result === 0) return false;
      if (result > 0) { this.finish(status[0]); return true; }
      const error = new Int32Array(1);
      this.c.ptr.memcpy(error.buffer, this.c.ptr.__errno_location(), 4n);
      if (error[0] === 4) continue; // EINTR
      if (error[0] !== 10) throw Error('Cannot wait for Qt viewer supervisor: errno ' + error[0]);
      this.finish(null); // ECHILD: no supervisor exit status is available.
      return true;
    }
  }
  finish(supervisorStatus) {
    // Read after waitpid: both atomic replies are now in the pipe, even if
    // the browser socket closed and its adapter requested shutdown first.
    this.readPid();
    const packet = new Int32Array(2);
    const reported = this.viewerPid && this.c.i64.read(this.output, packet.buffer, 8n) === 8n;
    const [status, ownerClosed] = packet;
    const signal = status & 127;
    const expected = reported ? ownerClosed && (status === 0 || signal === 15)
      : this.lifetime === null && supervisorStatus === 0;
    const supervisorPid = this.pid;
    this.release();
    if (this.output !== null) { this.c.close(this.output); this.output = null; }
    this.g.void.g_spawn_close_pid(supervisorPid); this.pid = 0;
    if (!expected) this.onExitError?.({
      viewerPid: this.viewerPid, supervisorPid, supervisorStatus,
      ...(reported ? {status, signal: signal || null, coreDumped: !!(status & 128),
        exitCode: signal ? null : status >> 8, observedDuringOwnerCleanup: !!ownerClosed}
        : {reason: 'Supervisor exited before reporting the viewer wait status'}),
    });
  }
  release() {
    if (this.lifetime !== null) { this.c.close(this.lifetime); this.lifetime = null; }
  }
  close() {
    this.release();
    if (!this.pid) return;
    this.wait(0);
  }
}

export function runQtViewerOwner(configuration) {
  if (nicotine.platform !== 'linux') throw Error('Qt viewer supervisor requires Linux');
  const {program, path, owner, ownerStart, version, logPath, accelerated} = JSON.parse(configuration);
  if (![program, path].every(value => typeof value === 'string' && value.startsWith('/') && !value.includes('\0')))
    throw Error('Invalid Qt viewer executable or source path');
  const c = Native.library('libc.so.6'), g = Native.library('libglib-2.0.so.0');
  const group = c.getpid();
  const diagnostics = logPath ? new BoundedLog(logPath) : null;
  function append(bytes) {
    try {
      diagnostics.appendBytes(bytes);
    } catch (error) {
      // A full disk must not strand the viewer during shutdown.
      console.error('Cannot save Qt diagnostics: ' + error.message);
    }
  }
  const log = (event, extra = {}) => {
    const line = 'Relay Qt lifecycle ' + JSON.stringify({
      time: new Date().toISOString(), owner, ownerStart, version, supervisor: group, event, ...extra}) + '\n';
    if (diagnostics) append(encodeText(line));
    else c.dprintf.variadic(2)(2, '%s', line);
  };
  if (c.setsid() < 0) throw Error('Cannot isolate Qt viewer process group');
  // Adopt and reap Chromium descendants when the QML host exits.
  if (c.prctl.variadic(1)(36, 1n, 0n, 0n, 0n) < 0) throw Error('Cannot supervise Qt descendants');
  const loop = g.ptr.g_main_loop_new(null, 0), pid = new Int32Array(1);
  let environment = g.ptr.g_environ_setenv(g.ptr.g_get_environ(), 'QT_QPA_PLATFORM', 'xcb', 1);
  let driver = '';
  try { driver = new PosixWindowProcess('libc.so.6', 19).readText('/sys/module/nvidia/version').trim(); }
  catch (_) { /* No readable NVIDIA kernel module. Keep Qt defaults. */ }
  const rendering = viewerRendering(accelerated, c.str.getenv('QTWEBENGINE_CHROMIUM_FLAGS') || '');
  for (const [name, value] of Object.entries(rendering))
    environment = g.ptr.g_environ_setenv(environment, name, value, 1);
  // Identify the scene graph backend and its owner when several Qt windows
  // write to the same diagnostic log. Preserve explicit Qt logging settings.
  environment = g.ptr.g_environ_setenv(environment, 'QSG_INFO', '1', 0);
  environment = g.ptr.g_environ_setenv(environment, 'QT_MESSAGE_PATTERN',
    '%{time yyyy-MM-ddTHH:mm:ss.zzz} pid=%{pid} %{type} %{category}: %{message}', 0);
  const argv = nativeArguments([program, path]);
  const stderr = new Int32Array(1);
  try {
    // stdout is exclusively our PID reply pipe, never the renderer's output.
    if (!g.g_spawn_async_with_pipes(null, argv.pointers.buffer, environment, 2 | 8, undefined, null,
        pid.buffer, null, null, diagnostics ? stderr.buffer : null, null))
      throw Error('Cannot start installed Qt WebEngine');
  } finally { g.void.g_strfreev(environment); }
  let logWatch = 0;
  const chunk = new ArrayBuffer(8192);
  const readLog = () => {
    const count = Number(c.i64.read(stderr[0], chunk, BigInt(chunk.byteLength)));
    if (count > 0) append(chunk.slice(0, count));
    return count;
  };
  let reason = 'owner-pipe-closed';
  const reportViewerExit = status => {
    const packet = new Int32Array([status, reason === 'owner-pipe-closed' ? 1 : 0]);
    c.i64.write(1, packet.buffer, 8n);
    log('viewer-exited', {viewer: pid[0], status, observedDuringOwnerCleanup: !!packet[1]});
  };
  try {
    // Install only after spawning: Qt must retain normal SIGTERM handling.
    c.ptr.signal(15, 1n); // SIG_IGN for this supervisor during group cleanup.
    c.ptr.signal(13, 1n); // A departing owner can close the PID reply pipe first.
    if (diagnostics) {
      if (c.fcntl.variadic(2)(stderr[0], 4, 2048) < 0) throw Error('Cannot monitor Qt viewer diagnostics');
      const onLog = Native.callback.i32(0, 0, null, () => {
        if (readLog() !== 0) return 1;
        logWatch = 0;
        return 0;
      });
      logWatch = g.g_unix_fd_add(stderr[0], 1 | 8 | 16, onLog, null);
    }
    log('spawn', {viewer: pid[0], nvidia: driver, backend: rendering.QT_QUICK_BACKEND || 'default'});
    const ownerGone = Native.callback.i32(0, 0, null, () => { g.void.g_main_loop_quit(loop); return 0; });
    const childGone = Native.callback.void(0, 0, null, (_pid, status) => {
      reason = 'viewer-exited'; reportViewerExit(status);
      g.void.g_main_loop_quit(loop);
    });
    // stdin is the private pipe; Qt itself receives /dev/null as stdin.
    g.g_unix_fd_add(0, 1 | 8 | 16, ownerGone, null);
    g.void.g_child_watch_add(pid[0], childGone, null);
    if (c.i64.write(1, pid.buffer, 4n) === 4n) g.void.g_main_loop_run(loop);
  } finally {
    log('cleanup', {reason, viewer: pid[0]});
    // No global names/PID files: this session contains only this viewer tree.
    c.kill(-group, 15);
    const deadline = Date.now() + 2000, status = new Int32Array(1), error = new Int32Array(1);
    for (;;) {
      const child = c.waitpid(-1, status.buffer, 1);
      if (child > 0) {
        if (child === pid[0]) reportViewerExit(status[0]);
        else log('reaped', {child, status: status[0]});
        continue;
      }
      if (child < 0) {
        c.ptr.memcpy(error.buffer, c.ptr.__errno_location(), 4n);
        if (error[0] === 10) break; // ECHILD: entire adopted tree reaped.
      }
      if (Date.now() >= deadline) {
        log('kill-group');
        c.kill(-group, 9); // Includes us; owner/systemd reaps after forced cleanup.
      }
      c.usleep(20000);
    }
    if (diagnostics) {
      if (logWatch) g.g_source_remove(logWatch);
      // Child exit may win the race with the final readable-pipe event.
      while (readLog() > 0) {}
      c.close(stderr[0]);
    }
    log('closed');
    // The FD watch may already have removed itself after EOF.
    g.void.g_main_loop_unref(loop);
    g.void.g_spawn_close_pid(pid[0]);
  }
}
