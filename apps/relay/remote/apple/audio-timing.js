// Small interval summaries shared by the native host and WebView. Each stage
// measures its own monotonic clock; clocks in different processes are not mixed.
(() => {
  class AudioTiming {
    constructor(clock = () => performance.now()) {
      this.clock = clock; this.started = clock();
      this.last = new Map(); this.metrics = {}; this.counts = {};
    }
    get enabled() {
      const enabled = globalThis.RelayDiagnostics?.enabled ?? true;
      if (enabled !== this.wasEnabled) {
        this.last.clear(); this.metrics = {}; this.counts = {};
        this.started = enabled ? this.clock() : 0;
        this.wasEnabled = enabled;
      }
      return enabled;
    }
    observe(name, milliseconds) {
      if (!this.enabled) return;
      if (!Number.isFinite(milliseconds) || milliseconds < 0) return;
      const metric = this.metrics[name] ??= {samples: 0, total: 0, max: 0, over40: 0, over100: 0};
      metric.samples++; metric.total += milliseconds;
      metric.max = Math.max(metric.max, milliseconds);
      if (milliseconds > 40) metric.over40++;
      if (milliseconds > 100) metric.over100++;
    }
    gap(name, now) {
      if (!this.enabled) return;
      now ??= this.clock();
      const previous = this.last.get(name);
      if (previous !== undefined) this.observe(name, now - previous);
      this.last.set(name, now);
    }
    count(name, amount = 1) {
      if (this.enabled) this.counts[name] = (this.counts[name] || 0) + amount;
    }
    take() {
      if (!this.enabled) return null;
      const now = this.clock();
      if (now - this.started < 5000) return null;
      const milliseconds = {};
      for (const [name, metric] of Object.entries(this.metrics)) {
        milliseconds[name] = {samples: metric.samples,
          average: Math.round(metric.total / metric.samples * 100) / 100,
          max: Math.round(metric.max * 100) / 100,
          over40: metric.over40, over100: metric.over100};
      }
      const result = {intervalMs: Math.round(now - this.started), counts: this.counts, milliseconds};
      this.started = now; this.metrics = {}; this.counts = {};
      return result;
    }
  }
  globalThis.RelayAudioTiming = AudioTiming;
})();
