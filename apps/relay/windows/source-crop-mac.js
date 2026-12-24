// The shared AppKit delegate dispatches this callback. Do not install a second
// native windowShouldClose: method on that delegate.
export function installSourceCropClose(viewer) {
  const closeWindow = viewer.onCloseRequested.bind(viewer);
  viewer.onCloseRequested = () => {
    if (!viewer.sourceCrop) return closeWindow();
    viewer.sourceCrop.onClosed();
    return false;
  };
}
