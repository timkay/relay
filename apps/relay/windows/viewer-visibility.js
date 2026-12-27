// Visibility belongs to the native window, independently of keyboard focus.
// A covered/minimized crop uses its existing owner viewer and decoder.
export function publishNativeVisibility(viewer, visible, force = false) {
  if (viewer.closed) return;
  visible = visible === true;
  const changed = viewer.nativeVisibility !== visible;
  viewer.nativeVisibility = visible;
  if (changed) viewer.parent.logProtocol?.(viewer.computer,
    {event:'window-visibility',reason:visible ? 'visible' : 'hidden'});
  if (changed || force) viewer.send({nativeVisibility:visible});
  if (changed && viewer.parent.activeViewer === viewer) viewer.parent.refreshEdgeStrips();
}
