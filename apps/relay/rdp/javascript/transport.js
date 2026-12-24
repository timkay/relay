export const {JavascriptRdp, JavascriptRdpProbe, nativeRdpAvailable} = await (
  nicotine.platform === 'macos' ? import('./desktop.js') :
  nicotine.platform === 'linux' ? import('./desktop.js') :
  nicotine.platform === 'windows' ? import('./desktop.js') :
  nicotine.platform === 'android' ? import('./unsupported.js') :
  nicotine.platform === 'ios' ? import('./unsupported.js') :
  Promise.reject(new Error('Unsupported JavaScript RDP platform: ' + nicotine.platform))
);
