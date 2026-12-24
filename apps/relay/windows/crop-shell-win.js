import { cropBackgroundRGB } from './crop-background.js';
import { WindowsTitlebarMenu } from '../../../js/nicotine/titlebar-menu/windows.js';
import { setWindowIcon } from '../../../js/nicotine/icon-windows.js';
import { cropShellMenu, cropShellAction } from './crop-shell-menu.js';

let nextShell = 0;

// One WebView2 controller moves between two native windows. The crop HWND
// survives desktop presentation, including its position and minimized state.
export class WindowsCropShell {
  constructor(viewer) {
    this.viewer = viewer;
    this.user = viewer.adapter.remoteUser;
    this.desktop = viewer.window;
    for (const name of ['resizeWindow', 'setTopmost', 'setTitle', 'minimize', 'isMinimized', 'raise', 'showWithoutActivation', 'beginDrag']) {
      const original = viewer[name];
      viewer[name] = (...args) => this.active ? this[name](...args) : original?.(...args);
    }
    const dispose = viewer.dispose;
    viewer.dispose = () => { this.close(); dispose?.(); };
  }
  create(crop) {
    const {viewer, user} = this;
    this.crop = crop;
    this.className = viewer.wide('RelayCropShell' + ++nextShell);
    this.instance = viewer.kernel.ptr.GetModuleHandleW(null);
    this.procedure = Native.callback.i64(null, Native.u32(0), Native.u64(0n), 0n,
      (window, message, word, parameter) => {
        if (message === 0x14) { this.paintBackground(window, Native.pointer(word)); return 1n; }
        if (message === 0x10) { crop.onClosed(); return 0n; }
        if (message === 5 || message === 0x47) {
          this.saveGeometry();
          if (this.active) this.fit();
        }
        if (message === 0x18 || message === 5 || message === 0x47) {
          if (this.active) viewer.refreshNativeVisibility?.();
        }
        if (message === 0x214 && crop.aspectRatio) { this.constrainResize(word, parameter); return 1n; }
        return user.i64.DefWindowProcW(window, Native.u32(message), word, parameter);
      });
    const windowClass = new ArrayBuffer(72), fields = new DataView(windowClass);
    fields.setBigUint64(8, Native.address(this.procedure), true);
    fields.setBigUint64(24, Native.address(this.instance), true);
    fields.setBigUint64(40, Native.address(user.ptr.LoadCursorW(null, 32512n)), true);
    fields.setBigUint64(64, Native.address(this.className), true);
    viewer.check(user.RegisterClassW(windowClass), 'Cannot register crop window');
    this.window = user.ptr.CreateWindowExW(0, this.className, viewer.wide(crop.title), Native.u32(0x00cf0000),
      crop.state.x ?? 80, crop.state.y ?? 80, crop.state.width, crop.state.height, null, 0n, this.instance, null);
    viewer.check(!Native.isNull(this.window), 'Cannot create crop window');
    setWindowIcon(this.window);
    viewer.adapter.configureNativeWindow(crop, this.window);
    this.menu = new WindowsTitlebarMenu(this.window, script => {
      if (this.active) viewer.evaluate(script);
    });
    const command = this.menu.command.bind(this.menu);
    this.menu.command = word => {
      if (this.active) return command(word);
      const index = (Number(word & 0xfff0n)-0x1000)/16;
      cropShellAction(this,index);
      if (index === 0 || index === 1) this.menu.caption.reopen();
      return true;
    };
  }
  paintBackground(window, context) {
    const [red, green, blue] = cropBackgroundRGB(this.viewer);
    const gdi = Native.library('gdi32.dll');
    const brush = gdi.ptr.CreateSolidBrush(red | green << 8 | blue << 16);
    try {
      const bounds = new Int32Array(4);
      this.user.GetClientRect(window, bounds.buffer);
      this.user.FillRect(context, bounds.buffer, brush);
    } finally { gdi.DeleteObject(brush); }
  }
  activate(crop) {
    if (this.active && this.crop === crop) return false;
    const restored = this.crop === crop && !!this.window;
    if (!restored) { this.close(); this.create(crop); }
    this.active = true;
    this.viewer.window = this.window;
    this.user.ShowWindow(this.desktop,0);
    this.reparent(this.window);
    if (restored) {
      const size = new Int32Array(4), scale = this.user.GetDpiForWindow(this.window) / 96;
      this.user.GetClientRect(this.window, size.buffer);
      crop.initialContent = {width:Math.round(size[2]/scale), height:Math.round(size[3]/scale)};
      crop.contentSize = {...crop.initialContent};
    }
    if (this.viewer.sourceMenuText) this.menu.receive(this.viewer.sourceMenuText);
    return restored;
  }
  deactivate(keep) {
    if (!this.active) return;
    this.active = false;
    this.viewer.window = this.desktop;
    this.reparent(this.desktop);
    // Keep the shell visible and stationary while its decoder is in the desktop.
    if (keep) {
      this.menu.receive(cropShellMenu(this));
      this.user.InvalidateRect(this.window, null, 1);
    }
    else this.close();
  }
  reparent(window) {
    const {controller, call} = this.viewer.relayBrowser;
    call(controller, 22, window); // ICoreWebView2Controller::put_ParentWindow
    this.fit();
  }
  fit() {
    const {controller, call} = this.viewer.relayBrowser;
    const bounds = new Int32Array(4);
    this.user.GetClientRect(this.active ? this.window : this.desktop, bounds.buffer);
    call(controller, 6, bounds.buffer); // put_Bounds
    call(controller, 23); // NotifyParentWindowPositionChanged
  }
  saveGeometry() {
    if (!this.window || this.user.IsIconic(this.window) || this.user.IsZoomed(this.window)) return;
    const bounds = new Int32Array(4);
    if (!this.user.GetWindowRect(this.window, bounds.buffer)) return;
    const frame = [bounds[0],bounds[1],bounds[2]-bounds[0],bounds[3]-bounds[1]];
    Object.assign(this.crop.state,{x:frame[0],y:frame[1],width:frame[2],height:frame[3]});
    if (!this.crop.initialContent) { this.crop.recordWindowGeometry(frame); this.crop.save(); }
  }
  constrainResize(word, parameter) {
    const proposed = new Int32Array(4), current = new Int32Array(4), client = new Int32Array(4);
    const {viewer,user} = this;
    viewer.libc.ptr.memcpy(proposed.buffer,Native.pointer(parameter),16n);
    user.GetWindowRect(this.window,current.buffer); user.GetClientRect(this.window,client.buffer);
    const oldWidth=current[2]-current[0], oldHeight=current[3]-current[1];
    const [width,height]=viewer.fitVideoFrame(proposed[2]-proposed[0],proposed[3]-proposed[1],
      oldWidth,oldHeight,oldWidth-client[2],oldHeight-client[3],this.crop.aspectRatio);
    if ([1,4,7].includes(Number(word))) proposed[0]=proposed[2]-width;
    else proposed[2]=proposed[0]+width;
    if ([3,4,5].includes(Number(word))) proposed[1]=proposed[3]-height;
    else proposed[3]=proposed[1]+height;
    viewer.libc.ptr.memcpy(Native.pointer(parameter),proposed.buffer,16n);
  }
  resizeWindow(width,height) { this.user.SetWindowPos(this.window,0n,0,0,width,height,0x16); }
  setTopmost(value) { this.user.SetWindowPos(this.window,value ? -1n : -2n,0,0,0,0,3); }
  setTitle(title) { this.user.SetWindowTextW(this.window,this.viewer.wide(title)); }
  minimize() { this.user.ShowWindow(this.window,6); }
  isMinimized() { return !!this.user.IsIconic(this.window); }
  raise() { this.user.ShowWindow(this.window,this.isMinimized() ? 9 : 5); this.user.SetForegroundWindow(this.window); }
  showWithoutActivation() { this.user.ShowWindow(this.window,this.isMinimized() ? 4 : 8); }
  beginDrag() { this.user.ReleaseCapture(); this.user.PostMessageW(this.window,0xa1,2n,0n); }
  about() { this.user.MessageBoxW(this.window,this.viewer.wide(this.viewer.aboutText),this.viewer.wide('About Relay'),0x40); }
  close(crop = this.crop) {
    if (!this.window || this.crop !== crop) return;
    if (this.active) this.deactivate(true);
    this.menu.close();
    this.user.DestroyWindow(this.window);
    this.user.UnregisterClassW(this.className,this.instance);
    this.window = null; this.crop = null;
  }
}
