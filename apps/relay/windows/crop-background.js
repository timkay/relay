// The Relay page reports its resolved theme before connecting any viewers.
// This includes System appearance as WebKit/WebView2 actually displays it.
export function cropBackgroundRGB(viewer) {
  const color = viewer.parent.themeBackground;
  return [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16));
}
