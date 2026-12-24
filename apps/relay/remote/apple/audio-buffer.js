// Adapt the scheduling cushion to delivery stalls. Catch up during near-silence
// by omitting whole quiet blocks or briefly accelerating continuous sound.
(() => {
  class AudioBuffer {
    constructor(holdSeconds = 0) {
      this.holdSeconds = holdSeconds; this.holdUntil = 0;
      this.base = .02; this.target = this.base; this.maximum = .20;
      this.maximumQueued = .25;
      this.lastArrival = null; this.lastDuration = 0;
      this.quietBlocks = 0;
    }
    plan(now, duration, silent, nextTime) {
      const elapsed = this.lastArrival === null ? 0 : Math.max(0, now - this.lastArrival);
      const deliveryDelay = Math.max(0, elapsed - this.lastDuration);
      const underrun = nextTime > 0 && now - nextTime > .001;
      const missing = underrun ? Math.max(0, now - nextTime) : 0;
      const required = Math.min(this.maximum, Math.max(deliveryDelay + .01, missing + .01));
      // On RDP, bursts following a stall refill the queue. Preserve that
      // reserve through similar stalls instead of speeding through it.
      if (deliveryDelay > .01 && required >= this.target - .01)
        this.holdUntil = now + this.holdSeconds;
      if (underrun || deliveryDelay > .01 && required > this.target) {
        this.target = Math.max(this.target, required);
      } else if (now >= this.holdUntil) {
        // Start reducing the recovery cushion as soon as delivery settles.
        this.target = Math.max(this.base, this.target - elapsed * .08);
      }
      this.lastArrival = now; this.lastDuration = duration;
      this.quietBlocks = silent ? this.quietBlocks + 1 : 0;
      const ahead = Math.max(0, nextTime - now);
      const excess = Math.max(0, ahead - this.target);
      // Be gentle near the target, where aggressive catch-up consumes useful
      // reserve. Larger backlogs still need prompt recovery: ramp from 2% at
      // 20 ms excess to 10% at 60 ms, then taper as the backlog drains.
      const gentle = Math.min(.02, excess);
      const recovery = Math.min(.08, Math.max(0, excess - .02) * 2);
      const playbackRate = 1 + gentle + recovery;
      // Late packets arrive together after a stall. Let that burst supply the
      // recovery cushion rather than inserting it again before playback.
      const when = nextTime > now ? nextTime : now + this.base;
      if (this.quietBlocks >= 3) {
        // Prefer trimming incoming silence to cancelling queued audible sound,
        // including when the queue is near the emergency limit.
        const quietTarget = Math.max(this.base, duration);
        this.target = Math.min(this.target, quietTarget);
        if (ahead > quietTarget) return {drop: 'silence', underrun};
      }
      if (when - now + duration / playbackRate > this.maximumQueued) {
        // Cancel old scheduled audio at the new start time; dropping only the
        // incoming block would leave the old delay in place. Oversized blocks
        // also skip their oldest samples to stay within the same queue bound.
        return {when: now + this.base, playbackRate: 1, underrun, reset: true,
          offset: Math.max(0, duration - (this.maximumQueued - this.base))};
      }
      // Lowering the target alone cannot remove an already scheduled backlog.
      // Keep every audible sample, but shorten future blocks slightly while
      // excess delay remains, without waiting for a two-second quiet interval.
      return {when, underrun, playbackRate};
    }
  }
  globalThis.RelayAudioBuffer = AudioBuffer;
})();
