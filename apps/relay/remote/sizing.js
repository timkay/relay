// Resolution requests and local image scaling are separate decisions.
// Edge selections: 0 Local, 1 Native 1x, 2 Native 2x, -1 Fit.
(() => {
  const backend = computer => computer?.backend || computer?.protocol || 'vnc';
  const selection = computer => computer?.displayScales?.[backend(computer)] ?? 0;
  function reduction(computer, size) {
    const value = selection(computer);
    if (value === -1) return 1;
    if (value === 1 || value === 2) return value;
    return Math.max(size?.width, size?.height) > 3840 || Math.min(size?.width, size?.height) > 2160 ? 2 : 1;
  }
  const edgeMode = computer => selection(computer) === -1 ? 'fit' : selection(computer) === 0 ? 'local' : 'native';
  const windowMode = computer => computer?.windowDisplayModes?.[backend(computer)] === 'fit' ? 'fit' : 'local';
  const canResize = computer => ['apple', 'rdp'].includes(backend(computer));
  // Compare the unreduced desktop with the display in backing pixels. Local
  // fills spare space on a larger monitor, even for desktops above 4K.
  function imageScale(fit, mode, reduction) {
    if (mode === 'fit' || (mode === 'local' && fit >= 1)) return fit;
    return Math.min(fit, 1 / reduction);
  }
  function scale(computer, size, viewport, pixelRatio = 1, windowed = false) {
    const fit = Math.min(viewport.width / size.width, viewport.height / size.height);
    if (windowed) return fit;
    return imageScale(fit * pixelRatio, edgeMode(computer), reduction(computer, size)) / pixelRatio;
  }
  const localFactors = [2, 1.75, 1.5, 1.25, 1];
  function localFactor(computer, ratio) {
    const factor = computer?.localFactors?.[backend(computer)];
    if (localFactors.includes(factor)) return factor;
    return backend(computer) === 'rdp' ? ratio : 1;
  }
  function localResolution(computer, pixels, ratio = 1) {
    const factor = localFactor(computer, ratio);
    if (factor === 1) return pixels;
    return {width:Math.round(pixels.width / factor), height:Math.round(pixels.height / factor)};
  }
  function initialResolution(computer, local, windowed = false) {
    // RDP has a client-negotiated desktop. Keep its starting dimensions apart
    // from the latest frame size, which Local changes on every window resize.
    if (backend(computer) === 'rdp')
      return windowed || edgeMode(computer) !== 'local' ? computer.nativeResolutions?.rdp || local :
        local && localResolution(computer, local, local.backingScale);
    return edgeMode(computer) !== 'local' && computer.resolution || local;
  }
  globalThis.RelaySizing = {localFactors, localFactor, localResolution, selection, reduction, edgeMode, windowMode, canResize, imageScale, scale, initialResolution};
})();
