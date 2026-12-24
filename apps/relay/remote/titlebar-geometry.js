// AppKit coordinates: keep the top of a window on screen without scaling its content.
export function titlebarOrigin(frame, area, minimumWidth = 80, height = 36) {
  const [x, y, width, windowHeight] = frame;
  const [left, bottom, availableWidth, availableHeight] = area;
  const visibleWidth = Math.min(minimumWidth, width, availableWidth);
  const visibleHeight = Math.min(height, windowHeight, availableHeight);
  const top = Math.max(bottom + visibleHeight, Math.min(y + windowHeight, bottom + availableHeight));
  return [Math.max(left + visibleWidth - width, Math.min(x, left + availableWidth - visibleWidth)), top - windowHeight];
}
