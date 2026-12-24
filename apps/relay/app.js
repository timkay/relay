export const { Relay } = await (
  nicotine.platform === 'android' ? import('./mobile/app.js') :
  nicotine.platform === 'ios' ? import('./mobile/app.js') :
  nicotine.platform === 'linux' ? import('./desktop.js') :
  nicotine.platform === 'macos' ? import('./desktop.js') :
  nicotine.platform === 'windows' ? import('./desktop.js') :
  Promise.reject(new Error('Unsupported operating system: ' + nicotine.platform))
);
