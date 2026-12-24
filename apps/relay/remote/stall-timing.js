// App-owned, opt-in phase timing. Never retain arguments or media contents.
// Wall time includes preemption and blocking; Linux thread CPU helps distinguish
// those from computation without changing the generic runtime.
export class StallTiming {
  constructor(app) {
    this.app = app;
    this.events = [];
    this.depth = 0;
    this.nextReport = 0;
    this.dropped = 0;
    this.totals = new Map();
    this.stack = [];
    if (nicotine.platform === 'linux') {
      const libc = Native.library('libc.so.6');
      const value = new BigInt64Array(2);
      this.cpu = () => libc.clock_gettime(3, value.buffer) === 0
        ? Number(value[0]) * 1000 + Number(value[1]) / 1000000 : null;
    }
  }
  wrap(object, name, label) {
    const original = object[name];
    if (typeof original !== 'function') return;
    const timing = this;
    object[name] = function (...args) {
      if (!globalThis.RelayDiagnostics?.enabled || timing.reporting)
        return original.apply(this, args);
      const start = performance.now();
      const cpu = timing.cpu?.();
      const frame = {childCpu:0};
      timing.stack.push(frame);
      const depth = timing.depth++;
      try { return original.apply(this, args); }
      finally {
        const wallMs = performance.now() - start;
        const endCpu = timing.cpu?.();
        timing.depth--;
        timing.stack.pop();
        const phase = typeof label === 'function' ? label() : label;
        const cpuMs = cpu == null || endCpu == null ? 0 : Math.max(0, endCpu - cpu);
        const parent = timing.stack[timing.stack.length - 1];
        if (parent) parent.childCpu += cpuMs;
        const total = timing.totals.get(phase) || {phase,calls:0,wallMs:0,threadCpuMs:0,selfCpuMs:0};
        total.calls++; total.wallMs += wallMs; total.threadCpuMs += cpuMs;
        total.selfCpuMs += Math.max(0, cpuMs - frame.childCpu);
        timing.totals.set(phase,total);
        if (wallMs >= 40) {
          if (timing.events.length < 64) timing.events.push({phase, depth,
            endedAt: Date.now(), wallMs: Math.round(wallMs * 100) / 100,
            threadCpuMs: cpu == null || endCpu == null ? null : Math.round((endCpu - cpu) * 100) / 100});
          else timing.dropped++;
        }
        if (!timing.depth) timing.flush();
      }
    };
  }
  flush() {
    const now = performance.now();
    if (now < this.nextReport) return;
    this.nextReport = now + 5000;
    const computer = this.app.computers[0];
    if (!computer) return;
    this.reporting = true;
    try {
      this.app.logProtocol(computer, {event: 'relay-phase-timing', reason: JSON.stringify({
        scope: 'local-process', phases: this.events, dropped: this.dropped,
        totals: [...this.totals.values()].map(total => ({...total,
          wallMs:Math.round(total.wallMs),threadCpuMs:Math.round(total.threadCpuMs),selfCpuMs:Math.round(total.selfCpuMs)})),
        threadCpuAvailable: !!this.cpu})});
      this.events = []; this.dropped = 0;
      this.totals.clear();
    } finally { this.reporting = false; }
  }
}
