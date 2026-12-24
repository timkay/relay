// Optional Qt host: window control uses a separate private local socket. Video
// and input keep their existing binary sockets and never enter the QML bridge.
(() => {
  const url = location.href.replace(/^http:/, 'ws:').replace(/\/viewer$/, '/window');
  const socket = new WebSocket(url), pending = [];
  const postMessage = text => {
    if (socket.readyState === WebSocket.OPEN) socket.send(text);
    else if (pending.length < 32) pending.push(text);
  };
  window.relayWindowHost = {postMessage};
  // The shared app bar uses the same host bridge as other WebView windows.
  window.chrome ??= {};
  window.chrome.webview = {postMessage};
  window.nicotineNativeResizeEdges = true;
  window.relayWindowFocus = active => postMessage(JSON.stringify({action: 'window-focus', active}));
  window.relayWindowClose = () => postMessage(JSON.stringify({action: 'window-close'}));
  window.relayWindowVisibility = visible => postMessage(JSON.stringify({action:'window-visibility',visible}));
  socket.onopen = () => { for (const text of pending.splice(0)) socket.send(text); };
  socket.onmessage = event => {
    if (typeof event.data !== 'string' || event.data.length > 20000) { socket.close(); return; }
    const message = JSON.parse(event.data);
    if (message.window) console.info('relay-window:' + JSON.stringify(message.window));
    else window.relayViewerReceive(message);
  };
  socket.onclose = () => console.info('relay-window:{"close":true}');
})();
