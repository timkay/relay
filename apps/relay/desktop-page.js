// Read from the installed bundle or the same source files in a browser test.
export function desktopPage(read) {
  const scripts = [
    'diagnostics', 'displays', 'sizing', 'des', 'zrle', 'overlay-stack', 'key-overlay',
    'rfb', 'discovery', 'preview', 'keyboard', 'identity', 'desktop',
  ];
  return read('index.html')
    .replace('<body>', '<body class="standard-titlebar">')
    .replace('/* relay:remote */', () => scripts.map(name => read('remote/' + name + '.js')).join('\n'))
    .replace('/* relay:view */', () => read('view.js'));
}
