import { WindowsTitlebarMenu } from '../../../js/nicotine/titlebar-menu/windows.js';
import { publishNativeVisibility } from './viewer-visibility.js';

// App-owned hook keeps the shared WebView2 host and its existing controller.
export function installSourceCropMenu(viewer) {
  const user=viewer.adapter.remoteUser, window=viewer.window;
  const menu=new WindowsTitlebarMenu(window,script=>viewer.evaluate(script));
  const visibility = force => publishNativeVisibility(viewer,
    Boolean(user.IsWindowVisible(viewer.window)) && !user.IsIconic(viewer.window),force);
  viewer.refreshNativeVisibility = () => visibility(true);
  let previous=0n;
  const procedure=Native.callback.i64(null,Native.u32(0),Native.u64(0n),0n,(handle,message,word,parameter)=>{
    if (message===0x10 && viewer.sourceCrop) { viewer.sourceCrop.onClosed(); return 0n; }
    // The framework's geometry callbacks close over this desktop HWND. While
    // the browser lives in a crop, only its shell may size or save that view.
    if (viewer.cropShell?.active && (message===5 || message===0x47))
      return user.i64.DefWindowProcW(handle,Native.u32(message),word,parameter);
    const result=user.i64.CallWindowProcW(previous,handle,message,word,parameter);
    if (!viewer.cropShell?.active && (message===5 || message===0x18 || message===0x47 || message===0x113)) visibility(false);
    return result;
  });
  previous=user.i64.SetWindowLongPtrW(window,-4,procedure);
  viewer.winSourceMenu={menu,procedure,previous};
  const dispose=viewer.dispose;
  let disposed=false;
  viewer.dispose=()=>{
    if (disposed) return;
    disposed=true;
    user.i64.SetWindowLongPtrW(window,-4,previous);
    menu.close(); dispose?.();
  };
}
