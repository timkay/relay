// Mobile presentation shares Relay's browser protocol engines. A remote is
// connected only while its desktop is being viewed.
(() => {
  const element = id => document.getElementById(id);
  const host = (action, values = {}) => window.webkit.messageHandlers.windowAction.postMessage(JSON.stringify({action,...values}));
  const sessions = new Map();
  let computers = [], selected = null, editing = null, pendingKey = null, paused = false, viewRequested = null;
  let keyboardHeight = 0, keyboardShrank = false;
  const menu = element('menu'), dialog = element('connection-dialog'), keyboardInput = element('keyboard-input');
  const keyboard = new window.RelayKeyboard(() => sessions.get(selected)?.rfb, () => select(null));
  const status = text => { element('list-status').textContent = text; };
  const current = () => sessions.get(selected);
  const displayValues = {local:0,native:1,native2:2,fit:-1};
  function displayPreference(computer) {
    const value = globalThis.RelaySizing.selection(computer);
    return Object.keys(displayValues).find(key => displayValues[key] === value) || 'local';
  }
  function displaySize(computer) {
    if (globalThis.RelaySizing.edgeMode(computer) !== 'local') return undefined;
    return {width:Math.round(window.innerWidth * devicePixelRatio),
      height:Math.round(window.innerHeight * devicePixelRatio)};
  }
  function closeMenu() { menu.hidden = true; element('menu-button').setAttribute('aria-expanded','false'); }
  function updateMenu() {
    const remote = !!selected;
    for (const name of ['show-hosts','show-keyboard','connection-options','disconnect']) element(name).disabled = !remote;
    element('keyboard-button').hidden = !remote;
  }
  function showKeyboard() {
    closeMenu(); keyboardHeight = window.innerHeight; keyboardShrank = false; keyboardInput.focus();
  }
  element('menu-button').onclick = () => {
    const open = menu.hidden; menu.hidden = !open;
    element('menu-button').setAttribute('aria-expanded',String(open));
    if (open) keyboard.release();
  };
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('#menu,#menu-button')) closeMenu();
  });
  function visibility() {
    for (const [id,session] of sessions) session.rfb?.setUpdateVisible(id === selected && !paused && document.visibilityState !== 'hidden');
  }
  function fit(session = current()) {
    if (!session?.rfb?.width || selected !== session.computer.id) return;
    const stage = element('remote-stage'), rfb = session.rfb;
    const scale = globalThis.RelaySizing.scale(session.computer, rfb,
      {width:stage.clientWidth,height:stage.clientHeight}, devicePixelRatio || 1);
    const view=session.view ||= {zoom:1,x:0,y:0};
    const width=rfb.width*scale, height=rfb.height*scale;
    // Keep part of the desktop visible while allowing its edges to move well
    // inside the viewport, including away from the phone's system bars.
    const limitX = view.zoom > 1 ? Math.max(0,(width*view.zoom+stage.clientWidth)/2-40) : 0;
    const limitY = view.zoom > 1 ? Math.max(0,(height*view.zoom+stage.clientHeight)/2-40) : 0;
    view.x=Math.max(-limitX,Math.min(limitX,view.x));
    view.y=Math.max(-limitY,Math.min(limitY,view.y));
    Object.assign(session.surface.style,{width:width+'px',height:height+'px',transform:`translate(${view.x}px,${view.y}px) scale(${view.zoom})`});
    session.canvas.style.width = Math.max(1,Math.floor(rfb.width * scale)) + 'px';
    session.canvas.style.height = Math.max(1,Math.floor(rfb.height * scale)) + 'px';
  }
  function select(id) {
    keyboard.release(); keyboardInput.blur(); closeMenu();
    if (selected && selected !== id && sessions.has(selected)) {
      const previous = selected;
      stop(previous); host('disconnect',{id:previous});
    }
    selected = id && sessions.has(id) ? id : null;
    element('hosts-page').hidden = !!selected; element('remote-page').hidden = !selected;
    for (const [key,session] of sessions) session.surface.hidden = key !== selected;
    if (selected) {
      const session = current();
      element('remote-status').textContent = session.detail || session.computer.name || session.computer.host;
      session.canvas.focus({preventScroll:true}); fit();
    }
    visibility(); updateMenu(); host('selected',{id:selected});
  }
  function renderHosts() {
    const list = element('hosts'); list.replaceChildren();
    for (const computer of computers) {
      const session = sessions.get(computer.id), state = session?.state || computer.status || computer.state || 'Connect';
      const row = document.createElement('div'); row.className = 'host'; row.dataset.hostId=computer.id;
      row.tabIndex = 0; row.setAttribute('role','button');
      const name = document.createElement('span'); name.className = 'name'; name.textContent = computer.name || computer.hostname || computer.host;
      const connection = document.createElement('span'); connection.className = 'state';
      connection.textContent = computer.backend === 'rdp' ? 'Unavailable' : state;
      const address = document.createElement('span'); address.className = 'address';
      const names = [...new Set([computer.hostname || computer.host, computer.address].filter(Boolean))];
      address.textContent = names.join(' · ') + ' · ' + (computer.backend === 'apple' ? 'Apple' : computer.backend === 'rdp' ? 'RDP' : 'VNC');
      const options = document.createElement('button'); options.className = 'host-options'; options.type = 'button';
      options.textContent = '⋮'; options.setAttribute('aria-label','Connection options for ' + (computer.name || computer.host));
      options.onclick = event => { event.stopPropagation(); showConnection(computer); };
      row.append(name,connection,options,address);
      const detail = session?.error || computer.detail;
      if (detail) { const message = document.createElement('span'); message.className = 'detail'; message.textContent = detail; row.append(message); }
      row.onclick = () => {
        if (session?.state === 'Connected') select(computer.id);
        else if (computer.hasPassword) { viewRequested = computer.id; host('view',{id:computer.id}); }
        else showConnection(computer);
      };
      row.onkeydown = event => {
        if (event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); row.click(); }
      };
      list.append(row);
    }
    if (!computers.length) status('No hosts found yet. Discover again or add a host.');
    else status(computers.length + (computers.length === 1 ? ' host' : ' hosts'));
  }
  const codecSupport = {H264:typeof VideoDecoder === 'function',HEVC:false};
  async function checkCodecs() {
    codecSupport.H264 = !!await window.RelayApple.H264Decoder.configuration({hardwareAcceleration:'no-preference'});
    codecSupport.HEVC = !!await window.RelayApple.HevcDecoder.configuration({hardwareAcceleration:'no-preference'});
    encodingChoices(element('encoding').value);
  }
  function encodingChoices(preference = 'Auto') {
    const mode = element('protocol').value;
    const choices = mode === 'apple' ? ['Auto','H.264','Zlib','HEVC'] : ['Auto','ZRLE','Hextile','Raw'];
    element('encoding').replaceChildren(...choices.map(value => {
      const option=document.createElement('option'); option.value=option.textContent=value;
      option.disabled = value === 'H.264' && !codecSupport.H264 || value === 'HEVC' && !codecSupport.HEVC;
      return option;
    }));
    element('encoding').value=choices.includes(preference) ? preference : 'Auto';
  }
  function showConnection(computer = {}) {
    editing = {...computer}; pendingKey = null; closeMenu();
    element('connection-title').textContent = computer.name ? 'Connect to ' + computer.name : 'Connect';
    element('hostname').value = computer.hostname || computer.host || computer.address || '';
    element('port').value = computer.port || 5900;
    element('protocol').value = computer.backend || 'vnc';
    encodingChoices(computer.encodings?.[computer.backend] || 'Auto');
    element('username').value = computer.username || '';
    element('password').value = ''; element('password').type = 'password';
    element('password').placeholder = computer.hasPassword ? '••••••••' : '';
    element('username').required = computer.backend === 'apple' || computer.usernameRequired === true;
    element('show-password').setAttribute('aria-pressed','false');
    element('show-password').setAttribute('aria-label','Show password');
    element('show-password').disabled = true;
    element('remember').checked = computer.autoConnect ?? computer.wanted ?? computer.saved ?? true;
    for (const value of Object.keys(displayValues)) {
      element('display-' + value).checked = displayPreference(computer) === value;
      element('display-' + value).disabled = false;
    }
    element('connection-feedback').textContent = sessions.get(computer.id)?.error || computer.detail || '';
    element('accept-key').hidden = true;
    element('connect').disabled = computer.backend === 'rdp';
    element('connect').textContent = sessions.get(computer.id)?.state === 'Connected' ? 'View' : 'Connect';
    if (!dialog.open) {
      dialog.showModal();
      // A modal otherwise focuses the first text input and opens the phone keyboard.
      element('cancel').focus({preventScroll:true});
    }
  }
  element('discover').onclick = () => { status('Looking for hosts on this network…'); host('discover'); };
  element('connect-self').onclick = () => { closeMenu(); host('connect-self'); };
  element('hostname').setAttribute('autocorrect', 'off');
  element('add-host').onclick = () => showConnection();
  element('cancel').onclick = () => dialog.close();
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
  dialog.onclose = () => { element('password').value = ''; editing = null; pendingKey = null; };
  element('password').onfocus = () => element('password').select();
  element('password').oninput = () => {
    element('show-password').disabled = !element('password').value;
    if (!element('password').value) {
      element('password').type = 'password';
      element('show-password').setAttribute('aria-pressed','false');
      element('show-password').setAttribute('aria-label','Show password');
    }
  };
  element('show-password').onclick = () => {
    if (!element('password').value) return;
    const visible = element('password').type === 'password';
    element('password').type = visible ? 'text' : 'password';
    element('show-password').setAttribute('aria-pressed',String(visible));
    element('show-password').setAttribute('aria-label',visible ? 'Hide password' : 'Show password');
  };
  element('protocol').onchange = () => { element('connect').disabled = element('protocol').value === 'rdp'; element('username').required=element('protocol').value==='apple'; for (const value of Object.keys(displayValues)) element('display-' + value).disabled=false; encodingChoices(); };
  element('connection-form').onsubmit = event => {
    event.preventDefault();
    const computer = {...editing,host:element('hostname').value.trim(),hostname:element('hostname').value.trim(),port:Number(element('port').value),backend:element('protocol').value,username:element('username').value.trim(),autoConnect:element('remember').checked};
    const choice = Object.keys(displayValues).find(value => element('display-' + value).checked) || 'local';
    computer.displayScales = {...computer.displayScales,[computer.backend]:displayValues[choice]};
    delete computer.displayPreference; delete computer.request4k;
    computer.encodings={...computer.encodings,[computer.backend]:element('encoding').value};
    if (!computer.host || !Number.isInteger(computer.port) || computer.port < 1 || computer.port > 65535) return;
    if (computer.backend === 'apple' && !computer.username) { element('connection-feedback').textContent = 'Enter the remote username.'; return; }
    const sameTarget = computer.host === (editing.hostname || editing.host || editing.address) && computer.port === (editing.port || 5900) &&
      computer.backend === (editing.backend || 'vnc') && computer.username === (editing.username || '');
    const session = sessions.get(editing.id);
    const sameEncoding = (computer.encodings[computer.backend] || 'Auto') === (editing.encodings?.[computer.backend] || 'Auto');
    const sameRemember = computer.autoConnect === (editing.autoConnect ?? editing.wanted ?? editing.saved ?? true);
    if (sameTarget && sameEncoding && sameRemember && !element('password').value && session?.state === 'Connected') {
      const id = editing.id;
      if (displayPreference(computer) !== displayPreference(editing)) {
        session.computer.displayScales = computer.displayScales;
        host('update-display',{id,displayScales:computer.displayScales});
        const size = displaySize(computer);
        if (computer.backend === 'apple' && size) session.rfb.setDesktopSize(size.width,size.height);
        else if (computer.backend === 'apple' && displayPreference(editing) === 'local' && session.rfb.nativeDesktopSize) {
          const native = session.rfb.nativeDesktopSize;
          session.rfb.setDesktopSize(native.width,native.height);
        }
        fit(session);
      }
      dialog.close(); select(id); return;
    }
    const password = !element('password').value && editing.hasPassword && sameTarget ? undefined : element('password').value;
    element('connection-feedback').textContent = 'Connecting…';
    host('connect',{computer,password,remember:element('remember').checked});
  };
  element('accept-key').onclick = () => {
    if (!pendingKey || !editing?.id) return;
    host('accept-key',{id:editing.id,fingerprint:pendingKey});
    editing.serverKey = {host:editing.host,port:editing.port,fingerprint:pendingKey};
    pendingKey = null; element('accept-key').hidden = true;
    element('connection-feedback').textContent = 'New key accepted. Connect to continue.';
  };
  element('show-hosts').onclick = () => select(null);
  element('show-keyboard').onclick = showKeyboard;
  element('keyboard-button').onclick = showKeyboard;
  element('connection-options').onclick = () => { if (current()) showConnection(current().computer); };
  element('disconnect').onclick = () => { if (selected) { const id = selected; stop(id); host('disconnect',{id}); select(null); } };
  element('fit-desktop').onclick = () => { if (current()) { current().view={zoom:1,x:0,y:0}; fit(); } closeMenu(); };
  element('quit').onclick = () => { closeMenu(); host('quit'); };
  function stop(id) {
    const session = sessions.get(id); if (!session) return;
    session.closed = true; clearTimeout(session.timeout);
    session.rfb?.close(); session.socket?.close(); session.surface.remove(); sessions.delete(id);
    renderHosts();
  }
  function start(message) {
    const computer = message.computer, id = computer.id;
    if (document.hidden) { host('disconnect',{id}); return; }
    stop(id);
    const canvas = document.createElement('canvas'); canvas.className = 'remote-canvas'; canvas.tabIndex = 0;
    canvas.setAttribute('aria-label',(computer.name || computer.host) + ' remote desktop');
    const surface=document.createElement('div'); surface.className='remote-surface'; surface.hidden=true; surface.append(canvas);
    element('remote-stage').append(surface);
    const session = {computer,canvas,surface,platform:message.platform,state:'Connecting',acknowledged:0,closed:false}; sessions.set(id,session);
    if (!computers.some(item => item.id === id)) computers.push(computer);
    function failed(detail, retryable = false) {
      if (session.closed || session.error) return;
      if (detail === 'Media socket closed' && session.mediaError) detail += ': ' + session.mediaError;
      detail = session.rfb?.authenticationFailure?.(detail) || detail;
      session.error = detail; session.detail = detail; session.state = 'Connect'; clearTimeout(session.timeout);
      session.rfb?.close(); session.socket?.close();
      if (editing?.id === id || editing && !editing.id && editing.host === computer.host) element('connection-feedback').textContent = detail;
      if (selected === id) element('remote-status').textContent = detail;
      renderHosts(); host('session-status',{id,state:'error',detail,retryable});
    }
    const writeFlow = new globalThis.RelayWriteFlow(sendDirect);
    function send(bytes) {
      return computer.backend === 'apple' ? writeFlow.write(bytes) : sendDirect(bytes);
    }
    function sendDirect(bytes) {
      if (session.closed || session.error) return;
      if (session.socket?.readyState !== WebSocket.OPEN) throw Error('Local viewer connection is closed');
      if (session.socket.bufferedAmount + bytes.length > 1048576) throw Error('Outgoing viewer queue is full');
      session.socket.send(bytes);
    }
    function acknowledge() {
      const rfb = session.rfb;
      if (!rfb || session.error || session.socket?.readyState !== WebSocket.OPEN || rfb.state === 'inflating') return;
      const accepted = rfb.acceptedTransportBytes ?? rfb.transportBytes ?? rfb.receivedBytes;
      if (accepted !== session.acknowledged && (accepted - session.acknowledged >= 262144 || !rfb.buffer.length)) {
        session.acknowledged = accepted; session.socket.send(String(accepted));
      }
    }
    function connected(size) {
      if (session.error || session.closed) return;
      const requested = session.rfb?.requestedDisplay;
      if (computer.backend === 'apple' && session.rfb?.connected && requested) {
        if (size.width === requested.width && size.height === requested.height) session.unexpectedSize = null;
        else {
          const mismatch = `${size.width}x${size.height}/${requested.width}x${requested.height}`;
          if (session.unexpectedSize !== mismatch) {
            // macOS can switch back to its physical display mode on login.
            // Reassert the phone's requested size once per distinct mismatch;
            // do not loop if the server cannot provide that mode.
            session.unexpectedSize = mismatch;
            session.rfb.sendDisplaySize();
          }
        }
      }
      session.state = 'Connected'; session.size = size; clearTimeout(session.timeout);
      renderHosts(); fit(session); visibility(); host('session-status',{id,state:'connected',width:size.width,height:size.height});
      if (viewRequested === id) { viewRequested = null; select(id); }
      if (editing && (editing.id === id || !editing.id && element('hostname').value.trim() === computer.host)) {
        dialog.close(); select(id);
      }
    }
    session.fail = failed;
    const Client = computer.backend === 'apple' ? window.RelayAppleRFB : window.RelayRSARFB;
    try {
      const encoding = computer.encodings?.apple === 'Auto' || !computer.encodings?.apple
        ? (codecSupport.H264 ? 'H.264' : 'Zlib') : computer.encodings.apple;
      let encodingChoice = message.encodingChoice || (computer.backend === 'apple'
        ? {id:encoding,encoding,hardwareAcceleration:'no-preference'} : undefined);
      // The Pixel hardware decoder stalls on Silvy's portrait H.264 stream.
      // Use the installed software decoder for this requested mobile size;
      // 4K keeps the normal hardware-capable selection.
      const requestedSize = displaySize(computer);
      if (message.platform === 'android' && requestedSize && (requestedSize.width < 3840 || requestedSize.height < 2160) && encodingChoice?.encoding === 'H.264')
        encodingChoice = {...encodingChoice,hardwareAcceleration:'prefer-software'};
      session.rfb = new Client({canvas,password:message.password || '',username:computer.username || '',send,drain:acknowledge,
        socketURL:message.socketURL,audioURL:message.audioURL,showSentKeys:false,clipboardEnabled:false,
        encodingChoice,
        encodingPreference:computer.backend === 'apple' ? 'H.264' : computer.encodings?.vnc || 'Auto',
        displaySize:requestedSize,preserveResolution:!requestedSize,
        remoteDevice:info=>host('device-info',{id,info}),
        serverFingerprint:computer.serverKey?.host === computer.host && computer.serverKey.port === computer.port ? computer.serverKey.fingerprint : undefined,
        serverKeyChanged:fingerprint => {
          if (!dialog.open) showConnection(computer);
          pendingKey = fingerprint; element('accept-key').hidden = false;
          host('key-changed',{id,fingerprint});
        },
        serverVerified:(fingerprint,authentication) => host('server-key',{id,fingerprint,authentication}),
        credentialsRequired:username => {
          computer.usernameRequired = username;
          if (editing?.id === id) element('username').required = username;
          host('credentials-required',{id,username});
        },
        videoFallback:(detail,retryable,encoding) => failed(encoding + ': ' + detail,retryable),
        ready:connected,error:failed,
        log:summary => {
          if (summary.width && summary.height) fit(session);
          if (summary.event === 'apple-video-dimensions') {
            session.detail = `${computer.name || computer.host} · ${summary.encoding} · encoded ${summary.encodedWidth} × ${summary.encodedHeight} · decoded ${summary.width} × ${summary.height}`;
            if (selected === id) element('remote-status').textContent = session.detail;
          }
          if (summary.event === 'apple-video-first-frame' || summary.event === 'first-frame') {
            session.detail ||= (computer.name || computer.host) + ' · ' + (summary.encoding || computer.backend);
            if (selected === id) element('remote-status').textContent = session.detail;
          }
        }});
      session.rfb.backgroundUpdates = false;
      session.rfb.setUpdateVisible(false);
      session.socket = new WebSocket(message.socketURL); session.socket.binaryType = 'arraybuffer';
      session.socket.onmessage = event => {
        if (session.closed || session.error) return;
        if (typeof event.data === 'string' && writeFlow.acknowledge(event.data)) return;
        if (!(event.data instanceof ArrayBuffer)) { failed('Unexpected local viewer message'); return; }
        session.rfb.feed(new Uint8Array(event.data));
      };
      session.socket.onerror = () => failed('Local viewer connection failed.');
      session.socket.onclose = () => { writeFlow.close(); failed('Remote computer disconnected.',true); };
      session.timeout = setTimeout(() => failed('Connection timed out. Check the host and login.'),60000);
      input(session); renderHosts();
    } catch (error) { failed(error.message); }
  }
  function input(session) {
    const canvas = session.canvas;
    const stage = element('remote-stage');
    function point(event) {
      const bounds = canvas.getBoundingClientRect();
      return {x:Math.max(0,Math.min(canvas.width - 1,Math.floor((event.clientX - bounds.left) * canvas.width / bounds.width))),
        y:Math.max(0,Math.min(canvas.height - 1,Math.floor((event.clientY - bounds.top) * canvas.height / bounds.height)))};
    }
    const touches=new Map();
    let gesture=null, lastTap=null, remoteDrag=null;
    function baseline() {
      const points=[...touches.values()];
      const a=points[0], b=points[1] || a;
      gesture={distance:Math.hypot(a.x-b.x,a.y-b.y),...session.view};
      // Keep gesture midpoint separate from the saved pan offsets.
      gesture.midX=(a.x+b.x)/2; gesture.midY=(a.y+b.y)/2;
    }
    function touch(event) {
      event.preventDefault();
      const id=event.pointerId;
      if (event.type==='pointerdown') {
        touches.set(id,{x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,moved:false});
        stage.setPointerCapture(id);
        if (touches.size>1) for (const point of touches.values()) point.moved=true;
        if (touches.size>1) {
          if (remoteDrag) {
            const p=point({clientX:remoteDrag.x,clientY:remoteDrag.y});
            session.rfb.pointer(p.x,p.y,0); remoteDrag=null;
          }
          lastTap=null;
        } else if (lastTap && Date.now()-lastTap.time<350 && Math.hypot(event.clientX-lastTap.x,event.clientY-lastTap.y)<24) {
          remoteDrag=touches.get(id); lastTap=null;
          const p=point(event); session.rfb.pointer(p.x,p.y,1);
        } else lastTap=null;
        baseline();
      } else if (event.type==='pointermove' && touches.has(id)) {
        const pointer=touches.get(id); pointer.x=event.clientX; pointer.y=event.clientY;
        if (Math.hypot(pointer.x-pointer.startX,pointer.y-pointer.startY)>8) pointer.moved=true;
        if (remoteDrag===pointer) {
          const p=point(event); session.rfb.pointer(p.x,p.y,1); return;
        }
        if (!pointer.moved) return;
        const points=[...touches.values()], a=points[0], b=points[1] || a;
        const midX=(a.x+b.x)/2, midY=(a.y+b.y)/2;
        const view=session.view;
        const zoom=gesture.distance>0 ? Math.max(1,Math.min(8,gesture.zoom*Math.hypot(a.x-b.x,a.y-b.y)/gesture.distance)) : gesture.zoom;
        const stage=element('remote-stage').getBoundingClientRect();
        const ratio=zoom/gesture.zoom;
        view.x=midX-stage.left-stage.width/2-(gesture.midX-stage.left-stage.width/2-gesture.x)*ratio;
        view.y=midY-stage.top-stage.height/2-(gesture.midY-stage.top-stage.height/2-gesture.y)*ratio;
        view.zoom=zoom; fit(session);
      } else if (touches.has(id)) {
        const pointer=touches.get(id);
        if (remoteDrag===pointer) {
          const p=point(event); session.rfb.pointer(p.x,p.y,0); remoteDrag=null;
        } else if (event.type==='pointerup' && touches.size===1 && !pointer.moved) {
          lastTap={time:Date.now(),x:event.clientX,y:event.clientY};
          const p=point(event); session.rfb.pointer(p.x,p.y,1); session.rfb.pointer(p.x,p.y,0);
        }
        touches.delete(id); if (touches.size) baseline();
      }
    }
    session.touch = touch;
    for (const name of ['pointerdown','pointermove','pointerup','pointercancel']) {
      stage['on' + name] = event => {
        const active = current();
        if (event.pointerType === 'touch' && active?.rfb.connected) active.touch(event);
      };
    }
    canvas.oncontextmenu = event => event.preventDefault();
    canvas.onpointerdown = event => {
      if (selected !== session.computer.id || !session.rfb.connected) return;
      if (event.pointerType==='touch') return;
      if (event.isPrimary===false) return;
      event.preventDefault(); canvas.focus({preventScroll:true}); canvas.setPointerCapture(event.pointerId);
      const p = point(event); session.pointer = event.pointerId; session.button = event.button === 2 ? 4 : event.button === 1 ? 2 : 1;
      session.rfb.pointer(p.x,p.y,session.button);
    };
    canvas.onpointermove = event => {
      if (selected !== session.computer.id || !session.rfb.connected) return;
      if (event.pointerType==='touch') return;
      event.preventDefault(); const p = point(event); session.rfb.pointer(p.x,p.y,session.pointer === event.pointerId ? session.button : 0);
    };
    canvas.onpointerup = canvas.onpointercancel = event => {
      if (event.pointerType==='touch') return;
      if (session.pointer !== event.pointerId) return;
      event.preventDefault(); const p = point(event); session.rfb.pointer(p.x,p.y,0); session.pointer = null;
    };
    canvas.addEventListener('wheel',event => { event.preventDefault(); session.rfb.wheel(event.deltaX,event.deltaY,event.deltaMode); },{passive:false});
  }
  function tapKey(symbol) { const rfb = current()?.rfb; if (rfb?.connected) { rfb.key(symbol,true); rfb.key(symbol,false); } }
  document.addEventListener('keydown',event => {
    if (!selected || dialog.open || !menu.hidden || event.isComposing || event.key === 'Unidentified' || event.key === 'Process') return;
    // Soft keyboard text arrives through input/composition; physical keys retain
    // key-up semantics and modifiers through the shared desktop keyboard mapper.
    if (event.target === keyboardInput && event.key.length === 1 && !event.code) return;
    keyboard.event(event);
  });
  document.addEventListener('keyup',event => {
    if (selected && !dialog.open && menu.hidden && !event.isComposing && event.key !== 'Unidentified' && event.key !== 'Process') keyboard.event(event);
  });
  let composing = false;
  keyboardInput.oncompositionstart = () => { composing = true; };
  keyboardInput.oncompositionend = () => { composing = false; typeText(); };
  function typeText() {
    if (composing) return;
    for (const char of keyboardInput.value) { const value = char.codePointAt(0); tapKey(value <= 255 ? value : 0x01000000 | value); }
    keyboardInput.value = '';
  }
  keyboardInput.oninput = typeText;
  keyboardInput.onbeforeinput = event => {
    if (event.inputType === 'deleteContentBackward') { event.preventDefault(); tapKey(0xff08); }
    else if (event.inputType === 'insertLineBreak') { event.preventDefault(); tapKey(0xff0d); }
  };
  document.addEventListener('visibilitychange',() => {
    if (document.hidden) {
      keyboard.release(); viewRequested = null;
      for (const id of [...sessions.keys()]) { stop(id); host('disconnect',{id}); }
      if (selected) select(null);
      host('page-hidden');
    }
    visibility();
  });
  window.addEventListener('resize',() => {
    const session = current();
    if (document.activeElement === keyboardInput && keyboardHeight) {
      if (window.innerHeight < keyboardHeight - 50) keyboardShrank = true;
      else if (keyboardShrank) { keyboardInput.blur(); keyboardHeight = 0; keyboardShrank = false; }
    }
    // Opening the phone keyboard shrinks the viewport temporarily; do not
    // reconfigure the remote display while the user is typing.
    if (session?.computer.backend === 'apple' && document.activeElement !== keyboardInput) {
      const size = displaySize(session.computer);
      if (size) session.rfb?.setDesktopSize(size.width, size.height);
    }
    fit();
  });
  window.receive = message => {
    if (message.hosts) { computers = message.hosts; renderHosts(); }
    if (message.selfConnection) showConnection(message.selfConnection);
    if (message.session) start(message.session);
    if (message.mediaError) {
      const session = sessions.get(message.mediaError.id);
      if (session) {
        session.mediaError = message.mediaError.detail;
        if (session.error?.endsWith('Media socket closed')) {
          session.error += ': ' + session.mediaError;
          session.detail = session.error;
          if (selected === message.mediaError.id) element('remote-status').textContent = session.error;
          renderHosts();
        }
      }
    }
    if (message.disconnected) { stop(message.disconnected); if (selected === message.disconnected) select(null); }
    if (message.network?.state === 'error') {
      const session = sessions.get(message.network.id);
      if (session) session.fail(message.network.detail, message.network.retryable);
      else if (dialog.open) element('connection-feedback').textContent = message.network.detail;
      else status(message.network.detail);
    }
    if (typeof message.paused === 'boolean') { paused = message.paused; if (paused) keyboard.release(); visibility(); }
    if (message.back) {
      if (dialog.open) dialog.close();
      else if (!menu.hidden) closeMenu();
      else if (selected) tapKey(0x1008ff26);
      else host('local-back');
    }
    if (message.error) { if (dialog.open) element('connection-feedback').textContent = message.error; else status(message.error); }
    if (message.status) status(message.status);
  };
  updateMenu(); checkCodecs().catch(error=>status('Decoder check: '+error.message)).finally(()=>host('ready'));
})();
