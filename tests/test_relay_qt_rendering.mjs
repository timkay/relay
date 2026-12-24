import assert from 'node:assert/strict';
import { viewerRendering } from '../apps/relay/windows/qt-rendering.js';

for (const driver of ['', '580.196.070', '580.196.08', '570.124.04'])
  assert.deepEqual(viewerRendering(driver), {});
const settings = viewerRendering('580.196.07\n', '--lang=en-US');
assert.equal(settings.QT_QUICK_BACKEND, 'software');
assert.equal(settings.QT_XCB_GL_INTEGRATION, 'none');
assert.equal(settings.QTWEBENGINE_CHROMIUM_FLAGS, '--lang=en-US --disable-gpu');
assert.deepEqual(viewerRendering('580.196.07', settings.QTWEBENGINE_CHROMIUM_FLAGS), settings);
assert.equal(viewerRendering('580.196.07').QTWEBENGINE_CHROMIUM_FLAGS, '--disable-gpu');
console.log('Qt viewer rendering on NVIDIA 580.196.07 and unaffected drivers passed');
