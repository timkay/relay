// One page and one RFB parser per remote. Native windows only host this page.
(() => {
  const canvas = document.getElementById('desktop');
  const wakePanel = document.getElementById('wake-panel');
  const encodingOverlay = document.getElementById('encoding-overlay');
  globalThis.RelayOverlayStack.add(encodingOverlay, 1);
  let activeEncodingChoice = null;
  function showCurrentEncoding(summary) {
    if (!summary.encoding || !['first-frame', 'apple-video-first-frame', 'updates', 'rate'].includes(summary.event)) return;
    if (computer?.backend === 'rdp') {
      // Raw is the private pixel bridge, not the negotiated RDP wire codec.
      encodingOverlay.textContent = computer.encodings?.rdp === 'JavaScript' ? 'RDP · Native RDP' : 'RDP · FreeRDP';
      return;
    }
    const implementation = activeEncodingChoice?.encoding === summary.encoding
      ? activeEncodingChoice.description?.split(',')[0] : null;
    encodingOverlay.textContent = summary.encoding + (implementation ? ' · ' + implementation : '');
  }
  const {placement, displayScale, displayMode, pointerPosition, neighbor, awayFromEdges} = window.RelayDesktopGeometry;
  const edges = ['left', 'right', 'top', 'bottom'];
  const edgeDwell = new globalThis.RelayEdgeDwell((event, details) =>
    host('protocol-log', {summary:{event, edge:details.edge, reason:JSON.stringify(details)}}));
  let edgeTimer = 0;
  function cancelEdgeHover() {
    clearTimeout(edgeTimer);
    edgeDwell.cancel();
  }
  const edgePass = document.getElementById('edge-pass');
  let taps = 0, passTimer = 0, reachedEdge = false;
  function resetEdgePass() {
    clearTimeout(passTimer);
    taps = 0;
    reachedEdge = false;
    document.body.classList.remove('passing-edges');
    edgePass.hidden = true;
  }
  function passNextEdge() {
    // Consume one tap per viewer. Extra taps travel as ordinary Shift
    // presses so the next viewer can make the same decision independently.
    cancelEdgeHover();
    taps++;
    document.body.classList.add('passing-edges');
    edgePass.textContent = taps === 1 ? 'Passing through' : 'Passing through × ' + taps;
    edgePass.hidden = false;
    clearTimeout(passTimer);
    if (!reachedEdge) passTimer = setTimeout(resetEdgePass, 3000);
    return taps === 1;
  }
  function resetEdges() {
    cancelEdgeHover();
    resetEdgePass();
  }
  window.addEventListener('blur', resetEdges);
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetEdges(); });
  const host = (action, values = {}) => {
    const text = JSON.stringify({action, ...values});
    if (window.relayWindowHost) window.relayWindowHost.postMessage(text);
    else if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
    else window.chrome?.webview.postMessage(text);
  };
  const wakeReturn = document.getElementById('wake-return');
  const wakeCancel = document.getElementById('wake-cancel');
  wakeCancel.onclick = () => host('wake-cancel');
  document.addEventListener('keydown', event => {
    if (wakePanel.hidden || event.key !== 'Escape') return;
    event.preventDefault(); event.stopImmediatePropagation();
    host('wake-cancel');
  }, true);
  let handshakeTimer, pendingSize, preview, frameReady = false;
  let displayResizeTimer, localDesktopSize, requestedDesktopSize, rdpDisplayAvailable = false;
  let previousEdgeMode, windowPreference, monitorPixels, monitorRatio;
  function setMonitor(display) {
    monitorRatio = display?.scale ?? (devicePixelRatio || 1);
    monitorPixels = {width:Math.round((display?.width || screen.width) * monitorRatio),
      height:Math.round((display?.height || screen.height) * monitorRatio)};
    localDesktopSize = RelaySizing.localResolution(computer, monitorPixels, monitorRatio);
  }
  let windowResizeTimer, windowResizeFailed = false;
  let windowSizingState;
  let windowViewportReady = false;
  let sizingNotice, sizingNoticeTimer;
  function showSizingNotice(reason) {
    clearTimeout(sizingNoticeTimer);
    sizingNotice?.remove();
    if (!reason) return;
    sizingNotice = document.createElement('div');
    sizingNotice.setAttribute('role','status');
    sizingNotice.textContent = reason;
    Object.assign(sizingNotice.style, {padding:'6px 10px', borderRadius:'6px',
      background:'#111d', color:'white', font:'14px/1.4 system-ui'});
    globalThis.RelayOverlayStack.add(sizingNotice,0);
    sizingNoticeTimer = setTimeout(() => sizingNotice.remove(), 4500);
  }
  function reportWindowSizing(matched = false, reason = '') {
    if (!windowed) return;
    const capable = globalThis.RelaySizing.canResize(computer) && pendingSize?.name !== 'Relay Remote' &&
      (computer.backend !== 'rdp' || computer.encodings?.rdp !== 'JavaScript' || rdpDisplayAvailable);
    const mode = globalThis.RelaySizing.windowMode(computer) === 'local' && capable && !windowResizeFailed ? 'local' : 'fit';
    if (mode === 'fit' && globalThis.RelaySizing.windowMode(computer) === 'local' && !reason)
      reason = 'This connection can’t resize the remote desktop. Using Fit.';
    const previous = windowSizingState;
    matched = mode === 'local' && matched;
    if (previous?.mode === mode && previous.matched === matched && previous.reason === reason) return;
    windowSizingState = {mode,matched,reason};
    host('window-display-state', windowSizingState);
  }
  function desktopSizeMatches(size) {
    // Apple codecs round to even dimensions. A one-pixel difference is valid.
    return requestedDesktopSize && size && Math.abs(size.width-requestedDesktopSize.width) <= 1 &&
      Math.abs(size.height-requestedDesktopSize.height) <= 1;
  }
  function acknowledgeDesktopSize(size) {
    if (!windowed || !desktopSizeMatches(size)) return;
    clearTimeout(windowResizeTimer);
    reportWindowSizing(true);
  }
  function requestDesktopSize(size) {
    if (!size || size.width < 64 || size.height < 64) return;
    const maximum = computer.backend === 'rdp' && computer.encodings?.rdp === 'JavaScript' ? 4096 : 8192;
    const minimum = computer.backend === 'rdp' ? 200 : 64;
    const width = Math.min(maximum, Math.max(minimum, Math.round(size.width)));
    const height = Math.min(maximum, Math.max(minimum, Math.round(size.height)));
    if (requestedDesktopSize?.width === width && requestedDesktopSize?.height === height) return;
    requestedDesktopSize = {width,height};
    if (windowed && globalThis.RelaySizing.windowMode(computer) === 'local') {
      clearTimeout(windowResizeTimer);
      if (desktopSizeMatches(pendingSize)) { reportWindowSizing(true); return; }
      reportWindowSizing(false);
      windowResizeTimer = setTimeout(() => {
        if (!windowed || globalThis.RelaySizing.windowMode(computer) !== 'local') return;
        windowResizeFailed = true;
        const reason = 'The remote desktop didn’t change to the requested size. Using Fit.';
        reportWindowSizing(false, reason);
        showSizingNotice(reason);
      }, 5000);
    }
    if (computer.backend === 'apple') rfb.setDesktopSize(width,height);
    else host('viewer-desktop-size', {width,height});
  }
  function resizeRemoteDesktop() {
    clearTimeout(displayResizeTimer);
    if (windowed) {
      if (!windowViewportReady) return;
      const preference = RelaySizing.windowMode(computer) + '/' + RelaySizing.localFactor(computer, devicePixelRatio || 1);
      if (windowPreference !== preference) {
        windowPreference = preference;
        windowResizeFailed = false;
        requestedDesktopSize = null;
        clearTimeout(windowResizeTimer);
      }
      reportWindowSizing(desktopSizeMatches(pendingSize));
      if (windowResizeFailed || pendingSize?.name === 'Relay Remote') return;
    } else {
      windowPreference = undefined;
      windowResizeFailed = false;
      clearTimeout(windowResizeTimer);
    }
    if (!globalThis.RelaySizing.canResize(computer) || !visible || moving || failed || sourceCrop && !windowed) return;
    if (computer.backend === 'rdp' && computer.encodings?.rdp === 'JavaScript' && !rdpDisplayAvailable) return;
    displayResizeTimer = setTimeout(() => {
      if (!visible || moving || failed) return;
      if (windowed) {
        if (globalThis.RelaySizing.windowMode(computer) === 'fit') {
          requestDesktopSize(rfb.nativeDesktopSize);
        } else {
          const ratio = devicePixelRatio || 1;
          requestDesktopSize(RelaySizing.localResolution(computer, {
            width:innerWidth * ratio, height:(innerHeight - (customHeader ? 40 : 0)) * ratio
          }, ratio));
        }
      } else {
        const mode = displayMode(computer);
        if (mode === 'local') requestDesktopSize(localDesktopSize);
        else if (previousEdgeMode === 'local') requestDesktopSize(rfb.nativeDesktopSize);
        previousEdgeMode = mode;
      }
    }, 350);
  }
  let socket, writeFlow, sessionGeneration = 0, failed = false, acknowledged = 0;
  let nativeVisible = true, coveredByRemote = false, lastVideoVisible;
  let computer, computers = [], connected = [], sleeping = [], rfb, visible = false, moving = false, target, entry;
  const keyboard = new window.RelayKeyboard(() => rfb, () => leave('local', entry, true));
  const publishers = new Map(), heldKeys = new Map();
  function needsVideo() {
    // A crop can still be visible when its source desktop is off screen.
    return !coveredByRemote && ((visible && nativeVisible && document.visibilityState !== 'hidden') || publishers.size > 0);
  }
  function updateReception() {
    const videoVisible = mediaState === 'resuming' || mediaState === 'active' && needsVideo();
    rfb?.setUpdateVisible(videoVisible);
    if (rfb && computer?.backend === 'rdp' && lastVideoVisible !== videoVisible) {
      lastVideoVisible = videoVisible;
      host('viewer-video-visible', {visible:videoVisible});
    }
  }
  document.addEventListener('visibilitychange', updateReception);
  let deferredModifiers = [];
  let nativeInputSync = false, pointerSequence = 0, pendingPointers = null;
  let shareClipboard = true;
  const clipboardTransfer = new globalThis.RelayClipboardTransfer();
  const clipboardSender = new globalThis.RelayClipboardTransfer.Sender(part => host('viewer-clipboard', {part}));
  const clipboardOverlay = new globalThis.RelayClipboardOverlay(() => rfb?.overlayBounds);
  let cropInputOwner = null;
  let edgeReady = false, workspaceMode = false, workspaceBindings = null;
  const workspaceKeys = new Set();
  let sourceCrop = null, windowed = false, customHeader = false;
  const selection = new window.RelayCrops.Selection(canvas, () => visible && !moving && !sourceCrop ? screenRegion() : null,
    bounds => {
      host('crop-selection', {active:false});
      const rectangle = canvas.getBoundingClientRect();
      const scale = rectangle.width / canvas.width;
      const position = {x: rectangle.left + bounds.x * scale,
        y: rectangle.top + bounds.y * rectangle.height / canvas.height,
        width: innerWidth, height: innerHeight};
      host('crop-create', {bounds, scale, position});
    }, () => keyboard.release());
  function flushModifiers() {
    for (const event of deferredModifiers) keyboard.native(event);
    deferredModifiers = [];
  }
  function keyInput(event, native = false) {
    if (!sizes.hidden) {
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      if (native ? event.down : event.type === 'keydown') {
        const key = native ? event.symbol : event.key;
        if (key === 'Escape' || key === 0xff1b || key === 'Tab') { closeSizes(); canvas.focus(); }
        else if (key === 'ArrowDown' || key === 0xff54) (document.activeElement.nextElementSibling || sizes.firstElementChild).focus();
        else if (key === 'ArrowUp' || key === 0xff52) (document.activeElement.previousElementSibling || sizes.lastElementChild).focus();
        else if (key === 'Enter' || key === ' ' || key === 0xff0d || key === 32) sizes.querySelector(':focus')?.click();
      }
      return;
    }
    if (!native && event.type === 'keypress') {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    const code = event.code || event.key;
    let value = native ? event.symbol || heldKeys.get(code) || 0 : window.RelayKeyboard.keysym(event);
    // WebKit can retain the physical Caps Lock code after a macOS remap.
    if (!native && keyboard.macUnixRdp && code === 'CapsLock' &&
        (event.key === 'Control' || heldKeys.get(code) === 0xffe3 ||
         (event.ctrlKey && ![...heldKeys.values()].some(k => k === 0xffe3 || k === 0xffe4)))) value = 0xffe3;
    const down = native ? event.down : event.type === 'keydown';
    const shift = value === 0xffe1 || value === 0xffe2;
    if (taps && !shift) resetEdgePass();
    if (down) heldKeys.set(code, value); else heldKeys.delete(code);
    const values = [...heldKeys.values()];
    const has = (left,right) => values.includes(left) || values.includes(right);
    const modifier = (mask, left, right) => {
      // GTK reports the mask before this key changes; Qt reports it after.
      // Apply the current modifier transition explicitly in either case.
      if (value === left || value === right) return has(left, right);
      return Number.isInteger(event.modifiers) ? !!(event.modifiers & mask) : has(left, right);
    };
    const local = native ? {type:down?'keydown':'keyup', key:value===0xff1b?'Escape':'',
      ctrlKey:modifier(4,0xffe3,0xffe4),altKey:modifier(8,0xffe9,0xffea),
      shiftKey:modifier(1,0xffe1,0xffe2),metaKey:modifier(64 | (1 << 26) | (1 << 28),0xffeb,0xffec),
      preventDefault(){},stopImmediatePropagation(){}} : event;
    if (workspaceMode && !sourceCrop) {
      if (workspaceKeys.has(code)) {
        if (!down) workspaceKeys.delete(code);
        event.preventDefault?.(); event.stopImmediatePropagation?.();
        return;
      }
      const digit = native
        ? (value >= 48 && value <= 57 ? String.fromCharCode(value) : '!@#$%^&*()'.includes(String.fromCharCode(value)) ? String(('!@#$%^&*()'.indexOf(String.fromCharCode(value)) + 1) % 10) : '')
        : /^Digit[0-9]$/.test(event.code) ? event.code.slice(5) : '';
      const pageDirection = value === 0xff55 ? -1 : value === 0xff56 ? 1 : 0;
      const arrowDirection = value === 0xff51 ? -1 : value === 0xff53 ? 1 : 0;
      const configured = workspaceBindings?.find(binding => binding.symbol === (value >= 65 && value <= 90 ? value + 32 : value) &&
        binding.ctrlKey === local.ctrlKey && binding.altKey === local.altKey &&
        binding.shiftKey === local.shiftKey && binding.metaKey === local.metaKey);
      const direction = configured?.direction || (!workspaceBindings && !local.shiftKey && (
        local.metaKey && !local.ctrlKey && !local.altKey ? pageDirection :
        local.ctrlKey && local.altKey && !local.metaKey ? arrowDirection : 0));
      const numbered = !workspaceBindings && digit && local.metaKey && !local.shiftKey && !local.ctrlKey && !local.altKey;
      if (down && (numbered || direction || configured?.number)) {
        event.preventDefault?.(); event.stopImmediatePropagation?.();
        for (const held of heldKeys.keys()) workspaceKeys.add(held);
        deferredModifiers = []; keyboard.release();
        host('workspace-shortcut', direction ? {direction} : {number:configured?.number || Number(digit) || 10});
        return;
      }
    }
    if (selection.key(local)) {
      deferredModifiers = [];
      host('crop-selection', {active:!!selection.drag || selection.armed || selection.chord});
      return;
    }
    if (!native) { event.preventDefault(); event.stopImmediatePropagation(); }
    // Defer a modifier until its first ordinary action. A completed Hyper
    // chord is local, so none of its modifier presses reach the remote.
    if ([0xffe1,0xffe2,0xffe3,0xffe4,0xffe9,0xffea,0xffeb,0xffec].includes(value) && down) {
      deferredModifiers.push({code,symbol:value,down,started:performance.now()}); return;
    }
    if (!down && shift && !heldKeys.size && deferredModifiers.length === 1 &&
        deferredModifiers[0].code === code && performance.now() - deferredModifiers[0].started <= 350 &&
        !windowed && !workspaceMode && !sourceCrop && !moving && !rfb?.buttons &&
        wakePanel.hidden && document.querySelector('body > .edge-strip') && passNextEdge()) {
      deferredModifiers = [];
      return;
    }
    flushModifiers();
    if (native) keyboard.native(event); else keyboard.event(event, value);
  }
  const cropMenu = document.getElementById('crop-menu'), cropMenuButton = document.getElementById('crop-menu-button');
  function armCrop() {
    selection.arm(); cropMenu.hidden = true;
    cropMenuButton.setAttribute('aria-expanded', 'false');
    host('crop-selection', {active:true});
  }
  const localButton = document.getElementById('display-local');
  const sizes = document.getElementById('local-sizes');
  let holdTimer, heldLocal = false;
  function closeSizes() {
    clearTimeout(holdTimer);
    sizes.hidden = true;
    localButton.setAttribute('aria-expanded','false');
  }
  function openSizes() {
    if (!windowed || !RelaySizing.canResize(computer)) return;
    keyboard.release();
    const selected = RelaySizing.localFactor(computer, devicePixelRatio || 1);
    for (const button of sizes.children)
      button.setAttribute('aria-checked', String(Number(button.value) === selected));
    sizes.style.right = Math.max(4,innerWidth - localButton.getBoundingClientRect().right) + 'px';
    sizes.hidden = false;
    localButton.setAttribute('aria-expanded','true');
    (sizes.querySelector('[aria-checked=true]') || sizes.firstElementChild).focus();
  }
  for (const factor of RelaySizing.localFactors) {
    const button = document.createElement('button');
    button.setAttribute('role','menuitemradio');
    button.value = factor;
    button.textContent = factor + '×';
    button.onclick = () => {
      closeSizes();
      canvas.focus();
      host('display-mode',{mode:'local',factor});
    };
    sizes.append(button);
  }
  localButton.onpointerdown = event => {
    if (event.button !== 0) return;
    heldLocal = false;
    if (!RelaySizing.canResize(computer)) return;
    localButton.setPointerCapture(event.pointerId);
    holdTimer = setTimeout(() => { heldLocal = true; openSizes(); }, 450);
  };
  localButton.onpointerup = localButton.onlostpointercapture = () => clearTimeout(holdTimer);
  localButton.onpointercancel = closeSizes;
  localButton.oncontextmenu = event => { event.preventDefault(); openSizes(); };
  localButton.onclick = event => {
    if (!heldLocal || !event.detail) {
      closeSizes();
      host('display-mode',{mode:'local'});
    }
    heldLocal = false;
  };
  document.getElementById('display-fit').onclick = () => host('display-mode',{mode:'fit'});
  document.addEventListener('pointerdown', event => {
    if (!sizes.contains(event.target) && !localButton.contains(event.target)) closeSizes();
  }, true);
  window.addEventListener('blur', closeSizes);
  document.getElementById('crop-native-size').onclick = () => host('native-size');
  document.getElementById('window-native-size').onclick = () => host('native-size');
  cropMenuButton.onclick = () => {
    cropMenu.hidden = !cropMenu.hidden;
    cropMenuButton.setAttribute('aria-expanded', String(!cropMenu.hidden));
  };
  document.getElementById('crop-select').onclick = armCrop;
  document.getElementById('crop-top').onclick = () => host('top');
  document.getElementById('crop-startup').onclick = () => host('startup');
  document.getElementById('crop-about').onclick = () => window.nicotineAbout?.show();
  document.getElementById('crop-return').onclick = () => leave('local', entry, true);
  document.getElementById('crop-quit').onclick = () => host('quit');
  for (const button of cropMenu.querySelectorAll('button')) button.addEventListener('click', () => {
    keyboard.release(); cropMenu.hidden = true;
    cropMenuButton.setAttribute('aria-expanded', 'false');
  });
  function cropSettings(settings) {
    if (!settings) return;
    const viewportChanged = windowViewportReady !== (settings.viewportReady === true);
    windowViewportReady = settings.viewportReady === true;
    if (viewportChanged) resizeRemoteDesktop();
    document.getElementById('crop-native-size').disabled = settings.cropNativeSizeDisabled === true;
    document.getElementById('crop-native-size').hidden = !sourceCrop || windowed || settings.nativeSizeInTitlebar;
    document.getElementById('crop-top').disabled = !settings.topSupported;
    for (const key of ['top','startup']) document.getElementById('crop-'+key).setAttribute('aria-checked',String(settings[key]));
    for (const mode of ['local','fit'])
      document.getElementById('display-'+mode).setAttribute('aria-pressed',String(settings.displayMode === mode));
    document.getElementById('display-fit').disabled = settings.fitAvailable === false;
    const resizable = RelaySizing.canResize(computer);
    if (resizable) localButton.setAttribute('aria-haspopup','menu');
    else localButton.removeAttribute('aria-haspopup');
    localButton.title = (resizable ? 'Local · Hold to choose scale' : 'Local') + (settings.displayReason ? '\n' + settings.displayReason : '');
    const nativeSize = document.getElementById('window-native-size');
    nativeSize.hidden = !windowed || !settings.nativeSizeVisible;
    const nativeSizeWrap = document.getElementById('window-native-size-wrap');
    nativeSizeWrap.hidden = nativeSize.hidden;
  }
  for (const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(type, event => {
      // The macOS framework synthesizes pointer moves to paint inactive hover.
      // Only native input may move the remote cursor.
      if (type === 'pointermove' && !event.isTrusted) return;
      if (nativeInputSync && visible && !moving && (pendingPointers || type === 'pointerdown')) {
        event.preventDefault(); event.stopImmediatePropagation();
        if (type === 'pointerdown') { canvas.focus({preventScroll:true}); canvas.setPointerCapture(event.pointerId); }
        const first = !pendingPointers;
        pendingPointers ??= {sequence:++pointerSequence, events:[]};
        const events = pendingPointers.events;
        if (type === 'pointermove' && events.at(-1)?.type === type) events.pop();
        if (events.length >= 64) { pendingPointers=null; leave('local', entry, true); return; }
        events.push(event);
        // Native keys may still be in the host queue when WebView2 delivers a
        // mouse press. Drain them before forwarding the press and its drag.
        if (first) host('viewer-input-sync', {sequence:pendingPointers.sequence});
        return;
      }
      pointerInput(event);
    }, true);
  }
  function pointerInput(event) {
    if (selection.event(event, !nativeInputSync)) {
      host('crop-selection', {active:!!selection.drag || selection.armed});
      return;
    }
    if (event.type === 'pointerdown') pointerDown(event);
    else if (event.type === 'pointermove') pointerMove(event);
    else if (event.type === 'pointerup') pointerUp(event);
    else if (rfb?.buttons) rfb.pointer(rfb.x, rfb.y, 0, false);
  }
  function cropInput(id, bounds, message) {
    if (!rfb || failed) return;
    if (message.release === true) {
      if (cropInputOwner === id) { keyboard.release(); cropInputOwner=null; }
      return;
    }
    if (cropInputOwner !== id) { keyboard.release(); cropInputOwner=id; }
    if (message.key && Number.isInteger(message.key.symbol) && message.key.symbol >= 0 && message.key.symbol <= 0xffffffff &&
        typeof message.key.down === 'boolean') rfb.key(message.key.symbol, message.key.down);
    const point = message.pointer;
    if (point && Number.isInteger(point.x) && Number.isInteger(point.y) && Number.isInteger(point.buttons) &&
        point.x >= bounds.x && point.y >= bounds.y && point.x < bounds.x + bounds.width && point.y < bounds.y + bounds.height &&
        point.buttons >= 0 && point.buttons <= 7) rfb.pointer(point.x, point.y, point.buttons);
    const wheel = message.wheel;
    if (wheel && Number.isFinite(wheel.x) && Number.isFinite(wheel.y) && [0,1,2].includes(wheel.mode)) rfb.wheel(wheel.x,wheel.y,wheel.mode);
  }
  let stripSignature = '';
  let localPointerDot = true, keepRemoteAwake = false, keepAwakeMinutes = 0;
  function updateLocalPointer() {
    document.body.classList.toggle('pointer-in-pixels', localPointerDot && rfb?.pointerInPixels === true);
  }
  let entrySequence = 0;
  let waitingForViewport = null;
  let mediaState = 'active';
  function connectionError(detail, retryable = true) {
    if (failed) return;
    detail = rfb?.authenticationFailure?.(detail) || detail;
    failed = true;
    encodingOverlay.textContent = 'Disconnected';
    pendingPointers = null;
    clearTimeout(handshakeTimer);
    preview?.close();
    for (const publisher of publishers.values()) publisher.close();
    publishers.clear();
    if (computer.backend === 'vnc' && rfb?.appleGreeting && !retryable) {
      detail = 'Apple Screen Sharing detected. Use Apple with your Mac account, or VNC with the separate VNC password.';
      host('viewer-error', {detail, retryable:false, appleGreeting:true});
    } else if (mediaState === 'active') host('viewer-error', {detail, retryable});
    else host('control-resume-failed', {detail});
    rfb?.close(); socket?.close();
    // The owner records the detached window's native state before teardown.
    if (visible && !windowed) host('viewer-hidden');
    cancelEdgeHover();
    visible = false;
  }
  function acknowledge() {
    // Allow a complete compressed rectangle to arrive, then pause transport
    // while its asynchronous decoder runs. Acks count accepted VNC bytes.
    if (failed || socket?.readyState !== WebSocket.OPEN || rfb.state === 'inflating') return;
    const accepted = rfb.acceptedTransportBytes ?? rfb.transportBytes ?? rfb.receivedBytes;
    if (accepted - acknowledged >= 262144 || !rfb.buffer.length) {
      if (accepted === acknowledged) return;
      acknowledged = accepted;
      socket.send(String(acknowledged));
    }
  }
  function fit() {
    const ratio = devicePixelRatio || 1;
    const region = screenRegion();
    if (!region) throw Error('This display is no longer offered by the VNC server.');
    target = sourceCrop ? windowed
      ? placement(null, region.width / ratio, region.height / ratio, innerWidth, innerHeight - (customHeader ? 40 : 0), 1, 'fit')
      : window.RelayCrops.placement(region,innerWidth,innerHeight - (customHeader ? 40 : 0))
      : placement(workspaceMode ? null : entry, region.width / ratio, region.height / ratio, innerWidth, innerHeight,
        displayScale(computer, computer.connectionId ? region : rfb), displayMode(computer));
    if (customHeader) target.y += 40;
    const scale = target.width / region.width;
    rfb.overlayBounds = target;
    clipboardOverlay.position();
    rfb.keyOverlay?.position();
    // Crop the decoder's existing canvas. Its full bounds still map pointer
    // events directly into the combined framebuffer, including the screen offset.
    Object.assign(canvas.style, {left: (target.x - region.x * scale) + 'px', top: (target.y - region.y * scale) + 'px',
      width: rfb.width * scale + 'px', height: rfb.height * scale + 'px',
      clipPath: sourceCrop || computer.connectionId ? `inset(${region.y * scale}px ${(rfb.width - region.x - region.width) * scale}px ${(rfb.height - region.y - region.height) * scale}px ${region.x * scale}px)` : 'none'});
    const rect = canvas.getBoundingClientRect();
    const video = rfb.presentationSource;
    const videoRect = video?.getBoundingClientRect();
    host('protocol-log', {summary: {event: 'viewer-geometry',
      viewportWidth: Math.round(innerWidth * ratio), viewportHeight: Math.round(innerHeight * ratio),
      canvasX: Math.round(rect.x * ratio), canvasY: Math.round(rect.y * ratio),
      canvasWidth: Math.round(rect.width * ratio), canvasHeight: Math.round(rect.height * ratio),
      framebufferWidth: canvas.width, framebufferHeight: canvas.height,
      reason:JSON.stringify({sourceCrop,customHeader,windowed,pixelRatio:ratio,
        video:videoRect ? {x:videoRect.x,y:videoRect.y,width:videoRect.width,height:videoRect.height,
          videoWidth:video.videoWidth,videoHeight:video.videoHeight,
          visibility:video.style.visibility,clipPath:video.style.clipPath} : null})}});
    return target;
  }
  function screenRegion() {
    // A windowed whole-display viewer follows the decoder's current dimensions
    // immediately, before the owner round trip updates its saved bounds.
    if (windowed && !computer.connectionId) return {x:0,y:0,width:rfb.width,height:rfb.height};
    if (sourceCrop) return sourceCrop.x+sourceCrop.width<=rfb.width && sourceCrop.y+sourceCrop.height<=rfb.height ? sourceCrop : null;
    return computer.connectionId ? rfb.screens?.find(screen => screen.id === computer.screenId)
      : {x: 0, y: 0, width: rfb.width, height: rfb.height};
  }
  function visibleBounds() {
    return {left: target.x, top: target.y, right: target.x + target.width, bottom: target.y + target.height,
      width: target.width, height: target.height};
  }
  function pointer(event) {
    const point=pointerPosition(event,canvas);
    const region = sourceCrop && screenRegion();
    if (region) {
      point.x=Math.max(region.x,Math.min(region.x+region.width-1,point.x));
      point.y=Math.max(region.y,Math.min(region.y+region.height-1,point.y));
    }
    return point;
  }
  function clip() {
    const rect = visibleBounds();
    // The strip stays fixed inside the moving native window.
    for (const strip of document.querySelectorAll('body > .edge-strip')) {
      const edge = strip.dataset.edge;
      strip.style.left = (edge === 'right' ? rect.right - 12 : rect.left) + 'px';
      strip.style.top = (edge === 'bottom' ? rect.bottom - 12 : rect.top) + 'px';
      strip.style.width = (edge === 'top' || edge === 'bottom' ? rect.width : 12) + 'px';
      strip.style.height = (edge === 'left' || edge === 'right' ? rect.height : 12) + 'px';
    }
  }
  function bindReturnStrip(strip, edge, bounds, available, returnToPrevious) {
    const activate = explicit => {
      if (!available() || !explicit && !edgeReady) return;
      cancelEdgeHover();
      edgeReady = false;
      returnToPrevious();
    };
    const hover = event => {
      if (!event.isTrusted) return;
      if (event.buttons || !available() || !edgeReady) { cancelEdgeHover(); return; }
      if (edgeDwell.enter(edge, () => activate(false))) {
        clearTimeout(edgeTimer);
        edgeTimer = setTimeout(() => edgeDwell.tick(), globalThis.RelayEdgeDwell.delay);
      }
    };
    strip.onpointerenter = hover;
    // A crossing can arrive before entry settles. Motion inside the strip
    // retries it; an intentional click also works without interior arming.
    strip.onpointermove = hover;
    strip.onpointerleave = event => {
      if (!event.isTrusted) return;
      const rect = bounds();
      edgeDwell.leave(event.clientX - rect.left, event.clientY - rect.top,
        rect.right - rect.left, rect.bottom - rect.top, 12);
    };
    strip.onpointerdown = event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation(); activate(true);
    };
  }
  function strips() {
    const signature = visible && !sourceCrop && !workspaceMode ? edges.map(edge => { const next = neighbor(computers, computer, edge); return next && (next.id === 'local' || connected.includes(next.id)) ? edge + ':' + next.id : ''; }).join(',') : '';
    if (signature === stripSignature) {
      for (const strip of document.querySelectorAll('body > .edge-strip')) strip.classList.toggle('sleeping', sleeping.includes(strip.dataset.target));
      if (visible) clip();
      return;
    }
    cancelEdgeHover();
    edgeReady = false;
    stripSignature = signature;
    document.querySelectorAll('body > .edge-strip').forEach(strip => strip.remove());
    if (!visible || sourceCrop || workspaceMode) return;
    for (const edge of edges) {
      const next = neighbor(computers, computer, edge);
      if (!next || next.id !== 'local' && !connected.includes(next.id)) continue;
      const strip = document.createElement('div');
      strip.className = 'edge-strip ' + edge; strip.dataset.edge = edge; strip.dataset.target = next.id;
      strip.classList.toggle('sleeping', sleeping.includes(next.id));
      strip.setAttribute('aria-label', next.id === 'local' ? 'Return to this computer' : 'Go to ' + next.name);
      bindReturnStrip(strip, edge, visibleBounds,
        () => visible && nativeVisible && !coveredByRemote && !moving && !rfb?.buttons,
        () => {
          host('protocol-log', {summary: {event: 'return-strip', edge}});
          leave(next.id, edge);
        });
      document.body.append(strip);
    }
    clip();
  }
  function show(edge, viewportReady = false, inPlace = false, nativeSlide = false) {
    resetEdges();
    if (!rfb) return;
    // A host show command starts a new presentation even if a previous hide
    // has not reached this page. Native show has already moved us offscreen.
    host('protocol-log', {summary: {event: 'viewer-show', edge}});
    // Hidden VNC viewers retain a periodically refreshed framebuffer. Resume
    // normal incremental updates without another full desktop transfer.
    // Keep the retained desktop drawable while the native window is ordered
    // front. Hiding it here exposes the window background on every entry.
    entry = edge; visible = true; moving = true; edgeReady = false; entrySequence++;
    waitingForViewport = null;
    updateReception();
    keyboard.release(); cropInputOwner=null;
    // The full remote desktop has no local application menu over its picture.
    // Separate, titled crop windows retain their own menu.
    cropMenuButton.hidden = true;
    cropMenu.hidden = true;
    const sequence = entrySequence, deadline = performance.now() + 3000;
    let previousWidth = 0, previousHeight = 0, stableSince = performance.now();
    const begin = () => {
      if (!visible || sourceCrop || sequence !== entrySequence) return;
      // Wait for native resize to settle. WebKit screen dimensions can use a
      // different coordinate space from GTK under desktop display scaling.
      const now = performance.now();
      if (innerWidth !== previousWidth || innerHeight !== previousHeight) {
        previousWidth = innerWidth; previousHeight = innerHeight; stableSince = now;
      }
      if (!viewportReady && now - stableSince < 100 || innerWidth <= 0 || innerHeight <= 0) {
        if (now < deadline) { setTimeout(begin, 20); return; }
        visible = false; moving = false;
        updateReception();
        host('viewer-display-error', {detail: 'The remote window did not finish resizing.',
          viewport:{width:innerWidth,height:innerHeight,stableFor:now-stableSince,elapsed:now-deadline+3000}});
        host('viewer-hidden'); return;
      }
      try {
        fit(); strips();
        canvas.style.visibility = 'visible';
        if (inPlace) window.relayViewerReceive({entered:true, wakeStatus:null});
        else if (!nativeSlide) host('viewer-slide-in');
      } catch (error) { visible = false; moving = false; updateReception(); host('viewer-display-error', {detail: error.message}); host('viewer-hidden'); }
    };
    // Offscreen WebKit windows can suspend animation frames. Native entry
    // must start before the window becomes visible; the timer polls its size.
    if (nativeSlide) {
      // The native entered message fits the final viewport and enables input.
      canvas.style.visibility = 'visible';
      if (innerWidth > 0 && innerHeight > 0) fit();
    } else if (viewportReady) begin();
    else setTimeout(begin, 0);
  }
  function leave(next = 'local', edge = entry, force = false) {
    cancelEdgeHover();
    if (workspaceMode && !sourceCrop) { keyboard.release(); host('workspace-shortcut', {number:1}); return; }
    if (sourceCrop) { keyboard.release(); host('close'); return; }
    if (!visible || moving && !force) return;
    pendingPointers = null;
    deferredModifiers = [];
    heldKeys.clear();
    entrySequence++;
    host('protocol-log', {summary: {event: 'viewer-leave', edge, reason: force ? 'emergency' : next === 'local' ? 'return' : 'onward'}});
    keyboard.release();
    if (next !== 'local') {
      moving = true;
      host('viewer-switch', {next, edge});
      return;
    }
    moving = true;
    host('viewer-slide-out', {force});
  }
  canvas.oncontextmenu = event => event.preventDefault();
  document.addEventListener('pointerdown', event => {
    if (!wakePanel.hidden || !visible || moving || sourceCrop || event.button !== 0) return;
    if (event.target.closest('#crop-menu,#crop-menu-button')) return;
    const bounds = visibleBounds();
    if (event.clientX >= bounds.left && event.clientX < bounds.right &&
        event.clientY >= bounds.top && event.clientY < bounds.bottom) return;
    event.preventDefault(); event.stopPropagation();
    leave();
  }, true);
  // Native window motion must not turn a stationary pointer into a fresh
  // edge crossing. Arm only after real pointer motion inside the fitted image.
  document.addEventListener('pointermove', event => {
    if (!event.isTrusted) return;
    if (!wakePanel.hidden) {
      if (awayFromEdges({x:event.clientX,y:event.clientY}, wakePanel.getBoundingClientRect(), 12)) edgeReady = true;
      return;
    }
    if (!visible || moving || sourceCrop) return;
    const interior = awayFromEdges({x:event.clientX, y:event.clientY}, visibleBounds(), 12);
    if (interior) edgeReady = true;
    if (!taps) return;
    if (!interior) {
      // Keep forwarding through the entire nested dwell, even if the
      // pointer stays parked here after the inner desktop switches.
      reachedEdge = true;
      clearTimeout(passTimer);
    } else if (reachedEdge) resetEdgePass();
  }, true);
  function pointerMove(event) {
    if (!visible || moving) return;
    const point = pointer(event);
    rfb.pointer(point.x, point.y);
  }
  function pointerDown(event) {
    if (!visible || moving) return;
    flushModifiers();
    event.preventDefault(); canvas.focus({preventScroll:true});
    if (!nativeInputSync) canvas.setPointerCapture(event.pointerId);
    const point = pointer(event);
    rfb.pointer(point.x, point.y, rfb.buttons | [1, 2, 4][event.button]);
  }
  function pointerUp(event) {
    if (!rfb) return;
    const point = pointer(event);
    rfb.pointer(point.x, point.y, rfb.buttons & ~[1, 2, 4][event.button]);
    if (!rfb.buttons && canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  }
  canvas.onwheel = event => {
    if (!visible || moving) return;
    event.preventDefault();
    if (selection.drag || selection.armed) return;
    flushModifiers();
    rfb.wheel(event.deltaX, event.deltaY, event.deltaMode);
  };
  for (const type of ['keydown', 'keyup', 'keypress']) document.addEventListener(type, event => {
    if (!visible) return;
    if (event.target === localButton && event.key === 'ArrowDown' && sizes.hidden) {
      event.preventDefault();
      if (type === 'keydown') openSizes();
      return;
    }
    if (event.target.closest?.('#display-mode') && ['Enter',' '].includes(event.key)) return;
    keyInput(event);
  }, true);
  window.addEventListener('blur', () => {
    pendingPointers = null;
    deferredModifiers=[]; heldKeys.clear(); workspaceKeys.clear(); keyboard.release(); selection.cancel();
    selection.chord=false; selection.hyperHeld=false;
    host('crop-selection', {active:false});
  });
  window.addEventListener('resize', () => {
    cancelEdgeHover();
    resizeRemoteDesktop();
    if (sourceCrop) host('crop-viewport',{viewport:{width:innerWidth,height:innerHeight - (customHeader ? 40 : 0),pixelRatio:devicePixelRatio || 1}});
    if (waitingForViewport) waitingForViewport();
    if (visible && !moving) { try { fit(); strips(); } catch (error) { host('viewer-display-error', {detail: error.message}); leave(); } }
  });
  function announceReady(size) {
    if (!size) return;
    clearTimeout(handshakeTimer);
    host('viewer-ready', {size, nativeSize:rfb?.nativeDesktopSize, reduction:displayScale(computer,size),
      screenReductions:Object.fromEntries((size.screens || []).map(screen => [screen.id,displayScale(computer,screen)]))});
    if (visible && !screenRegion()) leave('local', entry, true);
    else if (visible && !moving) { fit(); strips(); }
  }
  window.relayViewerReceive = message => {
    if (message.parkMedia) {
      clearTimeout(handshakeTimer);
      wakePanel.hidden = true;
      mediaState = 'parked';
      frameReady = false;
      if (!rfb?.parkMedia?.()) connectionError('This viewer cannot park Apple media.');
      else rfb.inputBlocked = true;
      return;
    }
    if (message.resumeMedia) {
      if (mediaState === 'resuming') return;
      if (failed || !rfb?.resumeMedia || mediaState !== 'parked') {
        host('control-resume-failed', {detail:'The parked Apple control connection is unavailable.'});
        return;
      }
      mediaState = 'resuming';
      const generation = sessionGeneration;
      const resumeFailed = detail => {
        if (generation === sessionGeneration && mediaState === 'resuming') connectionError(detail);
      };
      handshakeTimer = setTimeout(() => resumeFailed('Apple media resume timed out.'), 15000);
      rfb.resumeMedia().catch(error => resumeFailed(error.message));
      return;
    }
    if (message.sleep) {
      mediaState = 'active';
      ++sessionGeneration;
      failed = true;
      visible = moving = frameReady = workspaceMode = false;
      clearTimeout(handshakeTimer);
      clearTimeout(displayResizeTimer);
      clearTimeout(windowResizeTimer);
      cancelEdgeHover();
      preview?.close();
      for (const publisher of publishers.values()) publisher.close();
      publishers.clear();
      if (socket) {
        socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
        socket.close();
        socket = null;
      }
      writeFlow?.close();
      if (rfb) { rfb.inputBlocked = true; rfb.close(); rfb = null; }
      acknowledged = 0;
      pendingSize = target = waitingForViewport = null;
      pendingPointers = null;
      heldKeys.clear(); deferredModifiers = [];
      canvas.style.visibility = 'hidden';
      if (!message.preserveWake) wakePanel.hidden = true;
      strips();
      return;
    }
    if ('wakePreview' in message) {
      const image = document.getElementById('wake-preview');
      image.hidden = !message.wakePreview;
      if (message.wakePreview) image.src = message.wakePreview;
      else image.removeAttribute('src');
    }
    if ('wakeStatus' in message) {
      if (wakePanel.hidden || message.wakeEntry || message.wakeStatus === null) {
        cancelEdgeHover();
        edgeReady = false;
        const edge = window.RelayDesktopGeometry.opposite[message.wakeEntry];
        wakeReturn.hidden = !edge;
        if (edge) {
          wakeReturn.className = 'edge-strip ' + edge;
          bindReturnStrip(wakeReturn, edge, () => wakePanel.getBoundingClientRect(),
            () => !wakePanel.hidden, () => host('wake-cancel'));
        }
      }
      wakePanel.hidden = message.wakeStatus === null;
      if (rfb) rfb.inputBlocked = !wakePanel.hidden || mediaState !== 'active';
      document.getElementById('wake-status').textContent = message.wakeStatus || '';
      wakePanel.toggleAttribute('data-failed', !!message.wakeFailed);
      if (!wakePanel.hidden && !message.wakeFailed) requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!wakePanel.hidden) host('wake-painted');
      }));
    }
    if (message.checkIdleSleep) rfb?.keepAwakeTick();
    if (message.windowDisplayReset) {
      windowPreference = undefined;
      windowSizingState = null;
      resizeRemoteDesktop();
      showSizingNotice(windowSizingState?.reason);
    }
    if (typeof message.shareClipboard === 'boolean') {
      shareClipboard = message.shareClipboard;
      clipboardOverlay.share(shareClipboard);
      clipboardTransfer.reset();
      clipboardSender.reset();
      rfb?.setClipboardEnabled(shareClipboard);
    }
    if (typeof message.showClipboard === 'boolean') clipboardOverlay.enable(message.showClipboard);
    if (message.clipboardPreview) clipboardOverlay.update(message.clipboardPreview);
    if (message.clipboardAck) clipboardSender.acknowledge(message.clipboardAck);
    const clipboardOffset = message.clipboard?.first ? 0 : clipboardTransfer.length || 0;
    let clipboardAccepted = false;
    if (message.clipboard && shareClipboard) clipboardAccepted = clipboardTransfer.receive(message.clipboard, text => {
      const preview = clipboardOverlay.preview;
      if (!rfb?.connected) {
        clipboardOverlay.failed(preview);
        host('viewer-clipboard-status', {status:'remote not connected'});
        return;
      }
      const transfer = async () => { try {
        const sent = await rfb.sendClipboard(text) !== false;
        host('viewer-clipboard-status', {status:sent ? 'sent to transport' : 'transport refused'});
        if (sent) clipboardOverlay.sent(preview);
        else {
          clipboardOverlay.failed(preview);
          const latin1 = !['apple', 'rdp'].includes(computer?.backend) &&
            typeof text === 'string' && [...text].some(character => character.codePointAt(0) > 255);
          host('viewer-clipboard-error', {reason:latin1 ? 'latin1' : 'refused'});
        }
      } catch (_) { clipboardOverlay.failed(preview); host('viewer-clipboard-error'); } };
      transfer();
    });
    if (clipboardAccepted && message.clipboard?.image) host('viewer-clipboard-ack', {
      id:message.clipboard.id, offset:clipboardOffset + message.clipboard.pixels.length});
    if (message.init) {
      nativeInputSync = message.init.nativeInputSync === true;
      keyboard.rdpOptionLetters = false;
      keyboard.macUnixRdp = false;
    }
    if (typeof message.macUnixRdp === 'boolean' && computer?.backend === 'rdp')
      keyboard.macUnixRdp = message.macUnixRdp;
    if (typeof message.rdpOptionLetters === 'boolean' && computer?.backend === 'rdp')
      keyboard.rdpOptionLetters = message.rdpOptionLetters;
    if (message.displaySize) {
      setMonitor(message.displaySize);
      if (globalThis.RelaySizing.canResize(computer) && !sourceCrop && displayMode(computer) === 'local')
        requestDesktopSize(localDesktopSize);
    }
    if (typeof message.rdpDisplayAvailable === 'boolean') {
      rdpDisplayAvailable = message.rdpDisplayAvailable;
      if (rdpDisplayAvailable) showSizingNotice();
      requestedDesktopSize = null;
      resizeRemoteDesktop();
    }
    if ('sourceCrop' in message) {
      cancelEdgeHover();
      pendingPointers = null;
      keyboard.release(); selection.cancel(); heldKeys.clear(); deferredModifiers=[];
      entrySequence++; moving = false;
      sourceCrop = message.sourceCrop?.bounds || null;
      windowed = !!message.sourceCrop?.windowed;
      if (!windowed) { closeSizes(); showSizingNotice(); }
      windowViewportReady = message.sourceCrop?.settings?.viewportReady === true;
      customHeader = windowed && message.sourceCrop?.customHeader === true;
      document.body.classList.toggle('windowed',windowed);
      document.body.classList.toggle('custom-windowed',customHeader);
      document.getElementById('window-toolbar').hidden = !customHeader;
      document.getElementById('crop-native-size').hidden = true;
      document.getElementById('crop-return').textContent = windowed ? 'Close window' : 'Return to local desktop';
      visible = !!sourceCrop;
      updateReception();
      canvas.style.visibility = sourceCrop ? 'visible' : 'hidden';
      cropMenu.hidden = true; cropMenuButton.hidden = !sourceCrop;
      document.getElementById('crop-top').hidden = !sourceCrop;
      document.getElementById('crop-select').hidden = !!sourceCrop;
      if (!sourceCrop) cropMenuButton.style.display = '';
      cropSettings(message.sourceCrop?.settings);
      if (sourceCrop) {
        // Geometry updates are not user activation requests.
        fit();
        host('crop-viewport',{viewport:{width:innerWidth,height:innerHeight - (customHeader ? 40 : 0),pixelRatio:devicePixelRatio || 1}});
        resizeRemoteDesktop();
      }
      strips();
    }
    if (message.cropSettings) cropSettings(message.cropSettings);
    if (message.remoteCursor && computer?.backend === 'rdp') {
      const cursor=message.remoteCursor;
      if (cursor.system) canvas.style.cursor=cursor.system;
      else if (cursor.width>0 && cursor.width<=128 && cursor.height>0 && cursor.height<=128 &&
          cursor.x>=0 && cursor.x<cursor.width && cursor.y>=0 && cursor.y<cursor.height) {
        const text=atob(cursor.pixels);
        if (text.length===cursor.width*cursor.height*4) {
          const image=document.createElement('canvas');image.width=cursor.width;image.height=cursor.height;
          const pixels=Uint8ClampedArray.from(text,character=>character.charCodeAt(0));
          image.getContext('2d').putImageData(new ImageData(pixels,cursor.width,cursor.height),0,0);
          canvas.style.cursor=`url("${image.toDataURL('image/png')}") ${cursor.x} ${cursor.y}, default`;
        }
      }
      host('protocol-log',{summary:{event:'rdp-cursor-applied',
        reason:cursor.system || `RGBA ${cursor.width}x${cursor.height}; CSS image ${canvas.style.cursor.startsWith('url(')}`}});
    }
    if (message.cropSelect) armCrop();
    if (message.cropPublish) {
      const value = message.cropPublish;
      publishers.get(value.id)?.close();
      publishers.set(value.id, new window.RelayCropStream.Publisher(value.url, value.bounds, () => rfb,
        input => cropInput(value.id, value.bounds, input)));
      updateReception();
    }
    if (message.cropClose) {
      if (cropInputOwner === message.cropClose) { keyboard.release(); cropInputOwner=null; }
      publishers.get(message.cropClose)?.close(); publishers.delete(message.cropClose);
      updateReception();
    }
    if (typeof message.showEncoding === 'boolean') encodingOverlay.hidden = !message.showEncoding;
    if (typeof message.showSentKeys === 'boolean') rfb?.setKeyOverlay(message.showSentKeys);
    if (typeof message.showAudioBuffer === 'boolean' && rfb) {
      rfb.showAudioBuffer = message.showAudioBuffer;
      (rfb.playback || rfb.video?.playback)?.updateBufferOverlay(true);
    }
    if (rfb && message.awakeSince) rfb.awakeSince = message.awakeSince;
    if (message.keepAwakeMinutes !== undefined) keepAwakeMinutes = message.keepAwakeMinutes;
    if (typeof message.keepRemoteAwake === 'boolean') keepRemoteAwake = message.keepRemoteAwake;
    if (typeof message.localPointerDot === 'boolean') {
      localPointerDot = message.localPointerDot;
      updateLocalPointer();
    }
    if (typeof message.performanceLogging === 'boolean') {
      globalThis.RelayDiagnostics.enabled = message.performanceLogging;
      rfb?.video?.presentation?.setPerformanceLogging(message.performanceLogging);
    }
    if (message.init) {
      const generation = ++sessionGeneration;
      failed = false;
      mediaState = 'active';
      shareClipboard = message.init.shareClipboard !== false;
      clipboardOverlay.share(shareClipboard);
      clipboardOverlay.enable(message.init.showClipboard !== false);
      host('viewer-clipboard-status', {status:'initialized', overlay:message.init.showClipboard !== false});
      globalThis.RelayDiagnostics.enabled = message.init.performanceLogging === true;
      keepRemoteAwake = message.init.keepRemoteAwake === true;
      keepAwakeMinutes = message.init.keepAwakeMinutes ?? 0;
      localPointerDot = message.init.localPointerDot !== false;
      computer = message.init.computer;
      activeEncodingChoice = message.init.encodingChoice;
      encodingOverlay.hidden = message.init.showEncoding !== true;
      encodingOverlay.textContent = 'Waiting for frames…';
      const Client = computer.backend === 'apple' ? window.RelayAppleRFB : window.RelayRSARFB;
      setMonitor(message.init.displaySize);
      previousEdgeMode = displayMode(computer);
      const attached = !message.init.detached;
      requestedDesktopSize = attached && previousEdgeMode === 'local' ? {...localDesktopSize} : null;
      const sessionWrites = writeFlow = new globalThis.RelayWriteFlow(bytes => {
        if (generation !== sessionGeneration || failed || socket?.readyState !== WebSocket.OPEN) throw Error('Local viewer connection is closed');
        if (socket.bufferedAmount + bytes.length > 1048576) throw Error('Outgoing viewer queue is full');
        socket.send(bytes);
      });
      rfb = new Client({showSentKeys: message.init.showSentKeys !== false, wheelPixelsPerStep: computer.backend === 'rdp' ? 120 : 0.625, rdpBitmap: computer.backend === 'rdp' && computer.encodings?.rdp === 'JavaScript', presentCompleteUpdates: computer.backend === 'rdp' && computer.encodings?.rdp !== 'JavaScript', canvas, password: message.init.password, username: computer.username,
        displaySize: localDesktopSize, preserveResolution: !attached || previousEdgeMode !== 'local',
        clipboardEnabled: shareClipboard,
        clipboardEncoding: computer.backend === 'rdp' ? 'utf-8' : 'latin1',
        clipboard: text => {
          if (shareClipboard) clipboardSender.submit(text);
        },
        remoteDevice:info=>host('viewer-device-info',{info}),
        serverFingerprint: computer.serverKey?.host === computer.host && computer.serverKey.port === computer.port ? computer.serverKey.fingerprint : undefined,
        serverKeyChanged: fingerprint => host('viewer-key-changed', {fingerprint}),
        credentialsRequired: username => host('viewer-credentials', {username}),
        serverVerified: (fingerprint, authentication) => host('viewer-server-key', {fingerprint, authentication}),
        audioURL: message.init.audioURL,
        socketURL: message.init.socketURL, failedEncodings: message.init.failedEncodings,
        encodingPreference: computer.backend === 'rdp' ? 'Raw' : computer.encodings?.[computer.backend || 'vnc'] || 'Auto',
        encodingChoice: message.init.encodingChoice,
        gtkAcceleratedRendering: message.init.gtkAcceleratedRendering,
        captureCodec: message.init.captureVideo,
        videoCapture: message.init.captureVideo ? text => {
          // Only the opt-in diagnostic uses text chunks; live video stays binary.
          for (let offset = 0; offset < text.length; offset += 12000) {
            host('video-capture', {chunk: text.slice(offset, offset + 12000),
              done: offset + 12000 >= text.length});
          }
        } : undefined,
        videoFallback: (detail, retryVideo, encoding) => {
          if (generation !== sessionGeneration) return;
          const choice = message.init.encodingChoice;
          if (mediaState !== 'active') { connectionError(detail); return; }
          if (!retryVideo && choice) host('video-fallback', {detail, encoding, choice: choice.id});
          connectionError(retryVideo ? 'Video connection lost; reconnecting with video.'
            : encoding + ' failed; reconnecting with the selected decoder.', true);
        },
        log: summary => {
          if (generation !== sessionGeneration) return;
          showCurrentEncoding(summary);
          if (globalThis.RelayDiagnostics.shouldLog(summary.event)) host('protocol-log', {summary: {...summary, browserFocused: Number(document.hasFocus()), canvasFocused: Number(document.activeElement === canvas)}});
          if (summary.event === 'desktop' && !frameReady) {
            clearTimeout(handshakeTimer);
            handshakeTimer = setTimeout(() => connectionError('The initial VNC desktop transfer timed out.'), 120000);
          }
          // Only a freshly presented media frame can complete a wake. Control
          // rectangles and geometry notifications may arrive throughout it.
          if (mediaState === 'resuming' && summary.event === 'apple-video-first-frame') {
            mediaState = 'active';
            rfb.inputBlocked = !wakePanel.hidden;
          }
          if (!failed && mediaState === 'active' && summary.event === 'first-frame') { frameReady = true; announceReady(pendingSize); }
        },
        send: bytes => {
          if (generation !== sessionGeneration) return;
          if (computer.backend === 'apple') return sessionWrites.write(bytes);
          if (failed) return;
          if (socket?.readyState !== WebSocket.OPEN) throw Error('Local viewer connection is closed');
          if (socket.bufferedAmount + bytes.length > 1048576) throw Error('Outgoing viewer queue is full');
          socket.send(bytes);
        },
        drain: acknowledge,
        ready: size => {
          if (generation !== sessionGeneration) return;
          pendingSize = size;
          acknowledgeDesktopSize(size);
          if (rfb && !rfb.nativeDesktopSize) rfb.nativeDesktopSize =
            computer.backend === 'rdp' && computer.nativeResolutions?.rdp || {width:size.width,height:size.height};
          if (size.screens) host('viewer-screens', {size});
          if (frameReady) announceReady(size);
        },
        error: (detail, retryable = false) => { if (generation === sessionGeneration) connectionError(detail, retryable); }});
      rfb.inputBlocked = message.init.waking === true;
      rfb.showAudioBuffer = message.init.showAudioBuffer === true;
      rfb.backgroundUpdates = !['apple', 'rdp'].includes(computer.backend);
      updateReception();
      rfb.keepAwake = () => keepRemoteAwake;
      rfb.keepAwakeMinutes = () => keepAwakeMinutes;
      rfb.onUserInput = time => host('viewer-user-input', {time});
      if (computer.backend === 'apple') rfb.onKeepAwakeExpired = now => {
        if (!frameReady || moving || needsVideo() || rfb.name === 'Relay Remote' || now - rfb.started < 60000 ||
            now - (rfb.lastAudibleAt || 0) < 60000 || now - (rfb.sleepRequestAt || 0) < 5000) return;
        rfb.sleepRequestAt = now;
        host('viewer-idle-sleep');
      };
      updateLocalPointer();
      preview = window.startRelayPreview(rfb, (image, screenId) => host('remote-preview', {image, screenId}),
        () => rfb.screens);
      handshakeTimer = setTimeout(() => connectionError('The remote handshake timed out. Check Screen Sharing and the selected connection mode.'), computer.backend === 'apple' ? 60000 : 30000);
      const nativeRdp = computer.backend === 'rdp' && computer.encodings?.rdp === 'JavaScript';
      const openSocket = config => {
        if (generation !== sessionGeneration || failed) return;
        rfb.rdpVideoConfig = config;
        try {
          socket = new WebSocket(message.init.socketURL);
          socket.binaryType = 'arraybuffer';
          // Native RDP waits for this report before connecting upstream. Sending
          // it on the same socket avoids a race with the native window bridge.
          if (nativeRdp) socket.onopen = () => socket.send(new Uint8Array([82,68,80,67,1,config ? (config.avc444 ? 3 : 1) : 0,0,0]));
          socket.onmessage = event => {
            if (typeof event.data === 'string' && sessionWrites.acknowledge(event.data)) return;
            if (!(event.data instanceof ArrayBuffer)) { connectionError('Unexpected local viewer message', false); return; }
            rfb.feed(new Uint8Array(event.data));
          };
          socket.onerror = () => connectionError('The local viewer connection failed.');
          socket.onclose = () => { sessionWrites.close(); connectionError('Remote computer disconnected.'); };
        } catch (error) { connectionError(error.message); }
      };
      if (nativeRdp) window.RelayRdpVideo.configuration(message.init.rdpVideoChoice).then(openSocket, () => openSocket(null));
      else openSocket(null);
    }
    if (message.workspaceBindings === null || Array.isArray(message.workspaceBindings)) workspaceBindings = message.workspaceBindings;
    if (typeof message.workspaceMode === 'boolean') { workspaceMode = message.workspaceMode; strips(); }
    if (message.layout) {
      computers = message.layout.computers;
      const tile = computers.find(item => item.id === computer?.id) || computer;
      // Tiles retain Auto/the user's decoder selection. The live transport
      // carries the resolved implementation used for resize and video support.
      computer = {...tile, encodings:message.connection?.encodings || computer.encodings};
      if (monitorPixels) localDesktopSize = RelaySizing.localResolution(computer, monitorPixels, monitorRatio);
      connected = message.layout.connected;
      sleeping = message.layout.sleeping || [];
      if (visible && computer.connectionId && !connected.includes(computer.id)) {
        leave('local', entry, true);
        return;
      }
      if (visible && !moving) { fit(); strips(); resizeRemoteDesktop(); }
    }
    if (message.network?.state === 'error') connectionError(message.network.detail);
    if (message.keyboardReleased) {
      resetEdgePass();
      pendingPointers=null; deferredModifiers=[]; heldKeys.clear(); workspaceKeys.clear(); keyboard.release();
    }
    if (message.input && visible && !moving) {
      for (const event of message.input) {
        if (event.pointer) {
          if (selection.drag || selection.armed || selection.chord) continue;
          flushModifiers();
          const point = pointerPosition({clientX: event.pointer.x, clientY: event.pointer.y}, canvas);
          rfb.pointer(point.x, point.y, event.pointer.down ? rfb.buttons | 4 : rfb.buttons & ~4);
        } else keyInput(event, true);
      }
    }
    if (message.resume) moving = false;
    if (pendingPointers && message.pointerReady === pendingPointers.sequence) {
      const events = pendingPointers.events;
      pendingPointers = null;
      if (visible && !moving) for (const event of events) pointerInput(event);
    }
    if (typeof message.coveredByRemote === 'boolean') {
      if (message.coveredByRemote) cancelEdgeHover();
      coveredByRemote = message.coveredByRemote; updateReception();
    }
    if (typeof message.nativeVisibility === 'boolean') {
      if (!message.nativeVisibility) cancelEdgeHover();
      nativeVisible = message.nativeVisibility; updateReception();
    }
    if (message.conceal) {
      closeSizes();
      resetEdges();
      entrySequence++;
      waitingForViewport = null;
      // The native window is already hidden; preserve its rendered desktop
      // so the next orderFront does not expose an empty WebView first.
      cropMenuButton.hidden = true; cropMenu.hidden = true;
      selection.cancel(); heldKeys.clear(); deferredModifiers=[];
      pendingPointers=null;
      visible = false; moving = false;
      updateReception();
      keyboard.release(); strips();
    }
    if (message.entered && visible) {
      const sequence = entrySequence, deadline = performance.now() + 3000;
      let timedOut = false;
      const complete = () => {
        if (!visible || !moving || sequence !== entrySequence) { waitingForViewport = null; return; }
        const ratio = devicePixelRatio || 1;
        const expected = message.viewport;
        if (expected && (Math.abs(innerWidth * ratio - expected.width) > 2 || Math.abs(innerHeight * ratio - expected.height) > 2)) {
          if (performance.now() < deadline) { setTimeout(complete, 20); return; }
          // A viewer mapped on another workspace may receive its fullscreen
          // allocation only when that workspace becomes visible. Keep the
          // local escape, then finish on a late resize instead of remaining
          // permanently in the transition that suppresses fitting and input.
          if (workspaceMode && !sourceCrop) waitingForViewport = complete;
          if (timedOut) return;
          timedOut = true;
          host('viewer-display-error', {detail: 'The remote window did not reach the full screen size.'});
          leave('local', entry, true);
          return;
        }
        waitingForViewport = null;
        moving = false; edgeReady = false; fit(); strips(); canvas.focus({preventScroll:true});
        resizeRemoteDesktop();
        // The native slide leaves the local pointer in place. Only actual
        // pointer events have coordinates that correspond to the user's cursor.
        host('viewer-entered');
      };
      complete();
    }
    if (message.focus) { window.focus(); canvas.focus({preventScroll:true}); }
    if (message.show) {
      if (message.show.tile) computer = message.show.tile;
      show(message.show.edge, message.show.viewportReady === true, message.show.inPlace === true, message.show.nativeSlide === true);
    }
    if (message.hide) leave();
  };
  window.relaySourceGeometry = frame => host('source-geometry',{frame});
  host('viewer-loaded');
})();
