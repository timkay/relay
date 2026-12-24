// Qt can abort when a hidden viewer first maps or remaps on this NVIDIA
// driver. Keep both the Qt Quick scene graph and Chromium off that GL path.
export function viewerRendering(driver, flags = '') {
  if (driver.trim() !== '580.196.07') return {};
  return {
    QT_QUICK_BACKEND: 'software',
    QT_XCB_GL_INTEGRATION: 'none',
    QTWEBENGINE_CHROMIUM_FLAGS: flags.split(/\s+/).includes('--disable-gpu')
      ? flags : (flags + ' --disable-gpu').trim()
  };
}
