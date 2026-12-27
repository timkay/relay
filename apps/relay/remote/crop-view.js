(() => {
  const canvas = document.getElementById('desktop'), menu = document.getElementById('menu');
  const status = document.getElementById('status');
  const host = (action, values = {}) => {
    const text = JSON.stringify({action,...values});
    if (window.webkit?.messageHandlers?.windowAction) window.webkit.messageHandlers.windowAction.postMessage(text);
    else window.chrome?.webview.postMessage(text);
  };
  let consumer, crop, frame, buttons = 0;
  const keyboard = new window.RelayKeyboard(() => consumer && ({
    key:(symbol,down)=>consumer.send({key:{symbol,down}}),
    release:()=>consumer.send({release:true}),
  }), () => host('close'));
  function fit() {
    if (!crop) return;
    frame = window.RelayCrops.placement(crop, innerWidth, innerHeight);
    Object.assign(canvas.style, {left:frame.x+'px',top:frame.y+'px',width:frame.width+'px',height:frame.height+'px'});
  }
  function pointer(event) {
    if (!consumer || consumer.unavailable) return;
    const point = window.RelayCrops.pointer(crop, frame, event.clientX, event.clientY);
    consumer.send({pointer:{...point,buttons}});
  }
  canvas.onpointerdown = event => {
    if (![0,1,2].includes(event.button)) return;
    event.preventDefault(); canvas.focus(); canvas.setPointerCapture(event.pointerId);
    buttons |= [1,2,4][event.button]; pointer(event);
  };
  canvas.onpointermove = event => { if (event.isTrusted) pointer(event); };
  canvas.onpointerup = event => {
    buttons &= ~[1,2,4][event.button]; pointer(event);
    if (!buttons && canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  };
  canvas.onlostpointercapture = () => { if (buttons) { buttons=0; keyboard.release(); } };
  canvas.onpointercancel = () => { buttons=0; keyboard.release(); };
  canvas.oncontextmenu = event => event.preventDefault();
  canvas.onwheel = event => {
    if (!consumer || consumer.unavailable) return;
    event.preventDefault(); pointer(event);
    consumer.send({wheel:{x:event.deltaX,y:event.deltaY,mode:event.deltaMode}});
  };
  for (const type of ['keydown','keyup','keypress']) document.addEventListener(type,event=>{
    if (document.activeElement === canvas) keyboard.event(event);
  },true);
  window.addEventListener('blur',()=>{ buttons=0; keyboard.release(); });
  window.addEventListener('resize',()=>{
    fit(); host('crop-viewport',{viewport:{width:innerWidth,height:innerHeight,pixelRatio:devicePixelRatio || 1}});
  });
  document.getElementById('menu-button').onclick = () => {
    buttons=0; keyboard.release();
    menu.hidden = !menu.hidden;
    document.getElementById('menu-button').setAttribute('aria-expanded',String(!menu.hidden));
  };
  for (const button of menu.querySelectorAll('button')) button.onclick = () => {
    menu.hidden=true; document.getElementById('menu-button').setAttribute('aria-expanded','false');
    if (button.id === 'about') window.nicotineAbout?.show();
    else host(button.id);
  };
  window.relayCropReceive = message => {
    if (message.init && !consumer) {
      crop=message.init.bounds;
      consumer=new window.RelayCropStream.Consumer(message.init.url,crop,canvas);
      const receive=consumer.socket.onmessage;
      consumer.socket.onmessage=event=>{
        receive(event);
        if (!consumer.unavailable && !consumer.offset) consumer.presented=true;
        status.hidden=consumer.presented && !consumer.unavailable;
        if (consumer.unavailable) status.textContent='Crop is outside the current remote desktop';
      };
      consumer.socket.onclose=()=>{ keyboard.release(); status.textContent='Remote connection closed'; status.hidden=false; };
      fit(); canvas.focus();
    }
    if (message.settings) {
      document.getElementById('top').disabled=!message.settings.topSupported;
      for (const key of ['top','startup']) document.getElementById(key).setAttribute('aria-checked',String(message.settings[key]));
    }
  };
  host('crop-loaded',{viewport:{width:innerWidth,height:innerHeight,pixelRatio:devicePixelRatio || 1}});
})();
