import {RdpGStreamerDecoder} from './rdp-video-gstreamer.js';

// Decode compressed graphics before the local viewer transport. All painting
// events stay in wire order, including bitmap updates interleaved with video.
export class RdpGStreamerGraphics {
  constructor(deliver, Decoder = RdpGStreamerDecoder, writable = () => true) {
    this.Decoder = Decoder; this.deliver = deliver; this.writable = writable; this.surfaces = new Map(); this.live = new Set();
    this.jobs = []; this.pending = 0; this.bytes = 0;
  }
  receive(event) {
    if (this.jobs.length >= 4096) throw Error('RDP decoded graphics command queue exceeds limit');
    const job = {event, pending:0, bytes:0}; this.jobs.push(job);
    const message = event.stage === 'graphics' ? event.message : null;
    if (message?.type === 'create') {
      if (this.surfaces.has(message.surfaceId) || this.surfaces.size >= 16) throw Error('Invalid RDP decoder surface');
      this.surfaces.set(message.surfaceId,{});
    } else if (message?.type === 'delete' || message?.type === 'reset') {
      const surfaces = message.type === 'reset' ? [...this.surfaces.values()] : [this.surfaces.get(message.surfaceId)];
      for (const surface of surfaces) {
        if (!surface) throw Error('Unknown RDP decoder surface');
        if (surface.decoder) {
          surface.retiring = true;
          if (surface.decoder.app.gst_app_src_end_of_stream(surface.decoder.input) !== 0)
            throw Error('Cannot drain RDP decoder');
        }
      }
      if (message.type === 'reset') this.surfaces.clear(); else this.surfaces.delete(message.surfaceId);
    } else if (message?.type === 'avc420' || message?.type === 'avc444') {
      const surface = this.surfaces.get(message.surfaceId);
      if (!surface) throw Error('Unknown RDP video surface');
      if (!surface.decoder) {surface.decoder = new this.Decoder(); this.live.add(surface);}
      const streams = message.type === 'avc420' ? [{index:0,regions:message.regions,payload:message.payload}] : message.streams;
      if (this.pending + streams.length > 16) throw Error('RDP pending decoded pictures exceed limit');
      job.event = {stage:'graphics',message:{...message,type:'planes',codec:message.codec || 11,
        operation:message.operation ?? 1,streams:new Array(streams.length)}};
      delete job.event.message.payload; delete job.event.message.regions;
      for (let index = 0; index < streams.length; index++) {
        const stream = streams[index];
        job.bytes += stream.payload.length;
        if (this.bytes + job.bytes > 64 * 1024 * 1024) throw Error('RDP pending video input exceeds limit');
        surface.decoder.submit(stream.payload,{job,index,role:stream.index,regions:stream.regions});
        job.pending++; this.pending++;
      }
    }
    this.bytes += job.bytes;
    this.drain();
  }
  drain() {
    while (this.jobs.length && !this.jobs[0].pending && this.writable()) {
      const job = this.jobs.shift(); this.bytes -= job.bytes;
      this.deliver(job.event);
    }
  }
  poll() {
    this.drain();
    if (!this.writable()) return;
    const deadline = Date.now() + 4;
    for (const surface of this.live) {
      do {
        const frame = surface.decoder.poll();
        if (!frame) break;
        const {job,index,role,regions} = frame.context;
        delete frame.context;
        job.event.message.streams[index] = {index:role,regions,planes:frame};
        job.pending--; this.pending--; this.drain();
      } while (Date.now() < deadline && this.writable());
      if (surface.retiring && !surface.decoder.pending.size && surface.decoder.app.gst_app_sink_is_eos(surface.decoder.output)) {
        surface.decoder.close(); this.live.delete(surface);
      }
      for (const pending of surface.decoder.pending.values())
        if (Date.now() - pending.started > 5000) throw Error('FFmpeg H.264 output timed out');
      if (Date.now() >= deadline || !this.writable()) break;
    }
  }
  close() {
    for (const surface of this.live) surface.decoder.close();
    this.live.clear(); this.surfaces.clear(); this.jobs = []; this.pending = this.bytes = 0;
  }
}
