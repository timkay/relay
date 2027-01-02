const byId = id => document.getElementById(id);
function host(action, values = {}) {
  if (action === 'protocol-log' && globalThis.RelayDiagnostics?.shouldLog(values.summary?.event) === false) return;
  const text = JSON.stringify({action, ...values});
  if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
  else window.chrome?.webview.postMessage(text);
}
let ready = false, pollPending = false, pollDelay = 20;
let restartRequired = false, restartShiftPressed = false;
function updateRestartButton(shiftPressed = restartShiftPressed) {
  restartShiftPressed = shiftPressed;
  byId('settings-restart').disabled = !restartRequired && !restartShiftPressed;
}
for (const type of ['keydown', 'keyup']) window.addEventListener(type, event => {
  updateRestartButton(event.shiftKey);
}, true);
window.addEventListener('blur', () => updateRestartButton(false));
byId('relay-settings').addEventListener('pointermove', event => updateRestartButton(event.shiftKey));
function closeMenu() {
  byId('menu').hidden = true;
  byId('menu-button').setAttribute('aria-expanded', 'false');
}
const remoteDesktop = window.startRelayRemote?.(host);
document.addEventListener('click', event => {
  const dialog = event.target;
  if (!(dialog instanceof HTMLDialogElement) || !dialog.open) return;
  const bounds = dialog.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
});
for (const type of ['keydown', 'keypress']) document.addEventListener(type, event => {
  // GTK also maps Ctrl+/ and Ctrl+\ to select/unselect all. Suppress those
  // local editor aliases; remote sessions keep their own keyboard handling.
  if (document.body.classList.contains('remote-active')) return;
  if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey &&
      (event.key === '/' || event.key === '\\')) {
    event.preventDefault(); event.stopImmediatePropagation();
  }
}, true);
function receive(message) {
  if (message.pollComplete) pollPending = false;
  remoteDesktop?.receive(message);
  if (message.hello) {
    ready = true;
    pollDelay = message.nativeRemotePolling === true ? 250 : 20;
  }
  if (message.error) byId('error').textContent = message.error;
  if (message.settings) {
    byId('workspace-mode').checked = message.settings.workspaceMode === true;
    byId('workspace-mode').disabled = message.settings.workspaceSupported !== true;
    byId('workspace-note').textContent = message.settings.workspaceNote || '';
    const enabled = message.settings.performanceLogging === true;
    if (globalThis.RelayDiagnostics) globalThis.RelayDiagnostics.enabled = enabled;
    for (const [id, label] of [['top', 'Always on top'], ['startup', 'Start at login']]) {
      byId(id).textContent = label;
      byId(id).setAttribute('aria-checked', String(Boolean(message.settings[id])));
    }
    byId('top').disabled = message.settings.topSupported === false;
    byId('top').title = message.settings.limitation || '';
    byId('disable-gtk-acceleration').checked = message.settings.gtkAcceleration === false;
    byId('gtk-nvidia-bypass').checked = message.settings.gtkAcceleration !== false && message.settings.gtkNvidiaBypass === true;
    byId('share-clipboard').checked = message.settings.shareClipboard !== false;
    byId('show-clipboard').checked = message.settings.showClipboard !== false;
    byId('show-sent-keys').checked = message.settings.showSentKeys !== false;
    byId('show-encoding').checked = message.settings.showEncoding === true;
    byId('show-audio-buffer').checked = message.settings.showAudioBuffer === true;
    byId('show-audio-buffer').disabled = message.settings.audioBufferSupported === false;
    byId('show-local-apps').checked = message.settings.showLocalApps !== false;
    byId('keep-remote-awake').checked = message.settings.keepRemoteAwake === true;
    byId('local-pointer-dot').checked = message.settings.localPointerDot !== false;
    byId('disable-gtk-acceleration').disabled = !message.settings.gtkSupported;
    byId('gtk-nvidia-bypass').disabled = !message.settings.gtkSupported || message.settings.gtkAcceleration === false;
    byId('gtk-note').textContent = message.settings.gtkSupported
      ? 'Changes take effect after restarting Relay.'
      : 'Available on Linux with GTK.';
    restartRequired = Boolean(message.settings.restartRequired);
    updateRestartButton();
    byId('qt-acceleration-row').hidden = !message.settings.gtkSupported;
    byId('disable-qt-acceleration').checked = message.settings.qtAcceleration !== true;
    const qt = message.settings.qt;
    byId('qt-status').textContent = qt?.status || 'Qt installation is available on Linux.';
    byId('qt-install-details').hidden = !qt?.canInstall || qt?.available;
    if (qt?.command) byId('qt-install-command').textContent = qt.command;
  }
}
window.relayReceive = message => {
  if (!message.hello) return receive(message);
  try {
    receive(message);
  } catch (error) {
    host('ui-restore-failed');
    throw error;
  }
  host('ui-restored');
};
for (const action of ['top', 'startup', 'quit']) byId(action).onclick = () => { closeMenu(); host(action); };
byId('menu-button').onclick = () => {
  byId('menu').hidden = !byId('menu').hidden;
  byId('menu-button').setAttribute('aria-expanded', String(!byId('menu').hidden));
  if (!byId('menu').hidden) byId('menu').querySelector('button:not(:disabled)').focus();
};
byId('remote-discover').addEventListener('click', closeMenu);
byId('workspace-mode').onchange = event => host('workspace-mode', {enabled:event.target.checked});
byId('disable-qt-acceleration').onchange = event => host('disable-qt-acceleration', {enabled: event.target.checked});
byId('disable-gtk-acceleration').onchange = event => host('disable-gtk-acceleration', {enabled: event.target.checked});
byId('gtk-nvidia-bypass').onchange = event => host('gtk-nvidia-bypass', {enabled: event.target.checked});
byId('share-clipboard').onchange = event => host('share-clipboard', {enabled: event.target.checked});
byId('show-clipboard').onchange = event => host('show-clipboard', {enabled: event.target.checked});
byId('show-sent-keys').onchange = event => host('show-sent-keys', {enabled: event.target.checked});
byId('show-encoding').onchange = event => host('show-encoding', {enabled: event.target.checked});
byId('show-audio-buffer').onchange = event => host('show-audio-buffer', {enabled: event.target.checked});
byId('show-local-apps').onchange = event => host('show-local-apps', {enabled: event.target.checked});
byId('local-pointer-dot').onchange = event => host('local-pointer-dot', {enabled: event.target.checked});
byId('settings-restart').onclick = () => host('restart-relay');
byId('qt-install-details').onclick = () => { byId('relay-settings').close(); byId('qt-install').showModal(); };
byId('qt-install-cancel').onclick = () => byId('qt-install').close();
byId('qt-install-start').onclick = () => { host('install-qt'); byId('qt-install').close(); };
document.addEventListener('pointerdown', event => { if (!event.target.closest('.menu-wrap')) closeMenu(); });
function poll() {
  if (ready && !pollPending) { pollPending = true; host('poll'); }
  setTimeout(poll, pollDelay);
}
setTimeout(poll, pollDelay);
// Native paused crops use the same resolved palette as this page, including
// the browser's actual System light/dark appearance.
const themeBackground = () => getComputedStyle(document.documentElement).getPropertyValue('--theme-background').trim();
const reportThemeBackground = () => host('theme-background', {background:themeBackground()});
window.addEventListener('nicotine-theme', reportThemeBackground);
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => queueMicrotask(reportThemeBackground));
host('ready', {background:themeBackground()});

// Titled Nicotine windows use the standard native titlebar gestures.
document.querySelector('header').addEventListener('mousedown', event => {
  if (document.body.classList.contains('standard-titlebar') || document.querySelector('.nicotine-resize-edge') || event.button !== 0 ||
      event.target.closest('button, a, input, select, textarea, [data-window-client]')) return;
  event.preventDefault();
  host('window-drag', {x: event.screenX, y: event.screenY});
});
const windowGrip = byId('window-grip');
let windowResize;
windowGrip.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  windowResize = {x: event.screenX, y: event.screenY, width: innerWidth, height: innerHeight};
  windowGrip.setPointerCapture(event.pointerId);
});
windowGrip.addEventListener('pointermove', event => {
  if (!windowResize) return;
  host('window-resize', {
    width: Math.max(640, Math.min(8192, Math.round(windowResize.width + event.screenX - windowResize.x))),
    height: Math.max(500, Math.min(8192, Math.round(windowResize.height + event.screenY - windowResize.y)))
  });
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
  windowGrip.addEventListener(type, () => { windowResize = null; });
windowGrip.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const step = event.shiftKey ? 20 : 5;
  host('window-resize', {width: Math.max(640, Math.min(8192, innerWidth + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0))),
    height: Math.max(500, Math.min(8192, innerHeight + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0)))});
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !byId('menu').hidden) { closeMenu(); byId('menu-button').focus(); }
});

byId('menu').addEventListener('keydown', event => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...byId('menu').querySelectorAll('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length;
  buttons[next]?.focus();
});

byId('keep-remote-awake').onchange = event => host('keep-remote-awake', {enabled: event.target.checked});

// The layout window owns the profile editor. Passwords and private keys never enter this page.
{
  const editor = byId('ssh-tunnels'), form = byId('ssh-form');
  const list = byId('ssh-profiles'), address = byId('ssh-address'), targets = byId('ssh-targets');
  const enabled = byId('ssh-enabled'), status = byId('ssh-status');
  const picker = byId('ssh-picker'), peers = byId('ssh-peers'), confirm = byId('ssh-confirm');
  let profiles = [], original = '', selected = [], pending;

  function updateControls() {
    for (const control of form.elements) control.disabled = !!pending;
    byId('ssh-close').disabled = false;
    if (pending) return;
    list.disabled = !profiles.length;
    byId('ssh-remove').disabled = !original;
    byId('ssh-add').disabled = !original;
    byId('ssh-discover').disabled = !address.value.trim();
    byId('ssh-save').disabled = !address.value.trim() || !targets.value.trim();
  }

  function edit(profile) {
    original = profile?.address || '';
    list.replaceChildren(...profiles.map(item => new Option(item.address, item.address)));
    if (!original) list.add(new Option('New tunnel', ''));
    list.value = original;
    address.value = original;
    targets.value = profile?.targets || '';
    enabled.checked = profile?.enabled !== false;
    selected = [];
    status.textContent = '';
    updateControls();
  }

  const entries = () => targets.value.split(/[,\s]+/).filter(Boolean);
  const hostname = entry => entry.replace(/^[^@]+@/, '').replace(/:\d+$/, '').toLowerCase();

  function request(operation, extra = {}) {
    if (pending) return;
    const hosts = new Set(entries().map(hostname));
    pending = {operation, original, address:address.value.trim(), targets:targets.value.trim(),
      enabled:enabled.checked, selected:selected.filter(name => hosts.has(name.toLowerCase())), ...extra};
    status.textContent = operation === 'discover' ? 'Looking for targets…' : 'Working…';
    updateControls();
    host('sshEdit', pending);
  }

  function chooseTargets(found) {
    peers.replaceChildren();
    const existing = new Set(entries().map(hostname));
    for (const peer of found) {
      const row = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.value = peer.host;
      check.checked = existing.has(peer.host.toLowerCase());
      const ip = document.createElement('span');
      ip.textContent = peer.address;
      row.append(check, peer.host, ip);
      peers.append(row);
    }
    if (peers.childElementCount) picker.showModal();
    else status.textContent = 'No targets found. You can enter targets manually.';
  }

  byId('ssh-choose').onclick = () => {
    const choices = [...peers.querySelectorAll('input')];
    selected = choices.filter(input => input.checked).map(input => input.value);
    const excluded = new Set(choices.filter(input => !input.checked).map(input => input.value.toLowerCase()));
    const names = entries().filter(entry => !excluded.has(hostname(entry)));
    const existing = new Set(names.map(hostname));
    targets.value = names.concat(selected.filter(name => !existing.has(name.toLowerCase()))).join(', ');
    picker.close();
    updateControls();
  };
  byId('ssh-picker-cancel').onclick = () => picker.close();

  function ask(title, prompt, action, fingerprint = '') {
    byId('ssh-confirm-title').textContent = title;
    byId('ssh-prompt').textContent = prompt;
    byId('ssh-fingerprint').textContent = fingerprint;
    byId('ssh-approve').textContent = action;
    confirm.showModal();
  }
  byId('ssh-decline').onclick = () => confirm.close();
  byId('ssh-approve').onclick = () => {
    const fingerprint = byId('ssh-fingerprint').textContent;
    confirm.close();
    if (fingerprint) request('trust',{fingerprint});
    else request('remove',{address:original});
  };
  byId('ssh-remove').onclick = () => ask('Remove tunnel?', 'Remove ' + original + ' from Relay?', 'Remove');
  byId('ssh-open').onclick = () => { closeMenu(); host('sshEdit',{operation:'open'}); };
  byId('ssh-add').onclick = () => { edit(); address.focus(); };
  list.onchange = () => edit(profiles.find(item => item.address === list.value));
  form.oninput = event => {
    if (event.target === address) selected = [];
    status.textContent = '';
    updateControls();
  };
  form.onsubmit = event => { event.preventDefault(); request('save'); };
  byId('ssh-discover').onclick = () => request('discover');
  byId('ssh-close').onclick = () => editor.close();
  editor.onclose = () => {
    pending = null;
    host('sshEdit',{operation:'cancel'});
  };

  window.openSSHTunnels = data => {
    if (editor.open) return;
    profiles = data.profiles || [];
    edit(profiles[0]);
    status.textContent = data.error || '';
    editor.showModal();
    if (!profiles.length) address.focus();
  };
  window.sshEditResult = result => {
    if (!editor.open || !pending) return;
    const requested = pending;
    pending = null;
    updateControls();
    status.textContent = result.error || '';
    if (result.fingerprint) {
      ask('Trust this SSH server?', 'Verify the fingerprint for ' + (result.diagnostic || requested.address) +
        ' with the server owner before trusting it.', 'Trust and continue', result.fingerprint);
    } else if (result.error) return;
    else if (result.peers) chooseTargets(result.peers);
    else if (result.profiles) {
      profiles = result.profiles;
      edit(profiles.find(item => item.address === requested.address) || profiles[0]);
      status.textContent = requested.operation === 'remove' ? 'Tunnel removed.' : 'Tunnel saved.';
    }
  };
}
