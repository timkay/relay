import { menuLabels } from '../../../js/nicotine/menu-model.js';

// Native shells retain their own actions while the decoder is in the desktop.
export function cropShellMenu(shell) {
  const crop = shell.crop;
  return 'nicotine-titlebar:' + JSON.stringify([
    {label:menuLabels.topmost,checked:!!crop.state.top},
    {label:menuLabels.startup,checked:!!crop.login.enabled()},
    {label:menuLabels.about,checked:null},
    {label:'Quit Relay',checked:null,command:'quit-app'}
  ].map((item,index) => ({index,visible:true,enabled:true,separator:false,
    keepOpen:item.checked !== null,...item})));
}

export function cropShellAction(shell,index) {
  const crop = shell.crop;
  if (index === 0) {
    crop.state.top = !crop.state.top;
    shell.setTopmost(crop.state.top);
    crop.save();
  } else if (index === 1) crop.login.set(!crop.login.enabled());
  else if (index === 2) shell.about();
  else if (index === 3) crop.parent.quit();
  if (index === 0 || index === 1) {
    if (shell.active) crop.send({settings:crop.settings()});
    shell.menu.receive(cropShellMenu(shell));
  }
}
