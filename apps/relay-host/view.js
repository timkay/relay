const element = id => document.getElementById(id);
const send = value => window.webkit.messageHandlers.windowAction.postMessage(JSON.stringify(value));
let settings = {};
function pairingInstructions(folderShared) {
  const folder = folderShared ? 'Your screenshots folder is already shared.'
    : 'First you will be asked to share the screenshots folder.';
  const next = folderShared ? 'In' : 'Then in';
  return 'A pairing code is needed to set up remote access. ' + folder + ' ' + next +
    ' Developer mode, find the Wireless Debugging pair button, click it, then take a screen shot.';
}
const menu = element('menu');
element('menu-button').onclick = () => {
  menu.hidden = !menu.hidden;
  element('menu-button').setAttribute('aria-expanded', String(!menu.hidden));
};
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('#menu,#menu-button')) menu.hidden = true;
});
element('wireless').onclick = () => send({action:'setup-pairing'});
element('wireless-manual').onclick = () => { menu.hidden = true; send({action:'wireless'}); };
for (const action of ['quit']) element(action).onclick = () => {
  menu.hidden = true;
  send({action});
};
for (const key of ['mode', 'resolution', 'density']) element(key).onchange = () => send({action:'configure', changes:{[key]:element(key).value}});
element('login').onclick = () => send({action:'credentials'});
element('password').onfocus = () => element('password').select();
element('show-password').onclick = () => {
  const visible = element('password').type === 'password';
  element('password').type = visible ? 'text' : 'password';
  element('show-password').setAttribute('aria-pressed', String(visible));
  element('show-password').setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
};
element('save').onclick = () => send({action:'save-credentials', name:element('name').value, password:element('password').value});
element('credentials').onclose = () => { element('password').value = ''; };
window.receive = state => {
  if (state.settings) settings = state.settings;
  const ready = state.remoteAccessReady === true;
  element('wireless').textContent = ready ? '✓ Remote access ready' : 'Set up remote access';
  element('wireless').disabled = ready;
  element('pairing-detail').textContent = ready
    ? 'Remote access is set up. ' + (state.sharingStatus || state.status || '')
    : pairingInstructions(state.screenshotFolderShared);
  element('status').textContent = state.status || 'Preparing sharing…';
  element('address').textContent = state.address ? 'Address: ' + state.address + ':5902' : 'Connect this phone to Wi-Fi';
  element('login').textContent = 'Login: ' + (settings.sharingName || 'relay') + ' / ****';
  for (const key of ['mode','resolution','density']) if (settings[key]) element(key).value = settings[key];
  element('resolution').disabled = element('density').disabled = settings.mode === 'mirror';
  if (state.credentials) {
    element('name').value = state.credentials.name;
    element('password').type = 'password';
    element('password').value = state.credentials.password;
    element('show-password').setAttribute('aria-pressed','false');
    element('error').textContent = '';
    element('credentials').showModal();
  }
  if (state.error) element('error').textContent = state.error;
  if (state.credentialsSaved) element('credentials').close();
};

send({action:'ready'});
