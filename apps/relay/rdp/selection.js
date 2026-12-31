// Saved choices separate the RDP client, presentation backend and video decoder.
// Auto uses this order; explicit selections never silently choose another path.
export function rdpOptions(support, linux) {
  const native = {implementation:'JavaScript', available:support.javascript === true,
    description:'Native RDP: JavaScript bitmap and Progressive decoding; dynamic resolution, text and outgoing image clipboard and PCM audio.'};
  const free = {implementation:'FreeRDP', available:support.available === true,
    description:'Installed FreeRDP decodes the negotiated graphics in its worker and sends pixels to the viewer.'};
  const nativeReason = 'Native RDP is unavailable on this operating system';
  if (!linux) return [
    {...native, id:'JavaScript', label:'Native RDP', unavailableReason:nativeReason},
    {...free, id:'FreeRDP', label:'FreeRDP', unavailableReason:support.reason},
  ];
  const options = [
    {...native, id:'JavaScript', label:'Native RDP + GTK', viewer:'gtk', video:false,
      description:native.description + ' GTK/WebKit canvas presentation. No H.264 negotiation or GStreamer decoding.'},
    {...native, id:'JavaScriptQt', label:'Native RDP + Qt', viewer:'qt', video:true,
      description:'Native RDP with Qt/Chromium H.264 decoding, including AVC444 when supported. Bitmap and Progressive remain supported.'},
    {...free, id:'FreeRDP', label:'FreeRDP + Qt', viewer:'qt'},
    {...free, id:'FreeRDPGtk', label:'FreeRDP + GTK', viewer:'gtk'},
    {...native, id:'JavaScriptFFmpeg', label:'Native RDP + FFmpeg', viewer:'gtk', video:true,
      description:'Native RDP receives H.264; GStreamer’s installed FFmpeg decoder produces AVC420/AVC444 planes directly. GTK/WebKit combines and displays them. Bitmap and Progressive remain supported.'},
    {...native, id:'JavaScriptQtBitmap', label:'Native RDP + Qt (bitmap)', viewer:'qt', video:false,
      description:native.description + ' Qt/Chromium canvas presentation. No H.264 negotiation; compares viewers with the GTK bitmap path.'},
  ];
  return options.map(option => {
    const reason = !option.available ? (option.implementation === 'JavaScript' ? nativeReason : support.reason)
      : option.viewer === 'qt' && !linux.qt ? linux.qtReason || 'Qt WebEngine is not available'
      : option.id === 'JavaScriptFFmpeg' && !linux.ffmpeg ? 'The FFmpeg GStreamer H.264 decoder is not installed or compatible' : '';
    return {...option, available:option.available && !reason, unavailableReason:reason,
      description:option.description + (option.implementation === 'FreeRDP'
        ? (option.viewer === 'qt' ? ' Qt/Chromium presents the pixels; Qt does not decode this RDP stream.'
          : ' GTK/WebKit presents the pixels; GStreamer is not involved.') : '')};
  });
}

export function selectRdpOption(options, preference = 'Auto') {
  const option = preference === 'Auto' ? options.find(item => item.available)
    : options.find(item => item.id === preference);
  if (!option?.available) throw Error(option?.unavailableReason || 'The selected RDP path is unavailable');
  return option;
}
