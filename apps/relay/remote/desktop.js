// Fit the desktop in CSS pixels and map input
// back to its original framebuffer coordinates.
(() => {
  const byId = id => document.getElementById(id);
  const encode = bytes => btoa(String.fromCharCode(...bytes));
  const decode = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));
  const directions = {right: [1, 0], left: [-1, 0], top: [0, -1], bottom: [0, 1]};
  const opposite = {right: 'left', left: 'right', top: 'bottom', bottom: 'top'};
  const displayScale = (computer, size) => globalThis.RelaySizing.reduction(computer, size);
  const displayMode = computer => globalThis.RelaySizing.edgeMode(computer);
  function placement(edge, width, height, viewportWidth, viewportHeight, reduction = 1, mode = 'vnc') {
    const fit = Math.min(viewportWidth / width, viewportHeight / height);
    const scale = globalThis.RelaySizing.imageScale(fit, mode, reduction);
    width *= scale; height *= scale;
    const x = edge === 'left' ? 0 : edge === 'right' ? viewportWidth - width : (viewportWidth - width) / 2;
    const y = edge === 'top' ? 0 : edge === 'bottom' ? viewportHeight - height : (viewportHeight - height) / 2;
    return {x, y, width, height, scale, startX: edge === 'left' ? -width : edge === 'right' ? viewportWidth : x,
      startY: edge === 'top' ? -height : edge === 'bottom' ? viewportHeight : y};
  }
  function pointerPosition(event, canvas) {
    const rect = canvas.getBoundingClientRect();
    return {x: (event.clientX - rect.left) * canvas.width / rect.width,
      y: (event.clientY - rect.top) * canvas.height / rect.height};
  }
  function entryPoint(edge, width, height) {
    const insetX = Math.min(10, width / 2), insetY = Math.min(10, height / 2);
    return {x: edge === 'right' ? insetX : edge === 'left' ? width - insetX : width / 2,
      y: edge === 'bottom' ? insetY : edge === 'top' ? height - insetY : height / 2};
  }
  function neighbor(computers, current, edge) {
    const [dx, dy] = directions[edge];
    return computers.find(item => item.x === current.x + dx && item.y === current.y + dy);
  }
  function awayFromEdges(point, bounds, inset = 6) {
    return point.x >= bounds.left + inset && point.x < bounds.right - inset &&
      point.y >= bounds.top + inset && point.y < bounds.bottom - inset;
  }
  window.RelayDesktopGeometry = {placement, displayScale, displayMode, pointerPosition, entryPoint, neighbor, opposite, awayFromEdges};
  window.startRelayRemote = host => {
    const sessions = new Map();
    let showSentKeys = true;
    const previews = new Map();
    const connectionErrors = new Map(), changedKeys = new Set();
    let connectingDialog = null, manualConnection = null, closingEstablishedDialog = false;
    let connectionEdited = false;
    let certificateCheck = null, certificateTimer = null, certificateSequence = 0;
    let rdpSupportTimer = null;
    function refreshRdpSupport() {
      clearTimeout(rdpSupportTimer);
      rdpSupportTimer = null;
      if (!viewerWindows || !byId('vnc-auth').open) return;
      host('remote-rdp-support');
      rdpSupportTimer = setTimeout(refreshRdpSupport, 2000);
    }
    function checkRdpCertificate(delay = 500) {
      clearTimeout(certificateTimer);
      certificateCheck = null;
      host('remote-rdp-certificate', {request:String(++certificateSequence),cancel:true});
      if (!byId('vnc-auth').open || byId('remote-mode').value !== 'rdp' || (!rdpSupport.available && !rdpSupport.javascript)) return;
      const hostName = byId('remote-host').value.trim(), port = Number(byId('remote-port').value);
      if (!hostName || hostName.length > 253 || /[\s\0,]/.test(hostName) || !Number.isInteger(port) || port < 1 || port > 65535) return;
      certificateCheck = {computerId:current?.id,request:String(++certificateSequence),host:hostName,port,checking:true};
      certificateTimer = setTimeout(() => {
        certificateTimer = null;
        host('remote-rdp-certificate', certificateCheck);
      }, delay);
      connectionFeedback(); validateCredentials();
    }
    const automaticConnections = new Set(), retries = new Map();
    const sleeping = new Set();
    let waitingForWakeWindow = new Set();
    const retryPasswords = new Map(); // Current sessions only; never persisted.
    let keepRemoteAwake = false, keepAwakeMinutes = 0;
    let computers = [], current = null, discovered = null, armed = true, active = null, pointer = null, closing = false;
    const nativeKeys = new Map();
    let armedTargets = '';
    let viewerWindows = false, localProbe;
    let rdpSupport = {available:false, reason:'RDP requires the installed FreeRDP 3 client libraries.'};
    let encodingOptions = {vnc: ['ZRLE', 'Hextile', 'Raw'].map(encoding => ({id: encoding, encoding, description: encoding})), apple: []};
    const unavailableEncodings = new Map();
    let layoutSignature = '', layoutScale = 1, layoutDragging = false;
    // Wait for the initial saved layout before painting or arming any edges.
    let restoring = true;
    let started = false, lastDiscovery = 0, discoveryTimer;
    const pendingDiscovery = new Map();
    const isAddress = window.RelayDiscovery.isAddress;
    const sameHost = (left, right) => typeof left === 'string' && typeof right === 'string' &&
      left.toLowerCase().replace(/\.$/, '') === right.toLowerCase().replace(/\.$/, '');
    // Connection feedback stays with its tile/dialog; global failures are logged.
    const error = (text, applicationWide = false) => {
      if (!applicationWide) return;
      console.warn(text);
    };
    function transferRates({mbps = 0, averageMbps = 0, fps = 0}) {
      return `${mbps.toFixed(1)} Mbps now · ${averageMbps.toFixed(1)} Mbps average · ${fps.toFixed(1)} fps`;
    }
    const local = {id: 'local', name: 'Local computer', x: 0, y: 0};
    const COLUMN = 192, ROW = 108;
    let currentTileId = null;
    let storedDialogPassword = '', passwordEdited = false;
    let workspaceState = {enabled:false, assignments:{}};
    const tiles = () => viewerWindows ? globalThis.RelayDisplays.tiles(computers) : computers;
    const connectionId = tile => tile?.connectionId || tile?.id;
    const canShow = tile => !!tile && tile.available !== false && (tileSession(tile)?.ready || sleeping.has(connectionId(tile)) || waitingForWakeWindow.has(connectionId(tile)));
    const tileSession = tile => tile?.available !== false ? sessions.get(connectionId(tile)) : undefined;
    const selectedTile = () => tiles().find(tile => tile.id === currentTileId) || tiles().find(tile => connectionId(tile) === current?.id);
    const selectedScreen = () => current?.screens?.find(screen => screen.id === selectedTile()?.screenId);
    function placeTile(tile, x, y) {
      if (viewerWindows) globalThis.RelayDisplays.place(computers, tile, x, y);
      else { tile.x = x; tile.y = y; }
    }
    function isDiscovered(computer) {
      return computer?.discovered === true || /\._(?:rfb|rdp)\._tcp\.local$/i.test(computer?.id || '');
    }
    function androidService(computer) {
      return /^Android_[a-z0-9]+\.local\.?$/i.test(computer?.hostname || '');
    }
    function connectionTitle(computer) {
      const screen = computer === current ? selectedScreen() : null;
      return 'Connect to ' + (computer.sshHost || androidService(computer) ? computer.name : isDiscovered(computer) ? computer.hostname || computer.host : computer.host) +
        (screen ? ' · Display ' + screen.number : '');
    }
    function save(replacements, macMoves) { host('remote-save', {computers, replacements, macMoves}); }
    function rememberAddress(computer, hostName, address, connection = false) {
      if (computer.sshHost || !sameHost(computer.host, hostName) || !isAddress(address)) return false;
      const session = sessions.get(computer.id);
      // An open connection's actual destination takes precedence over another
      // interface advertised by the same computer during discovery.
      if (session?.ready && session.address && !connection) return false;
      const changedSession = connection && session && session.address !== address;
      if (connection && !session) return false;
      if (connection) {
        session.address = address;
        if (!session.ready) return changedSession;
      }
      const previous = computer.lastAddress, now = Date.now();
      if (previous?.host === computer.host && previous.address === address && now - previous.time < 30000)
        return !!changedSession;
      computer.lastAddress = {host: computer.host, address, time: now};
      return true;
    }
    function resolvedHost(hostName, address, ttl) {
      if (viewerWindows && computers.some(computer => sameHost(computer.host, hostName)))
        host('remote-discovery-address', {hostName, address, ttl});
      if (ttl === 0) return;
      rememberResolvedHost(hostName, address);
    }
    function rememberResolvedHost(hostName, address) {
      let changed = false;
      for (const computer of computers) {
        if (rememberAddress(computer, hostName, address)) changed = true;
      }
      if (changed) { save(); render(); }
    }
    function requestNeighbor(session) {
      if (!session?.ready || session.computer.sshHost || !isAddress(session.address)) return;
      host('remote-neighbor', {id:session.computer.id, host:session.computer.host, address:session.address});
    }
    function consolidate(working, certificateVerified = false) {
      const identity = globalThis.RelayComputerIdentity;
      const stale = identity.stale(computers, working, id =>
        id === working.id && certificateVerified || sessions.get(id)?.ready === true);
      if (!stale.length) return false;
      identity.preservePreferences(stale[0], working);
      if (working.backend === 'rdp' && !working.username) working.username = stale[0].username;
      for (const previous of stale) {
        // Stop pending retries before forgetting their endpoint, including native
        // viewer owners. The host validates identity before moving saved passwords.
        disconnect(previous.id);
        connectionErrors.delete(previous.id);
        for (const key of previews.keys()) if (key === previous.id || key.startsWith(previous.id + '/display/')) previews.delete(key);
        if (current?.id === previous.id) { current = working; currentTileId = working.id; }
      }
      const removed = new Set(stale.map(item => item.id));
      computers = computers.filter(item => !removed.has(item.id));
      // Different screen counts must not leave transferred display positions
      // overlapping. Preserve old placements first, then find free cells.
      const occupied = new Set(['0,0', ...globalThis.RelayDisplays.tiles(computers.filter(item => item !== working))
        .map(tile => tile.x + ',' + tile.y)]);
      if (working.backend !== 'apple' && working.screenLayout !== false) for (const screen of working.screens || []) {
        if (screen.hidden) continue;
        let cell = [screen.column, screen.row];
        if (occupied.has(cell.join(','))) {
          const cells = [];
          for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) cells.push([x, y]);
          cell = cells.find(value => !occupied.has(value.join(',')));
          if (!cell) { screen.hidden = true; continue; }
          [screen.column, screen.row] = cell;
        }
        occupied.add(cell.join(','));
      }
      save(stale.map(item => ({previous:item.id, working:working.id}))); render();
      return true;
    }
    function connectedIdentity(session) {
      if (!session?.ready) return;
      if (session.address) rememberAddress(session.computer, session.computer.host, session.address, true);
      globalThis.RelayComputerIdentity.connected(session.computer, session.macAddress, session.fingerprint);
      if (!consolidate(session.computer)) save();
      requestNeighbor(session);
      // The first frame can precede the OS neighbor-cache refresh.
      setTimeout(() => { if (sessions.get(session.computer.id) === session) requestNeighbor(session); }, 1500);
    }
    function tileText(card, context) {
      const pixels = context?.getImageData(0, 0, COLUMN, ROW).data;
      const style = getComputedStyle(card);
      const background = style.backgroundColor.match(/\d+/g)?.map(Number) || [27, 44, 57];
      const linear = value => { const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4; };
      const luminance = (r, g, b) => .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
      const hexLight = color => luminance(...[1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16)));
      function choose(preferred, fallbacks, minimum, maximum) {
        const contrast = color => {
          const light = hexLight(color);
          if (light >= minimum && light <= maximum) return 1;
          const nearest = light < minimum ? minimum : maximum;
          return (Math.max(light, nearest) + .05) / (Math.min(light, nearest) + .05);
        };
        const candidates = [preferred, ...fallbacks].filter(color => /^#[0-9a-f]{6}$/i.test(color));
        return candidates.find(color => contrast(color) >= 4.5) ||
          candidates.reduce((best, color) => contrast(color) > contrast(best) ? color : best);
      }
      const bounds = card.getBoundingClientRect();
      const ranges = {};
      for (const label of card.querySelectorAll('.name,.host,.address,.resolution,.tile-footer')) {
        let [minimum, maximum] = card.tileTextRanges?.[label.className] || [luminance(...background), luminance(...background)];
        if (pixels && bounds.height) {
          const area = label.getBoundingClientRect();
          const top = Math.max(0, Math.floor((area.top - bounds.top) * ROW / bounds.height));
          const bottom = Math.min(ROW, Math.ceil((area.bottom - bounds.top) * ROW / bounds.height));
          minimum = 1; maximum = 0;
          for (let y = top; y < bottom; y++) for (let x = 10; x < COLUMN - 10; x += 4) {
            const index = (y * COLUMN + x) * 4;
            const light = luminance(pixels[index], pixels[index + 1], pixels[index + 2]);
            minimum = Math.min(minimum, light); maximum = Math.max(maximum, light);
          }
          if (minimum > maximum) minimum = maximum = luminance(...background);
        }
        ranges[label.className] = [minimum, maximum];
        const role = ['host', 'address', 'resolution'].includes(label.className) ? 'muted' : 'text';
        const foreground = choose(style.getPropertyValue('--theme-' + role).trim(), ['#ffffff', '#000000'], minimum, maximum);
        const link = choose(style.getPropertyValue('--theme-accent').trim(), ['#b9dfff', '#0645ad', '#ffffff', '#000000'], minimum, maximum);
        label.style.setProperty('--tile-text', foreground);
        label.style.setProperty('--tile-link', link);
        label.style.textShadow = hexLight(foreground) < .5 ? '0 1px 1px #ffffff80' : '0 1px 1px #000000b0';
      }
      // Retain only luminance ranges for live theme changes, not another image.
      if (pixels) card.tileTextRanges = ranges;
    }
    window.addEventListener('nicotine-theme', () => {
      for (const card of byId('computer-layout').querySelectorAll('.computer-card')) tileText(card);
    });
    function wallpaperText(card, image) {
      if (!image) { delete card.tileTextRanges; tileText(card); return; }
      const decoded = new Image(); decoded.src = image;
      decoded.decode().then(() => {
        if (!card.isConnected || card.dataset.wallpaper !== image) return;
        const canvas = document.createElement('canvas'); canvas.width = COLUMN; canvas.height = ROW;
        const context = canvas.getContext('2d', {willReadFrequently: true});
        const scale = Math.max(COLUMN / decoded.width, ROW / decoded.height);
        context.drawImage(decoded, (COLUMN - decoded.width * scale) / 2, (ROW - decoded.height * scale) / 2,
          decoded.width * scale, decoded.height * scale);
        const shade = context.createLinearGradient(0, 0, 0, ROW);
        shade.addColorStop(0, '#10202ab0'); shade.addColorStop(1, '#10202ad0');
        context.fillStyle = shade; context.fillRect(0, 0, COLUMN, ROW);
        tileText(card, context);
      }).catch(() => {
        if (card.dataset.wallpaper !== image) return;
        card.style.backgroundImage = '';
        delete card.tileTextRanges;
        tileText(card);
      });
    }
    function tilePreview(card, image) {
      const detailed = globalThis.RelayDiagnostics?.enabled === true;
      const started = detailed ? performance.now() : 0, startedAt = detailed ? Date.now() : 0;
      const decoded = new Image();
      decoded.src = image;
      decoded.decode().then(() => {
        if (!card.isConnected || previews.get(card.dataset.id) !== image) return;
        const decodedAt = detailed ? performance.now() : 0;
        // Keep the previous pixels while decoding. Reusing the same canvas
        // avoids flashing the plain background when a CSS image is replaced.
        let canvas = card.querySelector('.tile-preview');
        if (!canvas) {
          canvas = document.createElement('canvas');
          canvas.className = 'tile-preview';
          canvas.width = COLUMN; canvas.height = ROW;
          canvas.setAttribute('aria-hidden', 'true');
          card.prepend(canvas);
        }
        const context = canvas.getContext('2d', {alpha: false, willReadFrequently: true});
        context.drawImage(decoded, 0, 0, COLUMN, ROW);
        const shade = context.createLinearGradient(0, 0, 0, ROW);
        shade.addColorStop(0, '#10202a80'); shade.addColorStop(1, '#10202ab0');
        context.fillStyle = shade;
        context.fillRect(0, 0, COLUMN, ROW);
        tileText(card, context);
        const painted = detailed ? performance.now() : 0;
        const tile = tiles().find(item => item.id === card.dataset.id);
        if (detailed && tile) host('protocol-log', {id: tile.connectionId || tile.id,
          summary: {event: 'tile-preview-paint-timing', reason: JSON.stringify({startedAt,
            decodeWaitMs: decodedAt - started, paintMs: painted - decodedAt, totalMs: painted - started})}});
      }).catch(() => { /* Leave the last successfully decoded preview visible. */ });
    }
    function updatePreview(id, image) {
      if (!tiles().some(tile => tile.id === id) || previews.get(id) === image) return;
      previews.set(id, image);
      const card = [...byId('computer-layout').querySelectorAll('.computer-card')].find(card => card.dataset.id === id);
      if (card) tilePreview(card, image);
    }
    function updateSize(session, size) {
      session.size = size;
      const previous = session.computer.resolution;
      if (previous?.width === size.width && previous?.height === size.height && previous?.logicalWidth === size.logicalWidth && previous?.logicalHeight === size.logicalHeight) return;
      session.computer.resolution = {width: size.width, height: size.height, logicalWidth: size.logicalWidth, logicalHeight: size.logicalHeight};
      save(); render();
    }
    function encodingMenu(apple, saved) {
      const encoding = byId('remote-encoding');
      encoding.replaceChildren();
      encoding.disabled = false;
      if (byId('remote-mode').value === 'rdp') {
        const choices = rdpSupport.options || [];
        const automatic = {id:'Auto', label:'Auto', available:choices.some(option => option.available),
          description:'Try available paths in this order: ' + choices.map(option => option.label).join(' → ')};
        for (const item of [automatic, ...choices]) {
          const option = document.createElement('option');
          option.value = item.id; option.textContent = item.label; option.disabled = !item.available;
          option.title = item.description + (item.available ? '' : '\n' + (item.unavailableReason || rdpSupport.reason || 'Unavailable'));
          encoding.append(option);
        }
        encoding.value = saved === 'Auto' || choices.some(option => option.id === saved) ? saved : 'Auto';
        encoding.title = encoding.selectedOptions[0].title;
        return;
      }
      const failures = unavailableEncodings.get(current?.id);
      const choices = encodingOptions[apple ? 'apple' : 'vnc'].map(item => {
        const reason = failures?.get(item.id);
        return reason ? {...item, available: false, unavailableReason: reason} : item;
      });
      const automatic = {id: 'Auto', encoding: 'Auto', description: 'Try in order: ' + choices.filter(item => item.available !== false).map(item => item.description).join(' → ')};
      for (const item of [automatic, ...choices]) {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.encoding;
        option.disabled = item.available === false;
        option.title = item.description + (item.unavailableReason ? ' — ' + item.unavailableReason : '');
        encoding.append(option);
      }
      const selected = choices.find(item => item.id === saved) || choices.find(item => item.encoding === saved.split(':')[0]);
      encoding.value = selected?.id || 'Auto';
      encoding.title = encoding.selectedOptions[0]?.title || '';
    }
    function needsUsername() {
      return ['apple', 'rdp'].includes(byId('remote-mode').value) ||
        (current?.credentials?.username === true && current.credentials.host === byId('remote-host').value.trim() && current.credentials.port === Number(byId('remote-port').value));
    }
    function updateConnectionProgress() {
      const id = current?.id, session = sessions.get(id), retry = retries.get(id);
      let text = '';
      if (session?.ready) text = 'Connected';
      else if (session) text = 'Connecting…';
      else if (retry) {
        const seconds = Math.max(0, Math.ceil((retry.due - Date.now()) / 1000));
        text = seconds ? 'Retrying in ' + seconds + (seconds === 1 ? ' second…' : ' seconds…') : 'Retrying…';
      }
      const progress = byId('connection-progress');
      if (progress.textContent !== text) progress.textContent = text;
    }
    function validateCredentials() {
      const id = current?.id, session = sessions.get(id);
      const active = !!session || retries.has(id);
      const button = byId('remote-connect');
      button.textContent = session?.ready ? 'Disconnect' : active ? 'Stop' : 'Connect';
      button.formNoValidate = active;
      const rdpUnavailable = byId('remote-mode').value === 'rdp' && byId('remote-encoding').selectedOptions[0]?.disabled;
      button.disabled = !active && (certificateCheck?.checking || certificateCheck?.untrusted || certificateCheck?.failed || rdpUnavailable || needsUsername() && !byId('remote-account').value.trim());
      byId('remote-account').required = !active && needsUsername();
    }
    function connectionFeedback() {
      updateConnectionProgress();
      const note = byId('remote-credentials-note');
      const detail = certificateCheck?.detail || (connectionEdited ? null : connectionErrors.get(current?.id));
      note.classList.toggle('connection-error', !!detail);
      note.textContent = detail || (certificateCheck?.checking ? 'Checking the RDP server certificate…' : connectionHint());
      byId('remote-accept-key').hidden = !certificateCheck?.untrusted && (connectionEdited || !changedKeys.has(current?.id));
    }
    function connectionMode() {
      const apple = byId('remote-mode').value === 'apple';
      const rdp = byId('remote-mode').value === 'rdp';
      const scale = byId('remote-scale');
      scale.replaceChildren();
      const windowed = connectionWindowed();
      for (const [value, label] of windowed ? [[0,'Local'],[-1,'Fit']] :
        [[0,'Local'],[1,'Native 1×'],[2,'Native 2×'],[-1,'Fit']]) {
        const option = document.createElement('option');
        option.value = value; option.textContent = label; scale.append(option);
      }
      scale.value = windowed ? globalThis.RelaySizing.windowMode(current) === 'local' ? '0' : '-1' :
        !apple && !rdp && selectedScreen() ? selectedScreen().scale ?? current?.displayScales?.vnc ?? 0 :
        current?.displayScales?.[byId('remote-mode').value] ?? 0;
      if (!scale.value) scale.value = '0';
      const factor = byId('local-factor'), backend = byId('remote-mode').value;
      delete factor.dataset.edited;
      factor.replaceChildren(...globalThis.RelaySizing.localFactors.map(value => new Option(value + '×', value)));
      const selected = globalThis.RelaySizing.localFactor({backend,localFactors:current?.localFactors}, devicePixelRatio || 1);
      if (!globalThis.RelaySizing.localFactors.includes(selected)) factor.add(new Option('Auto', ''));
      factor.value = globalThis.RelaySizing.localFactors.includes(selected) ? selected : '';
      factor.disabled = !apple && !rdp || scale.value !== '0';
      scale.title = windowed ? 'Local requests a desktop matching the window, falling back to Fit if unavailable. Fit scales the existing desktop.' :
        'Local requests this display size and enlarges smaller desktops to fit. Native keeps the selected scale when possible. Fit scales up or down.';
      byId('remote-audio-row').hidden = false;
      byId('remote-account-row').hidden = !viewerWindows;
      byId('remote-mode').disabled = !viewerWindows;
      const saved = current?.encodings?.[rdp ? 'rdp' : apple ? 'apple' : 'vnc'] || 'Auto';
      encodingMenu(apple, saved);
      updateDisplayAvailability();
      byId('remote-account').disabled = !viewerWindows;
      byId('remote-account-label').textContent = apple ? 'Mac account' : 'Username';
      byId('remote-password-label').textContent = apple ? 'Mac password' : rdp ? 'Password' : 'VNC password';
      byId('remote-credentials-note').textContent = connectionHint();
    }
    function connectionWindowed() {
      const tile = selectedTile();
      return !!(viewerWindows && tile && !globalThis.RelayDisplays.attached(tiles()).has(tile.id));
    }
    function updateDisplayAvailability() {
      const mode = byId('remote-mode').value;
      const nativeRdp = mode === 'rdp' && selectedRdpPath(byId('remote-encoding').value)?.implementation === 'JavaScript';
      const sound = viewerWindows && (mode === 'apple' || nativeRdp);
      byId('remote-audio').disabled = !sound;
      byId('remote-audio-row').title = sound ? 'Play remote audio through this computer.' : 'Audio playback is unavailable for this connection mode.';
      const local = byId('remote-scale').querySelector('[value="0"]');
      local.disabled = false;
      local.title = connectionWindowed() ? 'Request the window content size; fall back to Fit if the server cannot resize' :
        'Request this display size; fall back to Native if the server cannot resize';
    }
    function saveDisplayChoice(computer) {
      const backend = byId('remote-mode').value, value = Number(byId('remote-scale').value);
      if (byId('local-factor').dataset.edited)
        computer.localFactors = {...computer.localFactors,[backend]:Number(byId('local-factor').value)};
      if (connectionWindowed()) {
        computer.windowDisplayModes = {...computer.windowDisplayModes,[backend]:value === 0 ? 'local' : 'fit'};
      } else {
        const screen = backend === 'vnc' ? selectedScreen() : null;
        if (screen) screen.scale = value;
        else computer.displayScales = {...computer.displayScales,[backend]:value};
      }
    }
    function selectedRdpPath(value = 'Auto') {
      const choices = rdpSupport.options || [];
      return value === 'Auto' ? choices.find(option => option.available) : choices.find(option => option.id === value);
    }
    function connectionHint() {
      const apple = byId('remote-mode').value === 'apple';
      const rdp = byId('remote-mode').value === 'rdp';
      if (rdp) {
        const selected = byId('remote-encoding').selectedOptions[0];
        if (selected?.disabled) return selected.title;
        const native = selectedRdpPath(selected?.value)?.implementation === 'JavaScript';
        return native
          ? 'Native RDP: bitmap, Progressive and supported H.264 graphics; dynamic resolution, text clipboard and PCM audio.'
          : 'Use the remote Windows or Ubuntu account. RDP negotiates its native graphics encoding.';
      }
      return apple
        ? 'Uses your Mac account for Apple High Performance screen sharing. Remembered passwords are stored locally in your user settings.'
        : needsUsername() ? 'Use the username and password configured in the remote VNC server.'
        : 'Legacy VNC needs only a password. Encrypted servers may also request their configured username. Saved passwords are stored locally.';
    }
    // Use greetings already received by discovery. Never switch an edited
    // credential form or reuse a password across authentication methods.
    let modeChosen = false;
    let sharingRequest = 0;
    function cancelGreeting() {
      if (sharingRequest) host('remote-sharing-mode', {cancel:true});
      sharingRequest++;
    }
    function requestGreeting() {
      cancelGreeting();
      const address = byId('remote-host').value.trim();
      const port = Number(byId('remote-port').value);
      if (current?.sshHost || !viewerWindows || !byId('vnc-auth').open || modeChosen || connectingDialog ||
          sessions.has(current?.id) || byId('remote-mode').value !== 'vnc' ||
          !address || !Number.isInteger(port) || port < 1 || port > 65535 || connectionPassword()) return;
      host('remote-sharing-mode', {host:address, port, request:sharingRequest});
    }
    function detectSharingMode(greeting) {
      const mode = byId('remote-mode');
      if (current?.sshHost || !viewerWindows || modeChosen || mode.value === 'rdp' || connectingDialog ||
          byId('remote-account').value || connectionPassword()) return;
      const host = byId('remote-host').value.trim(), port = Number(byId('remote-port').value);
      const known = computers.find(item => item.sshHost === current?.sshHost && item.port === port && sameHost(item.host, host));
      const address = isAddress(host) ? host : known?.address;
      const apple = greeting === 'apple' || serviceReplies.has('apple:' + port + '@' + address);
      const backend = apple || known?.backend === 'apple' ? 'apple' : 'vnc';
      if (backend === mode.value) return;
      mode.value = backend;
      resetDialogPassword(); passwordEdited = true;
      connectionMode(); connectionFeedback(); validateCredentials();
    }
    function openConnection(computer = null) {
      connectingDialog = null; manualConnection = null; connectionEdited = false;
      modeChosen = !!computer && (!computer.discovered || computer.manualAddress || computer.username ||
        computer.credentials || computer.serverKey || computer.screens?.length || Object.keys(computer.encodings || {}).length);
      currentTileId = computer?.id || null;
      if (computer?.connectionId) computer = computers.find(item => item.id === computer.connectionId);
      current = computer;
      byId('remote-name').value = computer?.name || '';
      byId('remote-name-row').hidden = isDiscovered(computer);
      byId('remote-host').readOnly = !!computer?.sshHost;
      byId('remote-port').readOnly = !!computer?.sshHost;
      byId('remote-host').value = computer?.host || '';
      byId('remote-port').value = computer?.port || 5900;
      byId('remote-mode').value = computer?.protocol === 'rdp' ? 'rdp' : computer?.backend || 'vnc';
      byId('remote-account').value = computer?.username || '';
      byId('remote-audio').checked = computer?.audio !== false;
      connectionMode();
      resetDialogPassword(); passwordEdited = false;
      byId('remember-password').checked = true;
      if (computer) host('remote-password-read', {id: computer.id});
      byId('vnc-password-title').textContent = computer ? connectionTitle(computer) : 'Add computer';
      validateCredentials();
      byId('remote-remove').disabled = !computer;
      byId('remote-view').disabled = !canShow(selectedTile());
      byId('connection-status').textContent = computer?.protocol === 'rdp' && !rdpSupport.available && !rdpSupport.javascript ? rdpSupport.reason
        : computer?.discovery?.complete && !computer.discovery.sharing.length
          ? 'This computer is visible on the network, but no remote sharing is advertised. Enable sharing there, or configure an address and port here.' : '';
      connectionFeedback();
      byId('vnc-auth').showModal();
      detectSharingMode();
      if (computer) requestGreeting();
      refreshRdpSupport();
      checkRdpCertificate(0);
      byId(computer ? 'vnc-password' : 'remote-host').focus();
    }
    function openLocalSummary() {
      const displayTiles = tiles();
      const lines = [];
      if (workspaceState.enabled) {
        byId('local-summary-mode').textContent = 'Relay workspaces';
        const assignments = {local:1, ...workspaceState.assignments};
        for (const [id, number] of Object.entries(assignments).sort((a, b) => a[1] - b[1])) {
          const name = id === 'local' ? 'Local computer' : displayTiles.find(tile => tile.id === id)?.name || 'Unavailable display';
          lines.push(`Workspace ${number}: ${name}`);
        }
      } else {
        byId('local-summary-mode').textContent = armed ? 'Screen edges' : 'Screen edges — switching is off';
        for (const [edge, label] of [['top','Top'], ['right','Right'], ['bottom','Bottom'], ['left','Left']]) {
          const target = neighbor(displayTiles, local, edge);
          lines.push(`${label}: ${target ? target.name + (tileSession(target)?.ready ? '' : ' (not connected)') : 'No remote assigned'}`);
        }
      }
      byId('local-summary-items').replaceChildren(...lines.map(text => {
        const item = document.createElement('li'); item.textContent = text; return item;
      }));
      byId('local-summary').showModal();
    }
    // Discovery runs every 30 seconds. Allow one missed scan, and never
    // restore reachability from saved names, addresses or service records.
    const serviceReplies = new Map();
    function updatePortIndicator(card, computer, session) {
      const id = connectionId(computer);
      const address = isAddress(computer.host) ? computer.host :
        sameHost(computer.lastAddress?.host, computer.host) ? computer.lastAddress.address : computer.address;
      const endpoint = computer.protocol + ':' + computer.port;
      const active = computer.id !== 'local' && computer.available !== false &&
        (session?.ready || !computer.sshHost && serviceReplies.has(endpoint + '@' + address) || serviceReplies.has(endpoint + '#' + id));
      const name = card.querySelector('.name');
      card.dataset.portActive = String(!!active);
      name.title = active ? computer.protocol.toUpperCase() + ' responded on port ' + computer.port : '';
      card.setAttribute('aria-label', [computer.name, name.title, 'column ' + computer.x, 'row ' + computer.y].filter(Boolean).join(', '));
    }
    function recordServiceReply(key) {
      clearTimeout(serviceReplies.get(key));
      serviceReplies.set(key, setTimeout(() => {
        serviceReplies.delete(key);
        refreshPortIndicators();
      }, 65000));
    }
    function refreshPortIndicators() {
      const display = tiles();
      for (const card of byId('computer-layout').querySelectorAll('.computer-card')) {
        const computer = display.find(tile => tile.id === card.dataset.id);
        if (computer) updatePortIndicator(card, computer, tileSession(computer));
      }
    }
    function render(focusId = null) {
      if (restoring) return;
      byId('layout-loading')?.remove();
      if (current) {
        byId('vnc-password-title').textContent = connectionTitle(current);
        byId('remote-view').disabled = !canShow(selectedTile());
        validateCredentials();
        connectionFeedback();
      }
      const displayTiles = tiles();
      const edges = armed && !workspaceState.enabled ? Object.keys(directions).filter(edge => canShow(neighbor(displayTiles, local, edge))) : [];
      const targets = Object.fromEntries(edges.map(edge => [edge, neighbor(displayTiles, local, edge).id]));
      const signature = JSON.stringify(targets);
      if (!active && signature !== armedTargets) {
        armedTargets = signature;
        host('remote-arm', {edges, targets});
      }
      const board = byId('computer-layout');
      const viewport = byId('computer-layout-viewport');
      const positions = [local, ...displayTiles];
      const attachedTiles = globalThis.RelayDisplays.attached(positions);
      const signatureLayout = JSON.stringify([viewport.clientWidth, viewport.clientHeight,
        ...positions.map(computer => [computer.id, computer.x, computer.y]).sort((a, b) => a[0].localeCompare(b[0]))]);
      const adjustLayout = !layoutDragging && viewport.clientWidth && viewport.clientHeight && signatureLayout !== layoutSignature;
      let centerX = 0, centerY = 0;
      if (adjustLayout) {
        const minX = Math.min(-1, ...positions.map(computer => computer.x));
        const maxX = Math.max(1, ...positions.map(computer => computer.x));
        const minY = Math.min(-1, ...positions.map(computer => computer.y));
        const maxY = Math.max(1, ...positions.map(computer => computer.y));
        // Fit the arrangement plus room to drag into adjacent slots. Grow tiles
        // with the viewport as well as shrinking them for larger arrangements.
        // At least a quarter of an empty cell stays visible on each side.
        // Preserve the screen aspect ratio and use the limiting viewport axis.
        layoutScale = Math.min(
          viewport.clientWidth / ((maxX - minX + 1.5) * COLUMN),
          viewport.clientHeight / ((maxY - minY + 1.5) * ROW),
          Math.max(1, viewport.clientWidth - 64) / ((maxX - minX + 1) * COLUMN),
          Math.max(1, viewport.clientHeight - 64) / ((maxY - minY + 1) * ROW));
        board.style.width = Math.max(viewport.clientWidth,
          (2 * Math.max(Math.abs(minX), Math.abs(maxX)) + 3) * COLUMN * layoutScale) + 'px';
        board.style.height = Math.max(viewport.clientHeight,
          (2 * Math.max(Math.abs(minY), Math.abs(maxY)) + 3) * ROW * layoutScale) + 'px';
        centerX = (minX + maxX) / 2 * COLUMN * layoutScale;
        centerY = (minY + maxY) / 2 * ROW * layoutScale;
        layoutSignature = signatureLayout;
      }
      const columnWidth = COLUMN * layoutScale, rowHeight = ROW * layoutScale;
      // Repeated CSS background tiles can round each cell to a device pixel,
      // accumulating drift against fractionally positioned screen tiles.
      // Inline SVG paints with the tiles, without asynchronous image decoding.
      const bounds = board.getBoundingClientRect();
      const gridColor = getComputedStyle(board).getPropertyValue('--line').trim() || '#334b5c';
      const gridSignature = JSON.stringify([bounds.width, bounds.height, columnWidth, rowHeight, gridColor]);
      if (gridSignature !== board.dataset.gridSignature && columnWidth > 0 && rowHeight > 0) {
        const lines = [];
        const first = (extent, cell) => ((extent - cell) / 2 % cell + cell) % cell;
        for (let x = first(bounds.width, columnWidth); x < bounds.width; x += columnWidth)
          lines.push(`M${x},0V${bounds.height}`);
        for (let y = first(bounds.height, rowHeight); y < bounds.height; y += rowHeight)
          lines.push(`M0,${y}H${bounds.width}`);
        let svg = board.querySelector('.layout-grid');
        if (!svg) {
          svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.classList.add('layout-grid');
          svg.setAttribute('aria-hidden', 'true');
          svg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
          board.prepend(svg);
        }
        svg.setAttribute('viewBox', `0 0 ${bounds.width} ${bounds.height}`);
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', lines.join(''));
        path.setAttribute('stroke', gridColor);
        path.setAttribute('stroke-width', '1');
        path.setAttribute('fill', 'none');
        svg.replaceChildren(path);
        board.style.backgroundImage = 'none';
        board.dataset.gridSignature = gridSignature;
      }
      const present = new Set(positions.map(computer => computer.id));
      for (const card of board.querySelectorAll('.computer-card')) if (!present.has(card.dataset.id)) card.remove();
      for (const computer of positions) {
        const id = connectionId(computer);
        const session = tileSession(computer);
        let card = [...board.querySelectorAll('.computer-card')].find(card => card.dataset.id === computer.id);
        if (!card) {
          card = document.createElement('div'); card.tabIndex = 0;
          card.className = 'computer-card'; card.dataset.id = computer.id;
          for (const [tag, name] of [['strong', 'name'], ['span', 'host'], ['span', 'address'], ['span', 'resolution'], ['div', 'tile-footer']]) {
            const element = document.createElement(tag); element.className = name; card.append(element);
          }
          const protocol = document.createElement('span'), link = document.createElement('span');
          link.className = 'connection-status';
          card.querySelector('.tile-footer').append(protocol, link);
          board.append(card);
          tileText(card);
          if (previews.has(computer.id)) tilePreview(card, previews.get(computer.id));
        }
        card.style.left = `calc(50% + ${computer.x * columnWidth}px)`;
        card.style.top = `calc(50% + ${computer.y * rowHeight}px)`;
        card.style.transform = `translate(-50%, -50%) scale(${layoutScale})`;
        card.querySelector('.name').textContent = computer.name;
        const hostname = androidService(computer) ? '' : computer.hostname || (isAddress(computer.host) ? '' : computer.host);
        card.querySelector('.host').textContent = hostname === computer.name ? '' : hostname || '';
        const cached = sameHost(computer.lastAddress?.host, computer.host) ? computer.lastAddress : null;
        const liveAddress = session?.address;
        const address = card.querySelector('.address');
        address.textContent = liveAddress || (isAddress(computer.host) ? computer.host : cached?.address) ||
          (computer.id === 'local' ? 'Local desktop' : 'IP unknown');
        address.title = liveAddress ? 'IP used for this connection' : cached
          ? 'Last resolved ' + new Date(cached.time).toLocaleString() : '';
        const resolution = computer.connectionId ? computer.resolution : session?.size || computer.resolution;
        const reduction = computer.id === 'local' ? 1 : displayScale(computer, resolution);
        const scale = reduction > 1 ? ` (${Number(reduction.toFixed(2))}×)` : '';
        const dimensions = card.querySelector('.resolution');
        dimensions.textContent = resolution
          ? `${Math.round(resolution.width / reduction)} × ${Math.round(resolution.height / reduction)}${scale}` : 'Resolution unknown';
        dimensions.title = resolution ? `${resolution.width} × ${resolution.height} transmitted pixels` : '';
        updatePortIndicator(card, computer, session);
        const footer = card.querySelector('.tile-footer'), link = footer.querySelector('.connection-status');
        const rdpPath = selectedRdpPath(computer.encodings?.rdp);
        const rdpImplementation = session?.rdpImplementation || (rdpPath?.available ? rdpPath.implementation : 'Unavailable');
        const rdpLabel = rdpImplementation === 'JavaScript' ? 'RDP · Native RDP' : 'RDP · ' + rdpImplementation;
        const rdpDescription = (rdpPath?.description || (rdpImplementation === 'JavaScript'
          ? 'Native RDP: bitmap, Progressive and supported H.264 graphics; dynamic resolution, text clipboard and PCM audio'
          : rdpImplementation === 'FreeRDP' ? 'FreeRDP: native graphics, TLS and account authentication'
          : rdpSupport.reason || 'RDP is unavailable')) +
          (session?.viewerBackend ? '\nViewer: ' + session.viewerBackend : '') +
          (rdpImplementation === 'JavaScript' && session?.encoding === 'H.264'
            ? '\nH.264' + (session.implementation ? ': ' + session.implementation : '') : '');
        card.title = computer.backend === 'rdp' ? rdpDescription : '';
        const protocol = computer.id === 'local' ? 'Local' : computer.backend === 'apple' ? 'Apple' : computer.protocol.toUpperCase();
        const noSharing = !session && computer.discovery?.complete && !computer.discovery.sharing.length;
        footer.querySelector('span').textContent = computer.id === 'local' ? 'Local'
          : noSharing || computer.protocol === 'none' ? 'No sharing'
          : computer.backend === 'rdp' ? rdpLabel
          : protocol + (session?.encoding ? ' · ' + session.encoding : '');
        const implementation = encodingOptions[computer.backend === 'apple' ? 'apple' : 'vnc']
          .find(item => item.encoding === session?.encoding)?.description;
        footer.querySelector('span').title = noSharing || computer.protocol === 'none'
          ? 'No VNC or RDP service advertised. Last seen ' + new Date(computer.discovery?.seenAt || Date.now()).toLocaleString()
          : computer.backend === 'rdp' ? rdpDescription : session?.implementation || implementation || '';
        if (computer.backend !== 'rdp' && session?.viewerBackend)
          footer.querySelector('span').title += '\nViewer: ' + session.viewerBackend;
        if (computer.security && computer.backend !== 'rdp' && !noSharing) footer.querySelector('span').title += (footer.querySelector('span').title ? ' · ' : '') + computer.security + ' encrypted connection';
        footer.querySelector('span').style.fontStyle = session && (session.protocolPending || !session.ready) ? 'italic' : '';
        link.textContent = computer.available === false ? 'Unavailable' : session?.ready || session?.loading ? 'Connected'
          : sleeping.has(id) ? 'Sleep' : retries.has(id) ? 'Retrying' : sessions.has(id) ? 'Connecting' : connectionErrors.has(id) ? 'Failed' : 'Connect';
        link.classList.toggle('connection-error', link.textContent === 'Failed');
        link.title = computer.available === false ? 'This display is not currently offered by the server.' : connectionErrors.get(id) || '';
        link.hidden = computer.id === 'local';
        let tileEdges = card.querySelector('.tile-edges');
        if (!tileEdges) { tileEdges = document.createElement('div'); tileEdges.className = 'tile-edges'; card.append(tileEdges); }
        tileEdges.replaceChildren();
        let workspaceNumber = card.querySelector('.workspace-number');
        const number = workspaceState.enabled && workspaceState.assignments[computer.id];
        if (number) {
          if (!workspaceNumber) { workspaceNumber = document.createElement('span'); workspaceNumber.className = 'workspace-number'; card.append(workspaceNumber); }
          workspaceNumber.textContent = String(number);
          workspaceNumber.classList.toggle('ready', computer.id === 'local' || !!session?.ready);
          workspaceNumber.title = 'Workspace ' + number;
        } else workspaceNumber?.remove();
        if (!workspaceState.enabled && attachedTiles.has(computer.id) && (computer.id === 'local' || canShow(computer))) {
          for (const edge of Object.keys(directions)) {
            const next = neighbor(positions, computer, edge);
            if (!next || next.id !== 'local' && !canShow(next)) continue;
            const strip = document.createElement('span'); strip.className = edge;
            strip.classList.toggle('sleeping', [computer,next].some(tile => sleeping.has(connectionId(tile)) || waitingForWakeWindow.has(connectionId(tile))));
            tileEdges.append(strip);
          }
        }
        if (computer.id === 'local') {
          card.onclick = openLocalSummary;
          card.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault(); openLocalSummary();
            }
          };
        } else {
          card.onpointerdown = event => {
            if (event.button !== 0) return;
            event.preventDefault();
            document.body.classList.add('layout-dragging');
            const start = {x: event.clientX, y: event.clientY, column: computer.x, row: computer.y, scrollX: viewport.scrollLeft, scrollY: viewport.scrollTop};
            layoutDragging = true;
            let destination = {x: computer.x, y: computer.y}, valid = true, moved = false;
            const zone = document.createElement('div'); zone.className = 'drop-zone';
            zone.style.transform = `translate(-50%, -50%) scale(${layoutScale})`;
            zone.style.left = card.style.left; zone.style.top = card.style.top; board.prepend(zone);
            card.classList.add('dragging'); card.setPointerCapture(event.pointerId);
            card.onpointermove = move => {
              if (Math.hypot(move.clientX - start.x, move.clientY - start.y) >= 5) moved = true;
              if (!moved) return;
              if (viewport) {
                const bounds = viewport.getBoundingClientRect();
                if (move.clientX > bounds.right - 32) viewport.scrollLeft += 12;
                else if (move.clientX < bounds.left + 32) viewport.scrollLeft -= 12;
                if (move.clientY > bounds.bottom - 32) viewport.scrollTop += 12;
                else if (move.clientY < bounds.top + 32) viewport.scrollTop -= 12;
              }
              const dx = move.clientX - start.x + viewport.scrollLeft - start.scrollX;
              const dy = move.clientY - start.y + viewport.scrollTop - start.scrollY;
              card.style.left = `calc(50% + ${start.column * columnWidth + dx}px)`;
              card.style.top = `calc(50% + ${start.row * rowHeight + dy}px)`;
              destination = {x: Math.max(-globalThis.RelayDisplays.positionLimit, Math.min(globalThis.RelayDisplays.positionLimit, start.column + Math.round(dx / columnWidth))), y: Math.max(-globalThis.RelayDisplays.positionLimit, Math.min(globalThis.RelayDisplays.positionLimit, start.row + Math.round(dy / rowHeight)))};
              valid = destination.x !== local.x || destination.y !== local.y;
              zone.style.left = `calc(50% + ${destination.x * columnWidth}px)`;
              zone.style.top = `calc(50% + ${destination.y * rowHeight}px)`;
              zone.classList.toggle('blocked', !valid);
            };
            const finish = cancelled => {
              layoutDragging = false;
              layoutSignature = '';
              document.body.classList.remove('layout-dragging');
              card.onpointermove = null; card.onpointerup = null; card.onpointercancel = null;
              card.onlostpointercapture = null;
              card.classList.remove('dragging'); zone.remove();
              if (card.hasPointerCapture(event.pointerId)) card.releasePointerCapture(event.pointerId);
              if (!cancelled && moved && valid) {
                const occupied = tiles().find(item => item.id !== computer.id && item.x === destination.x && item.y === destination.y);
                if (occupied) placeTile(occupied, start.column, start.row);
                placeTile(computer, destination.x, destination.y); save();
              }
              // A pointer drop must not request keyboard focus on the tile.
              card.blur();
              render();
              if (!cancelled && !moved) openConnection(computer);
            };
            card.onpointerup = () => finish(false); card.onpointercancel = () => finish(true);
            card.onlostpointercapture = () => finish(true);
          };
          card.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault(); openConnection(computer); return;
            }
            const edge = {ArrowRight: 'right', ArrowLeft: 'left', ArrowUp: 'top', ArrowDown: 'bottom'}[event.key];
            if (!edge) return;
            event.preventDefault();
            const [dx, dy] = directions[edge], x = computer.x + dx, y = computer.y + dy;
            if (Math.abs(x) > globalThis.RelayDisplays.positionLimit || Math.abs(y) > globalThis.RelayDisplays.positionLimit || [local, ...tiles()].some(item => item.x === x && item.y === y)) return;
            placeTile(computer, x, y); save(); render(computer.id);
          };
        }
        if (computer.id === focusId) card.focus({preventScroll: true});
      }
      if (adjustLayout) {
        viewport.scrollLeft = (board.offsetWidth - viewport.clientWidth) / 2 + centerX;
        viewport.scrollTop = (board.offsetHeight - viewport.clientHeight) / 2 + centerY;
      }
    }
    new ResizeObserver(() => { if (!layoutDragging) render(); }).observe(byId('computer-layout-viewport'));
    function add(computer, persist = true) {
      if (viewerWindows && computer.discovered && isAddress(computer.address) && !computer.neighborChecked) {
        const token = computer.id + '|' + computer.address;
        const requested = pendingDiscovery.has(token);
        pendingDiscovery.set(token, {computer, persist});
        if (!requested) host('remote-discovery-neighbor', {token, address:computer.address, computer});
        return;
      }
      const identity = globalThis.RelayComputerIdentity;
      // Android NSD assigns a new random hostname whenever the service restarts.
      // Its fresh A record is the usable endpoint; retain the service ID as identity.
      if (androidService(computer) && isAddress(computer.address))
        computer = {...computer, host:computer.address, ...(computer.backend === 'apple' ? {audio:false, encodings:{apple:'H.264'}} : {})};
      if (!computer.id || computer.id.length > 255 || computer.id === 'local' || computer.id === 'discovery') return;
      if (!computer.sshHost && computer.discovered && (sameHost(computer.hostname, local.hostname) || computer.address === local.host)) return;
      const byMac = computer.discovered ? computers.find(item => identity.discoveryMatch(item, computer)) : null;
      const byEndpoint = computer.discovered ? computers.filter(item => identity.discoveryEndpointMatch(item, computer)) : [];
      const existing = computers.find(item => item.id === computer.existingId && !identity.discoveryConflict(item, computer)) || byMac ||
        (byEndpoint.length === 1 ? byEndpoint[0] : null) || computers.find(item => !identity.discoveryConflict(item, computer) &&
        (item.id === computer.id || computer.discovered &&
          (computer.address && (item.address === computer.address || item.lastAddress?.address === computer.address || item.host === computer.address)) &&
          (computer.protocol === 'none' || item.protocol === 'none' || item.protocol === computer.protocol && item.port === computer.port)));
      if (!existing && computer.identity?.macAddress && computers.some(item => item.id === computer.id))
        computer = {...computer, id:'mac:' + computer.identity.macAddress + ':' + computer.protocol + ':' + computer.port};
      if (existing) {
        // A newly configured SSH target can supply a missing account on rediscovery.
        // Preserve accounts the user has already chosen on the tile.
        if (computer.sshHost && existing.sshHost === computer.sshHost && existing.id === computer.id &&
            !existing.username && computer.username && !sessions.has(existing.id))
          existing.username = computer.username;
        const movement = byMac ? identity.moveEndpoint(existing, computer.address) : null;
        const previousSession = movement ? sessions.get(existing.id) : null;
        if (computer.identity?.macAddress)
          existing.identity = {...existing.identity, macAddress:computer.identity.macAddress};
        if (!sessions.has(existing.id) && identity.applyDiscoveryBackend(existing, computer) && androidService(computer)) {
          existing.audio = false; // Android host does not implement audio yet.
          existing.encodings = {...existing.encodings, apple:'H.264'};
        }
        // Service advertisements carry the strongest user-facing names.
        // A later reverse or NetBIOS lookup must not replace them.
        const nameRank = discovery => discovery?.displayName
          ? ({netbios:1, mdns:2}[discovery.nameSource] || 3) : 0;
        if (nameRank(existing.discovery) > nameRank(computer.discovery))
          computer = {...computer, name:existing.name, hostname:existing.hostname,
            discovery:{...computer.discovery, displayName:existing.discovery.displayName,
              nameSource:existing.discovery.nameSource}};
        if (computer.discovery?.source === 'LAN probe' && !computer.discovery?.displayName && computer.hostname === computer.address)
          computer = {...computer,name:existing.name,hostname:existing.hostname || computer.hostname};
        if (computer.discovery) {
          // Address replies can precede service records. Publish absence only
          // after a short scan window; keep the user's chosen endpoint intact.
          if (computer.discovery.complete || !existing.discovery?.complete || computer.discovery.sharing.length)
            existing.discovery = computer.discovery;
          else existing.discovery.seenAt = computer.discovery.seenAt;
        }
        if (androidService(computer) && isAddress(computer.address) &&
            (!existing.manualAddress || /^Android_[a-z0-9]+\.local\.?$/i.test(existing.host))) {
          existing.manualAddress = false;
          if (!sessions.has(existing.id)) existing.host = computer.address;
        }
        if (!existing.manualAddress && computer.protocol !== 'none') {
          // Preserve existing numeric endpoints until a fresh A record arrives;
          // named endpoints keep connecting by name as their IP changes.
          const hostName = (byEndpoint.includes(existing) || existing.id === computer.existingId) ? existing.host :
            isAddress(existing.host) ? computer.address || existing.host : computer.hostname || computer.host;
          if (!sessions.has(existing.id)) Object.assign(existing, {host: hostName, port: computer.port, protocol: computer.protocol});
        }
        const refreshedName = computer.discovery?.displayName ||
          (computer.protocol !== 'none' || existing.protocol === 'none' ? computer.name : null);
        if (isDiscovered(existing) && refreshedName) existing.name = String(refreshedName).slice(0, 100);
        if (computer.hostname) existing.hostname = computer.hostname;
        if (sameHost(existing.host, computer.hostname) || sameHost(existing.host, computer.host) || existing.host === computer.address)
          rememberAddress(existing, existing.host, computer.address);
        if (persist) save(undefined, movement ? [movement] : undefined);
        render();
        if (movement && previousSession && typeof previousSession.password === 'string')
          connect(existing, previousSession.password, true);
        return existing;
      }
      if (computers.length >= 12) return;
      const cells = [[1, 0], [-1, 0], [0, -1], [0, 1], [2, 0], [-2, 0], [0, -2], [0, 2], [1, 1], [-1, -1], [1, -1], [-1, 1]];
      const related = tiles().filter(item => sameHost(item.hostname, computer.hostname));
      const adjacent = related.flatMap(item => [[item.x + 1, item.y], [item.x - 1, item.y], [item.x, item.y + 1], [item.x, item.y - 1]])
        .filter(([x, y]) => Math.abs(x) <= globalThis.RelayDisplays.positionLimit && Math.abs(y) <= globalThis.RelayDisplays.positionLimit && (x || y));
      const cell = [...adjacent, ...cells].find(([x, y]) => !tiles().some(item => item.x === x && item.y === y));
      if (!cell) return;
      const added = {...computer, name: String(computer.name || computer.host).slice(0, 100), x: computer.x ?? cell[0], y: computer.y ?? cell[1]};
      if (viewerWindows && computer.discovered && persist) {
        // A discovery proposal is not visible state. The host resolves it
        // against its saved identities before returning a committed snapshot.
        if (isAddress(computer.address))
          added.lastAddress = {host:added.host,address:computer.address,time:Date.now()};
        host('remote-discovery-add', {computer:added});
        return added;
      }
      computers.push(added);
      rememberAddress(added, added.host, computer.address);
      render(); if (persist) save();
      return added;
    }
    function write(id, bytes) {
      for (let offset = 0; offset < bytes.length; offset += 12000) host('remote-write', {id, data: encode(bytes.subarray(offset, offset + 12000))});
    }
    function scroll(session, dx, dy, mode = 0) {
      session.rfb.wheel(dx, dy, mode);
    }
    function discover(announce = true) {
      // Explicit recovery for a computer whose last display was removed.
      // Background discovery must not undo deliberate display hiding.
      if (announce && globalThis.RelayDisplays.restoreHidden(computers)) { save(); render(); }
      lastDiscovery = Date.now();
      clearTimeout(discoveryTimer);
      discovered = new window.RelayDiscovery(bytes => write('discovery', bytes), computer => add(computer), resolvedHost, {presence: viewerWindows, reply: () => host('network-response')});
      host('remote-discover'); discovered.start();
      // Query saved .local names as well as service advertisements: an address
      // is useful even when Screen Sharing is currently switched off.
      for (const hostname of new Set(computers.filter(item=>!item.sshHost).flatMap(computer => [computer.host, computer.hostname]))) {
        if (typeof hostname !== 'string') continue;
        if (/\.local\.?$/i.test(hostname)) discovered.query(hostname.replace(/\.$/, ''), 1);
      }
      const scan = discovered;
      discoveryTimer = setTimeout(() => scan.report(true), 5000);
      if (announce) error('Discovering computers and remote sharing on the local network…');
    }
    function connect(computer, password, retry = false) {
      if (!['vnc', 'rdp'].includes(computer.protocol)) return;
      retryPasswords.set(computer.id,password);
      connectionErrors.delete(computer.id);
      if (current?.id === computer.id) { connectionMode(); connectionFeedback(); }
      if (!retry) unavailableEncodings.delete(computer.id);
      if (discovered && /\.local\.?$/i.test(computer.host)) discovered.query(computer.host.replace(/\.$/, ''), 1);
      if (retry) clearTimeout(retries.get(computer.id)?.timer);
      else cancelRetry(computer.id);
      const previous = sessions.get(computer.id);
      if (previous) { clearTimeout(previous.timeout); if (active === previous) leave(); previous.preview?.close(); previous.rfb.close(); }
      if (viewerWindows) {
        // Keep credentials only for the lifetime of this connection, so an
        // encoding change can reconnect even when Remember password is off.
        sessions.set(computer.id, {computer, password, ready: false, rfb: {close() {}}});
        host('remote-viewer-create', {id: computer.id, password, retry, manual: !retry && manualConnection === computer.id});
        error('Connecting to ' + computer.name + '…');
        render();
        return;
      }
      const canvas = document.createElement('canvas'); canvas.tabIndex = 0; canvas.className = 'remote-canvas';
      canvas.dataset.computer = computer.id;
      canvas.setAttribute('aria-label', 'Remote desktop of ' + computer.name);
      const session = {computer, password, canvas, ready: false};
      session.rfb = new window.RelayRFB({canvas, password, showSentKeys, encodingPreference: computer.encodings?.vnc, log: summary => {
        host('protocol-log', {id: computer.id, summary});
        if (summary.event === 'rate') error(`${computer.name}: ${transferRates(summary)} · ${(summary.receivedBytes / 1048576).toFixed(1)} MB received`);
        if (['Raw', 'CopyRect', 'Hextile', 'ZRLE', 'Zlib', 'HEVC', 'H.264'].includes(summary.encoding) && session.encoding !== summary.encoding) {
          session.encoding = summary.encoding; render();
        }
      }, send: bytes => write(computer.id, bytes),
        ready: size => {
          clearTimeout(session.timeout);
          cancelRetry(computer.id);
          host('remote-awake-ready', {id:computer.id});
          session.ready = true; updateSize(session, size); connectedIdentity(session); render();
          if (active === session) fit(session);
          error(`${computer.name}: ${size.width} × ${size.height}. Edge switching is ready, or click View.`);
          byId('remote-view').disabled = false;
        },
        error: text => disconnect(computer.id, text)});
      session.rfb.keepAwake = () => keepRemoteAwake;
      session.rfb.keepAwakeMinutes = () => keepAwakeMinutes;
      session.rfb.onUserInput = time => host('remote-user-input', {id:computer.id,time});
      sessions.set(computer.id, session);
      session.preview = window.startRelayPreview(session.rfb, image => {
        updatePreview(computer.id, image);
        host('remote-preview', {id: computer.id, image});
      });
      session.timeout = setTimeout(() => {
        if (!session.ready) disconnect(computer.id, 'The VNC handshake timed out. Check the server’s VNC settings.', true);
      }, 30000);
      render(); byId('remote-view').disabled = true;
      host('remote-open', {id: computer.id, host: computer.host, port: computer.port});
      error('Connecting to ' + computer.name + '…');
      canvas.oncontextmenu = event => event.preventDefault();
      canvas.onpointermove = event => {
        if (!event.isTrusted || !active || session.entering || closing || active !== session) return;
        const bounds = canvas.getBoundingClientRect();
        if (awayFromEdges({x:event.clientX, y:event.clientY}, bounds)) session.edgeReady = true;
        pointer = pointerPosition(event, canvas);
        session.rfb.pointer(pointer.x, pointer.y);
      };
      canvas.onpointerdown = event => {
        event.preventDefault(); canvas.focus(); canvas.setPointerCapture(event.pointerId);
        pointer = pointerPosition(event, canvas);
        session.rfb.pointer(pointer.x, pointer.y, session.rfb.buttons | [1, 2, 4][event.button]);
      };
      canvas.onpointerup = event => {
        pointer = pointerPosition(event, canvas);
        session.rfb.pointer(pointer.x, pointer.y, session.rfb.buttons & ~[1, 2, 4][event.button]);
        if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      };
      canvas.onwheel = event => {
        event.preventDefault(); scroll(session, event.deltaX, event.deltaY, event.deltaMode);
      };
      canvas.onpointerleave = event => {
        if (!event.isTrusted || active !== session || session.entering || closing || session.rfb.buttons) return;
        const rect = canvas.getBoundingClientRect();
        const edge = event.clientX <= rect.left ? 'left' : event.clientX >= rect.right ? 'right' : event.clientY <= rect.top ? 'top' : 'bottom';
        traverse(edge);
      };
    }
    function fit(session) {
      const ratio = window.devicePixelRatio || 1;
      const width = session.size.width / ratio, height = session.size.height / ratio;
      const target = placement(session.entry, width, height, innerWidth, innerHeight, displayScale(session.computer, session.size), displayMode(session.computer));
      session.canvas.style.width = target.width + 'px'; session.canvas.style.height = target.height + 'px';
      session.canvas.style.left = target.x + 'px'; session.canvas.style.top = target.y + 'px';
      session.target = target;
      if (active === session && !session.entering && !closing) clipFrame(session);
      return target;
    }
    function clipFrame(session) {
      const rect = session.canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
      host('remote-clip', {x: Math.round(rect.x * ratio), y: Math.round(rect.y * ratio), width: Math.round(rect.width * ratio), height: Math.round(rect.height * ratio), ratio});
    }
    function clipDuring(session, animation) {
      const tick = () => {
        if (active !== session) return;
        clipFrame(session);
        if (animation.playState === 'running') requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
    function enter(session, edge, tile = session?.computer) {
      if (!session?.ready || active || closing) return;
      if (viewerWindows) { host('remote-show', {id: tile.id, edge}); return; }
      active = session; session.edgeReady = false; session.entering = true; session.entry = edge; pointer = {x: session.size.width / 2, y: session.size.height / 2};
      if (edge === 'right') pointer.x = 10;
      if (edge === 'left') pointer.x = session.size.width - 11;
      if (edge === 'top') pointer.y = session.size.height - 11;
      if (edge === 'bottom') pointer.y = 10;
      document.body.classList.add('remote-active'); byId('remote-overlay').hidden = false;
      document.documentElement.classList.add('remote-active');
      byId('remote-overlay').append(session.canvas);
      host('remote-overlay', {active: true, edge, pointer});
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (active !== session) return;
        try {
          const target = fit(session);
          const animation = session.canvas.animate([{transform: `translate(${target.startX - target.x}px, ${target.startY - target.y}px)`}, {transform: 'translate(0, 0)'}], {duration: 320, easing: 'ease-out'});
          clipDuring(session, animation);
          animation.finished.catch(() => {}).then(() => {
            if (active !== session || closing) return;
            session.entering = false;
            const point = entryPoint(edge, target.width, target.height);
            pointer = {x: point.x * session.size.width / target.width, y: point.y * session.size.height / target.height};
            session.rfb.pointer(pointer.x, pointer.y, session.rfb.buttons, false);
          });
          session.canvas.focus(); session.rfb.pointer(pointer.x, pointer.y, session.rfb.buttons, false);
        } catch (problem) { error(problem.message); leave(); }
      }));
    }
    function leave(next = null, nextEdge = null) {
      if (closing) return;
      if (!active) { host('remote-overlay', {active: false}); return; }
      closing = true;
      const session = active; keyboard.release();
      nativeKeys.clear();
      const target = session.target || {x: 0, y: 0, startX: innerWidth, startY: 0};
      const animation = session.canvas.animate([{transform: 'translate(0, 0)'}, {transform: `translate(${target.startX - target.x}px, ${target.startY - target.y}px)`}], {duration: 250, easing: 'ease-in', fill: 'forwards'});
      clipDuring(session, animation);
      animation.finished.catch(() => {}).then(() => {
        session.canvas.remove();
        animation.cancel();
        if (next?.ready) {
          active = null; closing = false;
          enter(next, nextEdge);
          return;
        }
        // Returning to the local desktop never warps the user's cursor.
        active = null; closing = false;
        document.body.classList.remove('remote-active'); byId('remote-overlay').hidden = true;
        document.documentElement.classList.remove('remote-active');
        host('remote-overlay', {active: false});
        render();
      });
    }
    function traverse(edge) {
      if (!active || !active.edgeReady) return;
      const next = neighbor([local, ...computers], active.computer, edge);
      if (next?.id === 'local') leave();
      else if (next && sessions.get(next.id)?.ready) {
        leave(sessions.get(next.id), edge);
      }
    }
    byId('remote-overlay').onpointerdown = event => {
      if (event.target !== event.currentTarget || event.button !== 0 || !active || active.entering || closing) return;
      event.preventDefault(); leave();
    };
    function cancelRetry(id) {
      clearTimeout(retries.get(id)?.timer);
      retries.delete(id);
    }
    function reconnect(id, text) {
      const computer = computers.find(item => item.id === id);
      if (!computer || sleeping.has(id) || !automaticConnections.has(id) && !retryPasswords.has(id)) return;
      const delay = Math.min((retries.get(id)?.delay || 1000) * 2, 8000);
      cancelRetry(id);
      const timer = setTimeout(() => {
        if (sessions.has(id)) return;
        if (retryPasswords.has(id)) connect(computer,retryPasswords.get(id),true);
        else if (automaticConnections.has(id)) host('remote-password-read', {id, automatic: true});
      }, delay);
      retries.set(id, {timer, delay, due:Date.now() + delay});
      error(`${computer.name}: ${text} Retrying in ${delay / 1000} seconds…`);
    }
    function disconnect(id, text = 'Disconnected', retry = false) {
      if (!retry) { automaticConnections.delete(id); retryPasswords.delete(id); cancelRetry(id); }
      const session = sessions.get(id);
      if (session) {
        session.ready = false;
        clearTimeout(session.timeout);
        if (active === session) leave();
        session.preview?.close(); session.rfb.close(); sessions.delete(id);
      }
      host('remote-close', {id, retry}); error(text);
      if (retry) reconnect(id, text);
      render();
    }
    const keyboard = new window.RelayKeyboard(() => active?.rfb, () => leave());
    for (const type of ['keydown', 'keyup', 'keypress']) document.addEventListener(type, event => {
      if (active && !closing) keyboard.event(event);
    }, true);
    window.addEventListener('blur', () => { keyboard.release(); nativeKeys.clear(); });
    window.addEventListener('resize', () => { if (active && !closing) { try { fit(active); } catch (problem) { error(problem.message); leave(); } } });
    byId('remote-discover').onclick = event => { event.preventDefault(); discover(); };
    byId('remote-new').onclick = event => {
      event.preventDefault();
      byId('menu').hidden = true;
      byId('menu-button').setAttribute('aria-expanded', 'false');
      openConnection();
    };
    const refresh = () => { if (started && Date.now() - lastDiscovery > 5000) discover(false); };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    function saveConnection(requireUsername = true) {
      const name = byId('remote-name').value.trim(), hostName = byId('remote-host').value.trim(), port = Number(byId('remote-port').value);
      const backend = viewerWindows ? byId('remote-mode').value : 'vnc', username = byId('remote-account').value.trim();
      const screen = backend === 'vnc' ? selectedScreen() : null;
      const displayScales = {...current?.displayScales};
      const encodings = {...current?.encodings, [backend]: byId('remote-encoding').value};
      const audio = byId('remote-audio').checked;
      if (!hostName || hostName.length > 253 || /[\s\0]/.test(hostName) || !Number.isInteger(port) || port < 1 || port > 65535) {
        byId('connection-status').textContent = 'Enter a valid IP address or hostname and port.'; return null;
      }
      if (requireUsername && needsUsername() && !username) { byId('connection-status').textContent = backend === 'apple' ? 'Enter your Mac account name.' : backend === 'rdp' ? 'Enter the remote Windows or Ubuntu account name.' : 'Enter the username configured on the VNC server.'; byId('remote-account').focus(); return null; }
      if (current) {
        if (!sameHost(current.host, hostName) || current.port !== port || current.backend !== backend) {
          current.identity = {};
          current.hostname = hostName;
        } else if (current.host !== hostName && sameHost(current.hostname, hostName)) {
          current.hostname = hostName;
        }
        if (current.host !== hostName || current.protocol === 'none') current.manualAddress = true;
        globalThis.RelayComputerIdentity.selectEndpoint(current, hostName, port, backend);
        current.protocol = backend === 'rdp' ? 'rdp' : 'vnc';
        Object.assign(current, {name: isDiscovered(current) ? current.name : name || current.name, username, audio, displayScales, encodings}); save(); render();
      } else {
        current = add({id: 'manual-' + Date.now(), name: name || hostName, hostname: hostName, host: hostName, port, backend, username, audio, displayScales, encodings, protocol: backend === 'rdp' ? 'rdp' : 'vnc', manualAddress: true});
        if (!current) { byId('connection-status').textContent = 'Remove a computer before adding another.'; return null; }
      }
      saveDisplayChoice(current); save();
      return current;
    }
    byId('remote-mode').onchange = () => {
      cancelGreeting();
      modeChosen = true;
      if (current) disconnect(current.id);
      const port = byId('remote-port');
      if (byId('remote-mode').value === 'rdp' && port.value === '5900') port.value = '3389';
      else if (byId('remote-mode').value !== 'rdp' && port.value === '3389') port.value = '5900';
      resetDialogPassword(); passwordEdited = true;
      connectionMode();
      validateCredentials();
      checkRdpCertificate();
    };
    byId('local-factor').onchange = () => {
      if (!current) { byId('local-factor').dataset.edited = 'true'; return; }
      const backend = byId('remote-mode').value;
      current.localFactors = {...current.localFactors,[backend]:Number(byId('local-factor').value)};
      save();
    };
    byId('remote-scale').onchange = () => {
      byId('local-factor').disabled = byId('remote-scale').value !== '0' ||
        !['rdp','apple'].includes(byId('remote-mode').value);
      if (!current) return;
      saveDisplayChoice(current);
      save(); render();
      if (active?.computer.id === current.id && !closing) fit(active);
    };
    byId('remote-encoding').onchange = () => {
      byId('remote-encoding').title = byId('remote-encoding').selectedOptions[0]?.title || '';
      updateDisplayAvailability();
      validateCredentials();
      connectionFeedback();
      if (!current) return;
      const session = sessions.get(current.id), pending = retries.has(current.id);
      current.encodings = {...current.encodings, [byId('remote-mode').value]: byId('remote-encoding').value};
      save(); render();
      if (session) {
        cancelRetry(current.id);
        byId('vnc-auth').close();
        connect(current, session.password);
      } else if (pending) {
        cancelRetry(current.id);
        byId('vnc-auth').close();
        host('remote-password-read', {id: current.id, automatic: true});
      }
    };
    byId('remote-audio').onchange = () => {
      if (!current) return;
      const session = sessions.get(current.id), pending = retries.has(current.id);
      current.audio = byId('remote-audio').checked;
      save();
      if (session) {
        cancelRetry(current.id);
        byId('vnc-auth').close();
        connect(current, session.password);
      } else if (pending) {
        cancelRetry(current.id);
        byId('vnc-auth').close();
        host('remote-password-read', {id: current.id, automatic: true});
      }
    };
    function editConnection() {
      connectionEdited = true;
      byId('connection-status').textContent = '';
      connectionFeedback(); validateCredentials();
    }
    byId('remote-account').oninput = () => { resetDialogPassword(); passwordEdited = true; editConnection(); };
    function resetDialogPassword(saved = '') {
      storedDialogPassword = saved;
      byId('vnc-password').value = '';
      byId('vnc-password').placeholder = saved ? '••••••••' : '';
      setPasswordVisible(false);
    }
    function connectionPassword() { return byId('vnc-password').value || storedDialogPassword; }
    function setPasswordVisible(visible) {
      visible = visible && !!byId('vnc-password').value;
      byId('vnc-password').type = visible ? 'text' : 'password';
      const button = byId('password-visibility');
      button.disabled = !byId('vnc-password').value;
      button.setAttribute('aria-pressed', String(visible));
      button.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
      button.title = visible ? 'Hide password' : 'Show password';
    }
    byId('password-visibility').onclick = () => {
      setPasswordVisible(byId('vnc-password').type === 'password');
    };
    byId('vnc-password').addEventListener('focus', event => event.target.select());
    byId('vnc-password').addEventListener('input', () => {
      storedDialogPassword = ''; passwordEdited = true;
      byId('vnc-password').placeholder = '';
      setPasswordVisible(byId('vnc-password').type === 'text');
      editConnection();
    });
    const hostInput = byId('remote-host');
    hostInput.setAttribute('autocapitalize', 'off');
    hostInput.setAttribute('autocorrect', 'off');
    hostInput.spellcheck = false;
    for (const id of ['remote-host', 'remote-port']) byId(id).addEventListener('input', () => {
      resetDialogPassword(); passwordEdited = true;
      cancelGreeting();
      detectSharingMode(); editConnection(); checkRdpCertificate(); connectionFeedback(); validateCredentials();
    });
    for (const id of ['remote-host', 'remote-port']) byId(id).addEventListener('change', requestGreeting);
    byId('remote-remove').onclick = () => {
      if (!current) return;
      const screen = selectedScreen();
      if (screen) { screen.hidden = true; previews.delete(currentTileId); }
      else { disconnect(current.id); previews.delete(current.id); computers = computers.filter(item => item.id !== current.id); }
      current = null; currentTileId = null; save(); render(); byId('vnc-auth').close();
    };
    byId('vnc-auth-form').onsubmit = event => {
      cancelGreeting();
      event.preventDefault();
      if (current && (sessions.has(current.id) || retries.has(current.id))) {
        connectingDialog = manualConnection = null;
        disconnect(current.id);
        return;
      }
      const password = connectionPassword();
      if (viewerWindows && ['apple', 'rdp'].includes(byId('remote-mode').value) && !password) {
        byId('connection-status').textContent = byId('remote-mode').value === 'rdp' ? 'Enter the remote account password to connect.' : 'Enter your Mac account password to connect.';
        byId('vnc-password').focus();
        return;
      }
      const computer = saveConnection(); if (!computer) return;
      host('remote-password-save', {id: computer.id, password, remember: byId('remember-password').checked});
      if (byId('remember-password').checked) automaticConnections.add(computer.id);
      else automaticConnections.delete(computer.id);
      cancelRetry(computer.id);
      connectionEdited = false;
      connectingDialog = manualConnection = computer.id; connect(computer, password); render();
    };
    byId('remote-accept-key').onclick = event => {
      event.preventDefault();
      if (certificateCheck?.untrusted) {
        const computer = saveConnection(false);
        if (computer) host('remote-accept-key', {id:computer.id,request:certificateCheck.request});
        return;
      }
      if (current && changedKeys.has(current.id)) host('remote-accept-key', {id: current.id});
    };
    byId('vnc-cancel').onclick = () => { byId('vnc-password').value = ''; byId('vnc-auth').close(); };
    byId('vnc-auth').addEventListener('close', () => {
      cancelGreeting();
      clearTimeout(rdpSupportTimer);
      rdpSupportTimer = null;
      checkRdpCertificate();
      connectingDialog = null;
      if (!closingEstablishedDialog) manualConnection = null;
      closingEstablishedDialog = false;
      resetDialogPassword();
    });
    byId('remote-view').onclick = () => {
      if (!current) return;
      byId('vnc-auth').close();
      const tile = selectedTile();
      if (!tile) return;
      const edge = Math.abs(tile.x) >= Math.abs(tile.y) ? tile.x >= 0 ? 'right' : 'left' : tile.y >= 0 ? 'bottom' : 'top';
      if (sleeping.has(connectionId(tile))) host('remote-show', {id:tile.id,edge});
      else enter(tileSession(tile), edge, tile);
    };
    return {
      receive(message) {
        if (typeof message.networkReachable === 'boolean') {
          const indicator = byId('network-indicator');
          if (indicator) {
            indicator.dataset.reachable = String(message.networkReachable);
            indicator.querySelector('.network-dot').textContent = message.networkReachable ? '●' : '○';
            indicator.title = message.networkReachable
              ? 'Network response received during this session'
              : 'No network response observed yet; access is unconfirmed';
          }
        }
        if (message.workspaceState) { workspaceState = message.workspaceState; render(); }
        if (message.remoteAwakeSince) {
          const session = sessions.get(message.remoteAwakeSince.id);
          if (session) session.rfb.awakeSince = message.remoteAwakeSince.time;
        }
        if (message.settings) {
          keepAwakeMinutes = message.settings.keepAwakeMinutes ?? 0;
          keepRemoteAwake = message.settings.keepRemoteAwake === true;
          showSentKeys = message.settings.showSentKeys !== false;
          for (const session of sessions.values()) session.rfb?.setKeyOverlay(showSentKeys);
        }
        if (message.hello) restoring = true;
        if (message.rdpSupport && JSON.stringify(message.rdpSupport) !== JSON.stringify(rdpSupport)) {
          const availableBefore = rdpSupport.available;
          rdpSupport = message.rdpSupport;
          const option = byId('remote-mode').querySelector('[value=rdp]');
          option.disabled = !rdpSupport.available && !rdpSupport.javascript;
          option.title = rdpSupport.available ? 'Native FreeRDP ' + rdpSupport.version : rdpSupport.reason;
          if (byId('vnc-auth').open && byId('remote-mode').value === 'rdp') {
            encodingMenu(false, byId('remote-encoding').value);
            updateDisplayAvailability();
            connectionFeedback(); validateCredentials();
          }
          if (!availableBefore && (rdpSupport.available || rdpSupport.javascript)) checkRdpCertificate(0);
          render();
        }
        if (message.remoteRdpCertificate && certificateCheck?.request === message.remoteRdpCertificate.request) {
          const result = message.remoteRdpCertificate;
          certificateCheck.checking = false;
          // A new address can belong to an already trusted computer. Match the
          // presented certificate before asking for trust or a password again.
          const saved = globalThis.RelayComputerIdentity.rdpFingerprints(current, result.host);
          if (!saved.length && current?.backend === 'rdp' && current.host === result.host && current.port === result.port &&
              globalThis.RelayComputerIdentity.certificateDuplicates(computers, current, result.fingerprint).length === 1) {
            current.identity = {...current.identity, fingerprint:result.fingerprint};
            globalThis.RelayComputerIdentity.rememberRdpKey(current, result);
            if (consolidate(current, true)) {
              byId('remote-account').value = current.username || '';
              host('remote-password-read', {id:current.id});
            }
          }
          const trusted = globalThis.RelayComputerIdentity.rdpFingerprints(current, result.host).includes(result.fingerprint);
          certificateCheck.untrusted = !!result.fingerprint && !trusted;
          certificateCheck.failed = !result.fingerprint;
          certificateCheck.detail = result.detail ? 'RDP certificate check failed: ' + result.detail
            : trusted ? null : saved.length
              ? 'The RDP server certificate has changed. Review it before connecting.'
              : 'This RDP server certificate is not yet trusted. Review it before connecting.';
          byId('remote-accept-key').title = result.fingerprint ? 'SHA-256: ' + result.fingerprint : '';
          connectionFeedback(); validateCredentials();
        }
        if (message.remoteKeyChanged) {
          const id = message.remoteKeyChanged.id;
          if (current?.id === id && current.backend === 'rdp') checkRdpCertificate(0);
          else changedKeys.add(id);
          connectionFeedback();
        }
        if (message.remoteKeyAccepted) {
          const computer = computers.find(item => item.id === message.remoteKeyAccepted.id);
          if (computer && computer.host === message.remoteKeyAccepted.serverKey.host &&
              computer.port === message.remoteKeyAccepted.serverKey.port) {
            if (computer.backend === 'rdp') globalThis.RelayComputerIdentity.rememberRdpKey(computer, message.remoteKeyAccepted.serverKey);
            else computer.serverKey = message.remoteKeyAccepted.serverKey;
            changedKeys.delete(computer.id); connectionErrors.delete(computer.id);
            if (message.remoteKeyAccepted.probe) {
              certificateCheck = null;
              connectionFeedback(); validateCredentials();
              return;
            }
            if (current?.id === computer.id && byId('vnc-auth').open) {
              connectingDialog = manualConnection = computer.id;
              connect(computer, connectionPassword());
            }
          }
        }
        if (message.encodingUnavailable) {
          const {id, choice, reason} = message.encodingUnavailable;
          if (computers.some(computer => computer.id === id)) {
            if (!unavailableEncodings.has(id)) unavailableEncodings.set(id, new Map());
            unavailableEncodings.get(id).set(choice, reason);
            if (byId('vnc-auth').open && current?.id === id)
              encodingMenu(byId('remote-mode').value === 'apple', byId('remote-encoding').value || 'Auto');
          }
        }
        if (message.encodingOptions) {
          encodingOptions = message.encodingOptions;
          if (byId('vnc-auth').open) encodingMenu(byId('remote-mode').value === 'apple', byId('remote-encoding').value || 'Auto');
        }
        if (message.localWallpaper !== undefined) {
          const tile = byId('computer-layout').querySelector('[data-id="local"]');
          if (tile) {
            tile.style.backgroundImage = message.localWallpaper ? `linear-gradient(#10202ab0,#10202ad0),url("${message.localWallpaper}")` : '';
            tile.dataset.wallpaper = message.localWallpaper || '';
            wallpaperText(tile, message.localWallpaper);
          }
        }
        if (message.localComputer) { Object.assign(local, message.localComputer); render(); }
        if (message.remoteCredentials) {
          const computer = computers.find(item => item.id === message.remoteCredentials.id);
          if (computer) {
            computer.credentials = message.remoteCredentials.credentials;
            if (current?.id === computer.id && byId('vnc-auth').open) { connectionMode(); validateCredentials(); }
          }
        }
        if (message.remoteServerKey) {
          const computer = computers.find(item => item.id === message.remoteServerKey.id);
          if (computer && computer.host === message.remoteServerKey.serverKey.host &&
              computer.port === message.remoteServerKey.serverKey.port) {
            const key = message.remoteServerKey.serverKey;
            if (computer.backend === 'rdp') {
              if (!globalThis.RelayComputerIdentity.rdpFingerprints(computer, computer.host).includes(key.fingerprint)) return;
              globalThis.RelayComputerIdentity.rememberRdpKey(computer, key);
              save();
            } else {
              computer.serverKey = key;
              computer.security = message.remoteServerKey.security;
            }
            const session = sessions.get(computer.id);
            if (session) { session.fingerprint = key.fingerprint; connectedIdentity(session); }
            render();
          }
        }
        if (message.discoveryNeighbor) {
          const reply = message.discoveryNeighbor;
          const pending = pendingDiscovery.get(reply.token);
          if (pending && pending.computer.address === reply.address) {
            pendingDiscovery.delete(reply.token);
            const mac = globalThis.RelayComputerIdentity.macAddress(reply.macAddress);
            add({...pending.computer, neighborChecked:true, existingId:reply.existingId,
              identity:mac ? {macAddress:mac} : {}}, pending.persist);
          }
        }
        if (message.remoteIdentity) {
          const value = message.remoteIdentity, session = sessions.get(value.id);
          // Never attach the MAC now using an abandoned IP to a stale tile.
          // Evidence is recorded only for the endpoint of a live handshake.
          if (session?.ready && sameHost(session.computer.host, value.host) && session.address === value.address) {
            const mac = globalThis.RelayComputerIdentity.macAddress(value.macAddress);
            if (mac) {
              const changed = session.computer.identity?.macAddress !== mac;
              session.macAddress = mac;
              if (changed) session.computer.identity = {...session.computer.identity, macAddress:mac};
              if (!consolidate(session.computer) && changed) save();
            }
          }
        }
        if (message.remoteDeviceIdentity) {
          const {id, deviceId, aliases} = message.remoteDeviceIdentity;
          const item = computers.find(computer => computer.id === id);
          if (item) {
            // The host persists these identities before notifying the page.
            // Only a tile merge changes the layout and needs its own save.
            for (const computer of computers) {
              if ((computer === item || aliases?.includes(computer.id)) && computer.identity?.deviceId !== deviceId)
                computer.identity = {...computer.identity, deviceId};
            }
            consolidate(item);
          }
        }
        if (message.resolvedLocalHost) {
          const {name, address} = message.resolvedLocalHost;
          rememberResolvedHost(name, address);
        }
        if (message.remoteAddress) {
          const {id, host: hostName, address} = message.remoteAddress;
          const computer = computers.find(item => item.id === id);
          if (computer && rememberAddress(computer, hostName, address, true)) { save(); render(); requestNeighbor(sessions.get(id)); }
        }
        if (message.localNameProbe) {
          const {hostname, address} = message.localNameProbe;
          localProbe = new window.RelayDiscovery(bytes => write('local-name', bytes), undefined, (name, ip) => {
            if (name.toLowerCase() === hostname.toLowerCase() && ip === address) { local.hostname = hostname; render(); host('remote-close', {id: 'local-name'}); }
          });
          localProbe.query(hostname, 1);
        }
        if (message.remoteNativeResolution) {
          const {id,backend,size} = message.remoteNativeResolution;
          const computer = computers.find(item => item.id === id);
          if (computer) computer.nativeResolutions = {...computer.nativeResolutions,[backend]:size};
        }
        if (message.remoteDisplayMode) {
          const {id,backend,mode,factor} = message.remoteDisplayMode;
          const computer = computers.find(item => item.id === id);
          if (computer) {
            if (factor !== undefined) computer.localFactors = {...computer.localFactors,[backend]:factor};
            computer.windowDisplayModes = {...computer.windowDisplayModes,[backend]:mode};
            if (current?.id === id) connectionMode();
            render();
          }
        }
        if (message.remoteScreens) {
          const computer = computers.find(item => item.id === message.remoteScreens.id);
          if (computer) {
            computer.screens = message.remoteScreens.screens;
            computer.screenLayout = message.remoteScreens.screenLayout;
            render();
          }
        }
        if (message.remoteViewerProgress) {
          const session = sessions.get(message.remoteViewerProgress.id);
          const {encoding, fallback} = message.remoteViewerProgress;
          if (session && !session.protocolPending && ['Raw', 'CopyRect', 'Hextile', 'ZRLE', 'Zlib', 'HEVC', 'H.264'].includes(encoding) &&
              (session.encoding !== encoding || session.fallback !== fallback)) {
            session.encoding = encoding; session.fallback = fallback; render();
          }
          if (session && message.remoteViewerProgress.size) updateSize(session, message.remoteViewerProgress.size);
          if (session && !session.ready) {
            if (!session.loading) { session.loading = true; render(); }
            error(`Loading ${session.computer.name}: ${(message.remoteViewerProgress.bytes / 1048576).toFixed(1)} MB received · ${transferRates(message.remoteViewerProgress)}`);
          } else if (session) error(`${session.computer.name}: ${transferRates(message.remoteViewerProgress)} · ${(message.remoteViewerProgress.bytes / 1048576).toFixed(1)} MB received`);
        }
        if (message.remoteViewerReconnecting) {
          const {id, choice} = message.remoteViewerReconnecting;
          const session = sessions.get(id);
          if (choice) unavailableEncodings.get(id)?.delete(choice);
          if (session) {
            session.ready = false; session.loading = true; session.protocolPending = true;
            error(`${session.computer.name}: ${choice ? 'Retrying preferred decoder' : 'Restoring fallback decoder'}…`);
            render();
          }
        }
        if (message.remoteViewerProtocol) {
          const {id, encoding, implementation, rdpImplementation, viewerBackend, pending} = message.remoteViewerProtocol;
          const session = sessions.get(id);
          if (session && typeof viewerBackend === 'string') { session.viewerBackend = viewerBackend; render(); }
          if (session && ['JavaScript', 'FreeRDP'].includes(rdpImplementation)) {
            session.rdpImplementation = rdpImplementation;
            render();
          }
          if (session && ['Raw', 'CopyRect', 'Hextile', 'ZRLE', 'Zlib', 'HEVC', 'H.264'].includes(encoding)) {
            session.encoding = encoding; session.implementation = implementation; session.protocolPending = pending; render();
          }
        }
        if (!viewerWindows && message.geometry?.width && message.geometry?.height) { local.resolution = {width: message.geometry.width, height: message.geometry.height}; render(); }
        if (message.remoteViewerWindows) viewerWindows = true;
        if (message.remoteViewerEstablished && connectingDialog === message.remoteViewerEstablished.id && current?.id === connectingDialog && byId('vnc-auth').open) {
          closingEstablishedDialog = true;
          byId('vnc-auth').close();
        }
        if (message.remoteViewerReady) {
          const session = sessions.get(message.remoteViewerReady.id);
          cancelRetry(message.remoteViewerReady.id);
          connectionErrors.delete(message.remoteViewerReady.id);
          if (manualConnection === message.remoteViewerReady.id) manualConnection = null;
          if (session) { session.ready = true; updateSize(session, message.remoteViewerReady.size); connectedIdentity(session); render(); error(session.computer.name + ': ' + session.size.width + ' × ' + session.size.height); }
        }
        if (message.sleepingRemotes) {
          waitingForWakeWindow = new Set(message.waitingForWakeWindow);
          sleeping.clear();
          for (const id of message.sleepingRemotes) {
            sleeping.add(id);
            cancelRetry(id);
            sessions.delete(id);
            connectionErrors.delete(id);
          }
          render();
        }
        if (message.wakeRemote) {
          const computer = computers.find(item => item.id === message.wakeRemote.id);
          if (computer) connect(computer, message.wakeRemote.password, message.wakeRemote.retry === true);
        }
        if (message.remoteViewerClosed && sessions.has(message.remoteViewerClosed.id)) disconnect(message.remoteViewerClosed.id);
        if (message.error) {
          error(message.error, true);
          if (active) leave();
        }
        if (!viewerWindows && message.input?.state === 'error' && armed) {
          armed = false;
          if (active) leave();
          render();
          error('Edge switching unavailable: ' + message.input.detail, true);
        }
        if (message.remoteComputers) {
          computers = message.remoteComputers;
          for (const session of sessions.values()) {
            const computer = computers.find(item => item.id === session.computer.id);
            if (computer) session.computer = computer;
          }
          if (current) current = computers.find(item => item.id === current.id) || null;
        }
        if (message.remoteViewerSessions) for (const state of message.remoteViewerSessions) {
          const computer = computers.find(item => item.id === state.id);
          if (!computer) continue;
          const session = {...state, computer, rfb: {close() {}}};
          sessions.set(state.id, session);
          if (session.ready) {
            // The native viewer survived the page reload. Its existing
            // handshake evidence still belongs to this connection.
            session.macAddress = computer.identity?.macAddress;
            session.fingerprint ??= computer.identity?.fingerprint;
            if (!session.macAddress) requestNeighbor(session);
          }
        }
        if (message.remoteComputers) render();
        if (message.remotePreviews) for (const [id, image] of Object.entries(message.remotePreviews)) updatePreview(id, image);
        if (message.remotePreview) updatePreview(message.remotePreview.id, message.remotePreview.image);
        if (message.savedConnections) for (const id of message.savedConnections) {
          automaticConnections.add(id);
          if (!sleeping.has(id) && !sessions.has(id)) host('remote-password-read', {id, automatic: true});
        }
        if (message.savedPassword) {
          const saved = message.savedPassword;
          const computer = computers.find(item => item.id === saved.id);
          if (saved.automatic) {
            if (computer && !sleeping.has(saved.id) && automaticConnections.has(saved.id) && !sessions.has(saved.id)) {
              if (saved.password !== null) connect(computer, saved.password, retries.has(saved.id));
              else disconnect(saved.id, computer.name + ': enter a password to reconnect.');
            }
          } else if (current?.id === saved.id && byId('vnc-auth').open && !passwordEdited && !byId('vnc-password').value &&
              (saved.backend || 'vnc') === byId('remote-mode').value &&
              (!['apple', 'rdp'].includes(saved.backend || 'vnc') || saved.username === byId('remote-account').value.trim())) resetDialogPassword(saved.password || '');
        }
        if (message.remoteActivation) {
          const tile = neighbor(tiles(), local, message.remoteActivation.edge);
          const session = tileSession(tile);
          if (tile && sleeping.has(connectionId(tile))) host('remote-show',{id:tile.id,edge:message.remoteActivation.edge});
          else if (session?.ready) enter(session, message.remoteActivation.edge, tile);
          else host('remote-overlay', {active: false});
        }
        if (message.remoteReleased && active) leave();
        if (message.remoteBoundary && active && !active.entering && !closing) traverse(message.remoteBoundary.edge);
        if (message.remoteMotion && active && !closing) {
          // EIS sends logical pixels; the VNC pointer uses physical pixels.
          const ratio = (window.devicePixelRatio || 1) / (active.target?.scale || 1);
          pointer.x += message.remoteMotion.dx * ratio; pointer.y += message.remoteMotion.dy * ratio;
          if (!active.entering && awayFromEdges(pointer, {left:0, top:0, right:active.size.width, bottom:active.size.height})) active.edgeReady = true;
          if (pointer.x < -8) traverse('left');
          else if (pointer.x >= active.size.width + 8) traverse('right');
          else if (pointer.y < -8) traverse('top');
          else if (pointer.y >= active.size.height + 8) traverse('bottom');
          if (!closing) active.rfb.pointer(pointer.x, pointer.y);
        }
        if (message.remoteKey && active && !closing) {
          const {symbol, down, code} = message.remoteKey;
          if (down) nativeKeys.set(code ?? symbol, symbol);
          active.rfb.key(down ? symbol : nativeKeys.get(code ?? symbol) || symbol, down);
          if (!down) nativeKeys.delete(code ?? symbol);
        }
        if (message.remoteButton && active && !closing) {
          const mask = message.remoteButton.mask;
          active.rfb.pointer(active.rfb.x, active.rfb.y, message.remoteButton.down ? active.rfb.buttons | mask : active.rfb.buttons & ~mask);
        }
        if (message.remoteScroll && active && !closing) {
          scroll(active, message.remoteScroll.dx, message.remoteScroll.dy);
        }
        if (message.sharingGreeting?.request === sharingRequest && byId('vnc-auth').open)
          detectSharingMode(message.sharingGreeting.backend);
        if (message.serviceReply) {
          const {protocol, port, address, owners} = message.serviceReply;
          const endpoint = protocol + ':' + port;
          if (address) recordServiceReply(endpoint + '@' + address);
          if (protocol === 'vnc' && message.serviceReply.backend === 'apple') {
            recordServiceReply('apple:' + port + '@' + address);
            if (byId('vnc-auth').open && byId('remote-mode').value === 'vnc') detectSharingMode();
          }
          for (const id of owners) recordServiceReply(endpoint + '#' + id);
          refreshPortIndicators();
        }
        if (message.discoveredComputer) add(message.discoveredComputer);
        if (message.network) {
          const {id, data, state, detail} = message.network;
          if (id === 'local-name') { if (data) localProbe?.feed(decode(data)); return; }
          if (id === 'discovery' && data) discovered?.feed(decode(data), message.network.peer === true);
          else if (data) sessions.get(id)?.rfb.feedBase64(data);
          if (state === 'error') {
            if (sleeping.has(id)) return;
            const reopen = manualConnection === id;
            const suggestApple = reopen && message.network.appleGreeting && !connectionEdited;
            const attemptedPassword = reopen ? sessions.get(id)?.password : undefined;
            if (id !== 'discovery' && id !== 'local-name') {
              connectionErrors.set(id, detail);
              if (current?.id === id) { connectingDialog = null; connectionEdited = false; connectionFeedback(); }
            }
            if (id === 'discovery') error('Discovery failed: ' + detail, true);
            else if (sessions.has(id) || message.network.retryable === false && retries.has(id)) disconnect(id, detail, message.network.retryable !== false);
            if (reopen) {
              manualConnection = null;
              const computer = computers.find(item => item.id === id);
              if (computer && !byId('vnc-auth').open) {
                openConnection(computer);
                if (typeof attemptedPassword === 'string') resetDialogPassword(attemptedPassword);
              }
              if (suggestApple && computer && current === computer &&
                  byId('remote-mode').value === 'vnc' && !computer.serverKey && !computer.screens?.length) {
                byId('remote-mode').value = 'apple';
                resetDialogPassword(); passwordEdited = true;
                connectionMode(); connectionFeedback(); validateCredentials();
                byId('remote-account').focus();
              }
            }
            render();
          }
        }
        if (message.hello) { restoring = false; render(); started = true; discover(false); }
        else if (message.pollComplete && started) {
          if (byId('vnc-auth').open && retries.has(current?.id)) updateConnectionProgress();
          if (Date.now() - lastDiscovery >= 30000) discover(false);
        }
      }
    };
  };
})();
