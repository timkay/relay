import { Java } from '../../../js/jni/java.js';

const contextType = Java.type('android/content/Context');
const displayManagerType = Java.type('android/hardware/display/DisplayManager');
const displayGlobalType = Java.type('android/hardware/display/DisplayManagerGlobal');
const displayInfoType = Java.type('android/view/DisplayInfo');
const virtualType = Java.type('android/hardware/display/VirtualDisplay');
const displayType = Java.type('android/view/Display');
const codecType = Java.type('android/media/MediaCodec');
const formatType = Java.type('android/media/MediaFormat');
const bufferType = Java.type('java/nio/Buffer');
const byteBufferType = Java.type('java/nio/ByteBuffer');
const bufferInfoType = Java.type('android/media/MediaCodec$BufferInfo');
const handlerType = Java.type('android/os/Handler');
const looperType = Java.type('android/os/Looper');

// Android owns screen capture and H.264 compression. JS owns all stream bytes,
// framing, encryption, feedback, input mapping and session state.
export class Capture {
  constructor(configuration, onResize, onWake) {
    this.configuration = configuration;
    this.mirror = (configuration.mode || 'mirror') === 'mirror';
    this.onResize = onResize; this.onWake = onWake;
    this.manager = contextType.method('getSystemService', '(Ljava/lang/String;)Ljava/lang/Object;')(Java.host, 'display');
    this.global = displayGlobalType.staticMethod('getInstance', '()Landroid/hardware/display/DisplayManagerGlobal;')();
    const physical = this.physical();
    Object.assign(this, this.dimensions(physical));
    this.sourceState = physical.state;
    this.density = this.mirror ? physical.density : Number(configuration.density);
    if (![this.width,this.height].every(value => Number.isInteger(value) && value >= 320 && value <= 4096) ||
        !Number.isInteger(this.density) || this.density < 120 || this.density > 640)
      throw Error('Unsupported display dimensions or density');
    const sdk = Java.type('android/os/Build$VERSION').staticField('SDK_INT', 'I')();
    const flags = this.mirror ? 16 : 1 | 8 | 2 | 64 | 512 | 1024 | 256 | (sdk >= 33 ? 2048 : 0) | (sdk >= 34 ? 16384 : 0);
    this.display = displayManagerType.method('createVirtualDisplay', '(Ljava/lang/String;IIILandroid/view/Surface;I)Landroid/hardware/display/VirtualDisplay;')(
      this.manager,'Relay Remote',this.width,this.height,this.density,null,flags);
    if (!this.display) throw Error('Android refused the display');
    const logical = virtualType.method('getDisplay', '()Landroid/view/Display;')(this.display);
    try { this.displayId = displayType.method('getDisplayId', '()I')(logical); }
    finally { Java.release(logical); }
    this.inputDisplayId = this.mirror ? 0 : this.displayId;
    if (!this.mirror) this.lockProjection();
    const looper = looperType.staticMethod('myLooper', '()Landroid/os/Looper;')();
    this.handler = handlerType.constructor('(Landroid/os/Looper;)V')(looper);
    Java.release(looper);
    this.listener = Java.proxy(['android/hardware/display/DisplayManager$DisplayListener'], (method, id) => {
      if (method !== 'onDisplayChanged' || id !== 0 || this.closed) return;
      const physical = this.physical(), size = this.dimensions(physical);
      const waking = this.sourceState !== 0 && this.sourceState !== 2 && physical.state === 2;
      this.sourceState = physical.state;
      if (size.width !== this.width || size.height !== this.height) {
        if (this.mirror) this.density = physical.density;
        this.resize(size.width,size.height);
        this.onResize?.(size.width,size.height);
      } else if (this.mirror && waking) this.onWake?.();
    });
    displayManagerType.method('registerDisplayListener', '(Landroid/hardware/display/DisplayManager$DisplayListener;Landroid/os/Handler;)V')(
      this.manager,this.listener.object,this.handler);
  }
  physical() {
    const info = displayGlobalType.method('getDisplayInfo', '(I)Landroid/view/DisplayInfo;')(this.global,0);
    try {
      return {width:displayInfoType.field('logicalWidth','I')(info),height:displayInfoType.field('logicalHeight','I')(info),
        density:displayInfoType.field('logicalDensityDpi','I')(info),state:displayInfoType.field('state','I')(info)};
    } finally { Java.release(info); }
  }
  dimensions(physical) {
    if (this.mirror) return {width:physical.width,height:physical.height};
    const long = Math.max(this.configuration.width,this.configuration.height);
    const short = Math.min(this.configuration.width,this.configuration.height);
    return physical.width > physical.height ? {width:long,height:short} : {width:short,height:long};
  }
  lockProjection() {
    // Let dimensions follow orientation without rotating the projection twice.
    const runtimeType = Java.type('java/lang/Runtime'), processType = Java.type('java/lang/Process');
    const runtime = runtimeType.staticMethod('getRuntime', '()Ljava/lang/Runtime;')();
    const args = Java.array('[Ljava/lang/String;', ['/system/bin/wm','user-rotation','-d',String(this.displayId),'lock','0']);
    let process, seconds;
    try {
      process = runtimeType.method('exec', '([Ljava/lang/String;)Ljava/lang/Process;')(runtime,args);
      seconds = Java.type('java/util/concurrent/TimeUnit').staticField('SECONDS','Ljava/util/concurrent/TimeUnit;')();
      if (!processType.method('waitFor','(JLjava/util/concurrent/TimeUnit;)Z')(process,3n,seconds)) {
        const stopped = processType.method('destroyForcibly','()Ljava/lang/Process;')(process);
        Java.release(stopped);
        throw Error('Android did not configure virtual-display rotation');
      }
      if (processType.method('exitValue','()I')(process) !== 0) throw Error('Android refused virtual-display rotation');
    } finally { if (seconds) Java.release(seconds); if (process) Java.release(process); Java.release(args); Java.release(runtime); }
  }
  resize(width,height) {
    virtualType.method('resize','(III)V')(this.display,width,height,this.density);
    this.width=width; this.height=height;
  }
  start({width,height,frame}) {
    if (this.stream) throw Error('Video is already running');
    const encoder = codecType.staticMethod('createEncoderByType','(Ljava/lang/String;)Landroid/media/MediaCodec;')('video/avc');
    const format = formatType.staticMethod('createVideoFormat','(Ljava/lang/String;II)Landroid/media/MediaFormat;')('video/avc',width,height);
    let surface, info;
    try {
      for (const [key,value] of [['color-format',2130708361],['bitrate',8000000],['frame-rate',30],['i-frame-interval',1],
        ['profile',1],['max-bframes',0]]) formatType.method('setInteger','(Ljava/lang/String;I)V')(format,key,value);
      formatType.method('setFloat','(Ljava/lang/String;F)V')(format,'max-fps-to-encoder',30);
      formatType.method('setLong','(Ljava/lang/String;J)V')(format,'repeat-previous-frame-after',1000000n);
      codecType.method('configure','(Landroid/media/MediaFormat;Landroid/view/Surface;Landroid/media/MediaCrypto;I)V')(encoder,format,null,null,1);
      surface = codecType.method('createInputSurface','()Landroid/view/Surface;')(encoder);
      codecType.method('start','()V')(encoder);
      virtualType.method('setSurface','(Landroid/view/Surface;)V')(this.display,surface);
      info = bufferInfoType.constructor('()V')();
      const stream = {encoder,surface,info,frame,closed:false};
      this.stream = stream;
      return {close:() => this.closeStream(stream),requestSyncFrame:() => this.requestSyncFrame(stream)};
    } catch (error) {
      if (info) Java.release(info);
      if (surface) { Java.type('android/view/Surface').method('release','()V')(surface); Java.release(surface); }
      codecType.method('release','()V')(encoder); Java.release(encoder);
      throw error;
    } finally { Java.release(format); }
  }
  async poll() {
    const stream = this.stream;
    if (!stream || stream.closed || this.polling) return;
    this.polling = true;
    try {
      const index = codecType.method('dequeueOutputBuffer','(Landroid/media/MediaCodec$BufferInfo;J)I')(stream.encoder,stream.info,0n);
      if (index === -2) {
        const format = codecType.method('getOutputFormat','()Landroid/media/MediaFormat;')(stream.encoder);
        try {
          const parameters = [];
          for (const key of ['csd-0','csd-1']) {
            if (!formatType.method('containsKey','(Ljava/lang/String;)Z')(format,key)) continue;
            const buffer = formatType.method('getByteBuffer','(Ljava/lang/String;)Ljava/nio/ByteBuffer;')(format,key);
            try {
              const size = bufferType.method('remaining','()I')(buffer);
              if (size > 65536) throw Error('Codec configuration exceeds limit');
              const bytes = Java.array('[B',new Array(size).fill(0));
              try {
                const read = byteBufferType.method('get','([B)Ljava/nio/ByteBuffer;')(buffer,bytes);
                Java.release(read);
                parameters.push(Uint8Array.from(Java.elements('[B',bytes),value => value & 255));
              } finally { Java.release(bytes); }
            } finally { Java.release(buffer); }
          }
          const bytes = new Uint8Array(parameters.reduce((total,value) => total+value.length,0));
          let offset=0;
          for (const value of parameters) { bytes.set(value,offset); offset+=value.length; }
          if (bytes.length) await stream.frame(bytes,0,true);
        } finally { Java.release(format); }
        return;
      }
      if (index < 0) return;
      let data, buffer;
      const size = bufferInfoType.field('size','I')(stream.info);
      const flags = bufferInfoType.field('flags','I')(stream.info);
      const presentationUs = Number(bufferInfoType.field('presentationTimeUs','J')(stream.info));
      try {
        if (size <= 0) return;
        if (size > 16*1024*1024) throw Error('Video picture exceeds limit');
        buffer = codecType.method('getOutputBuffer','(I)Ljava/nio/ByteBuffer;')(stream.encoder,index);
        const offset = bufferInfoType.field('offset','I')(stream.info);
        const positioned = bufferType.method('position','(I)Ljava/nio/Buffer;')(buffer,offset);
        Java.release(positioned);
        const bytes = Java.array('[B',new Array(size).fill(0));
        try {
          const read = byteBufferType.method('get','([B)Ljava/nio/ByteBuffer;')(buffer,bytes);
          Java.release(read);
          data = Uint8Array.from(Java.elements('[B',bytes),value => value & 255);
        } finally { Java.release(bytes); }
      } finally {
        if (buffer) Java.release(buffer);
        codecType.method('releaseOutputBuffer','(IZ)V')(stream.encoder,index,false);
      }
      // Only compressed bytes are copied. Keep one ordered frame callback in
      // flight; its RTP packetization must finish before accepting another.
      if (data && !stream.closed) await stream.frame(data,presentationUs,(flags & 2) !== 0);
    } finally { this.polling = false; }
  }
  requestSyncFrame(stream) {
    if (stream.closed) return;
    const bundleType = Java.type('android/os/Bundle'), bundle = bundleType.constructor('()V')();
    try {
      bundleType.method('putInt','(Ljava/lang/String;I)V')(bundle,'request-sync',0);
      codecType.method('setParameters','(Landroid/os/Bundle;)V')(stream.encoder,bundle);
    } finally { Java.release(bundle); }
  }
  closeStream(stream) {
    if (stream.closed) return;
    stream.closed = true;
    if (this.stream === stream) { this.stream=null; virtualType.method('setSurface','(Landroid/view/Surface;)V')(this.display,null); }
    try { codecType.method('stop','()V')(stream.encoder); }
    finally {
      codecType.method('release','()V')(stream.encoder);
      Java.type('android/view/Surface').method('release','()V')(stream.surface);
      for (const value of [stream.info,stream.surface,stream.encoder]) Java.release(value);
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    displayManagerType.method('unregisterDisplayListener','(Landroid/hardware/display/DisplayManager$DisplayListener;)V')(this.manager,this.listener.object);
    this.listener.close();
    try { if (this.stream) this.closeStream(this.stream); }
    finally {
      virtualType.method('release','()V')(this.display);
      for (const value of [this.handler,this.display,this.global,this.manager]) Java.release(value);
    }
  }
}
