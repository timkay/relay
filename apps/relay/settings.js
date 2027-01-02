export const keepAwakeDurations = [0, 2, 15, 30, 60, 120, 240, 480];

// Relay owns these controls and their existing message handlers.
export function relaySettings(app) {
  const s = app.settings();
  const check = (id,label,value,enabled = true) => ({id,type:'check',label,value,enabled});
  const heading = (id,label,description) => ({id,type:'label',label,description,heading:true});
  return [
    heading('preferences','User preferences'),
    {...check('workspace-mode','Use workspaces',s.workspaceMode,s.workspaceSupported),description:s.workspaceNote},
    check('keep-remote-awake','Keep remote awake for',s.keepRemoteAwake === true),
    {id:'keep-awake-minutes',type:'choice',label:'Keep-awake duration',inlineWith:'keep-remote-awake',value:String(s.keepAwakeMinutes ?? 0),
      enabled:s.keepRemoteAwake === true,options:keepAwakeDurations.map(minutes => ({
        value:String(minutes),label:minutes === 0 ? 'Always' : minutes < 60 ? minutes + ' minutes' : minutes / 60 + (minutes === 60 ? ' hour' : ' hours')}))},
    check('share-clipboard','Share clipboard',s.shareClipboard !== false),
    check('show-local-apps','Show local always-on-top apps over remote desktops',s.showLocalApps !== false),
    check('local-pointer-dot','Show local pointer as dot when remote pointer is visible',s.localPointerDot !== false),
    heading('ssh','SSH',app.sshProfileError || 'Manage tunnels and discover remote desktops through a bastion.'),
    {id:'ssh-tunnels',type:'button',label:'SSH Tunnels…'},
    ...[...(app.sshProfiles || [])].map(([host,profile],index)=>({
      ...check('ssh-profile-'+index,profile.name,app.relayPreferences.sshEnabled.includes(host)),
      description:[profile.status,...new Set(profile.targets.map(target=>target.host))].filter(Boolean).join(' · ')
    })),
    heading('diagnose','Diagnose'),
    check('show-clipboard','Show shared clipboard',s.showClipboard !== false),
    check('show-sent-keys','Show sent keys, mouse buttons and remote mapping',s.showSentKeys !== false),
    check('show-encoding','Show current encoding and decoder',s.showEncoding === true),
    check('show-audio-buffer','Show audio buffer size',s.showAudioBuffer === true,s.audioBufferSupported !== false),
    check('disable-gtk-acceleration','Disable GTK acceleration',s.gtkAcceleration === false,s.gtkSupported),
    {...check('gtk-nvidia-bypass','Force GTK acceleration on NVIDIA',s.gtkAcceleration !== false && s.gtkNvidiaBypass === true,s.gtkSupported && s.gtkAcceleration !== false),
      description:s.gtkSupported ? 'Overrides WebKit’s driver restrictions and may cause hangs or crashes. Restart Relay to apply rendering changes.' : 'GTK rendering options are available on Linux.'},
    {id:'restart-relay',type:'button',label:'Restart',align:'end',enabled:s.restartRequired,enableWithShift:true},
    heading('optional-components','Optional components'),
    ...app.optionalComponents().map(({id,name,status}) => ({id:'component-' + id,type:'label',diagnostic:true,label:name + ' — ' + status})),
    ...(s.qt?.canInstall && !s.qt.available ? [{id:'qt-details',type:'button',label:app.settingsQtDetails ? 'Hide Qt installation details' : 'Install Qt…'},
      ...(app.settingsQtDetails ? [{id:'qt-command',type:'label',label:(s.qt.command || '') + '\nInstallation opens a terminal and may ask for your administrator password. Restart Relay after installation.'},
        {id:'install-qt',type:'button',label:'Open installation terminal'}] : [])] : []),
  ];
}
