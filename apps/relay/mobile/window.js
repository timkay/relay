export const { Adapter } = await (
  nicotine.platform === 'android' ? import('../android/window.js') :
  nicotine.platform === 'ios' ? import('../ios/window.js') :
  Promise.reject(new Error('Unsupported mobile platform: ' + nicotine.platform))
);
