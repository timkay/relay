// Software presentation avoids startup crashes on the Qt OpenGL path.
export function viewerRendering(accelerated = false, flags = '') {
  if (accelerated === true) return {};
  return {
    QT_QUICK_BACKEND: 'software',
    QT_XCB_GL_INTEGRATION: 'none',
    QTWEBENGINE_CHROMIUM_FLAGS: flags.split(/\s+/).includes('--disable-gpu')
      ? flags : (flags + ' --disable-gpu').trim()
  };
}
