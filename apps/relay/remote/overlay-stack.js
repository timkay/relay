// One layout for remote-viewer overlays. Flex layout tracks content and toggles
// without polling or measuring individual panels. The picture supplies bounds.
(() => {
  let stack;
  function container() {
    if (stack) return stack;
    stack = document.createElement('div');
    stack.className = 'relay-overlay-stack';
    Object.assign(stack.style, {position:'fixed', left:'12px', bottom:'12px',
      zIndex:'10', display:'flex', flexDirection:'column', alignItems:'flex-start',
      gap:'8px', pointerEvents:'none', maxWidth:'calc(100vw - 24px)',
      maxHeight:'calc(100vh - 24px)', overflow:'hidden'});
    document.body.append(stack);
    return stack;
  }
  globalThis.RelayOverlayStack = {
    add(element, order) {
      Object.assign(element.style, {position:'relative', left:'auto', right:'auto',
        top:'auto', bottom:'auto', order:String(order), maxWidth:'100%',
        boxSizing:'border-box', flexShrink:'0'});
      container().append(element);
    },
    position(bounds) {
      const host = container();
      const left = Math.max(0, bounds?.x || 0);
      const bottom = bounds ? Math.max(0, innerHeight - bounds.y - bounds.height) : 0;
      host.style.left = (left + 12) + 'px';
      host.style.bottom = (bottom + 12) + 'px';
      host.style.maxWidth = Math.max(0, Math.min(innerWidth - left, bounds?.width ?? innerWidth) - 24) + 'px';
      host.style.maxHeight = Math.max(0, Math.min(innerHeight - bottom, bounds?.height ?? innerHeight) - 24) + 'px';
    },
  };
})();
