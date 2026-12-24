import { cropBackgroundRGB } from './crop-background.js';
import { inactiveMacHover } from '../../../js/nicotine/hover/mac.js';
import { macDocumentMenu } from '../../../js/nicotine/titlebar-menu/mac.js';
import { cropShellMenu, cropShellAction } from './crop-shell-menu.js';

function object(pointer) {
  const value = Native.objc(pointer);
  Object.defineProperty(value,'handle',{value:pointer});
  return value;
}

const rectangle = [['f64','f64'],['f64','f64']];
let nextShell = 0;

// Keep the AppKit crop window alive while its one WKWebView renders the desktop.
// The original framework window remains the desktop and owns browser disposal.
export class MacCropShell {
  constructor(viewer) {
    this.viewer = viewer;
    this.desktop = viewer.window;
    this.desktopDelegate = object(this.desktop).ptr.delegate();
    this.objc = Native.library('/usr/lib/libobjc.A.dylib');
    const content = object(object(this.desktop).ptr.contentView());
    this.desktopContent = content.handle;
    const views = object(content.ptr.subviews());
    const webClass = this.objc.ptr.objc_getClass('WKWebView');
    for (let index=0n; index<views.u64.count(); index++) {
      const view = views.ptr['objectAtIndex:'](index);
      if (object(view).i8['isKindOfClass:'](webClass)) { this.web = object(view); break; }
    }
    viewer.check(!!this.web, 'Cannot find crop WebView');
    for (const name of ['resizeWindow','setTopmost','setTitle','minimize','isMinimized','raise','showWithoutActivation','beginDrag']) {
      const original = viewer[name];
      viewer[name] = (...args) => this.active ? this[name](...args) : original?.(...args);
    }
    const dispose = viewer.dispose;
    viewer.dispose = () => { this.close(); dispose?.(); };
  }
  create(crop) {
    this.crop = crop;
    // Reuse the app's NSWindow subclass so native keyboard handling and first
    // click activation remain identical to the desktop host.
    const windowClass = object(this.objc.ptr.object_getClass(this.desktop));
    this.window = object(object(windowClass.ptr.alloc()).ptr['initWithContentRect:styleMask:backing:defer:'](
      Native.struct(rectangle,new Float64Array([0,0,crop.state.width,crop.state.height]).buffer),15n,2n,false));
    this.window.void['setReleasedWhenClosed:'](false);
    this.window.void['setCollectionBehavior:'](128n);
    const original = object(this.desktop);
    this.window.void['setMinSize:'](Native.struct(['f64','f64'],original.minSize.returns(['f64','f64'])()));
    this.window.void['setTitle:'](original.ptr.title());
    this.paintBackground();
    this.callbacks = [];
    const delegateClass = this.objc.ptr.objc_allocateClassPair(this.objc.ptr.objc_getClass('NSObject'),
      'RelayCropWindowDelegate' + ++nextShell,0n);
    this.viewer.check(!Native.isNull(delegateClass),'Cannot create crop delegate');
    const methods = [
      ['windowShouldClose:','u8','B@:@',() => { crop.onClosed(); return 0; }],
      ['windowDidMove:','void','v@:@',() => this.saveGeometry()],
      ['windowDidResize:','void','v@:@',() => { this.constrainResize(); this.saveGeometry(); }],
      ['windowDidMiniaturize:','void','v@:@',() => this.visibility()],
      ['windowDidDeminiaturize:','void','v@:@',() => this.visibility()],
      ['windowDidBecomeKey:','void','v@:@',() => {
        this.viewer.adapter.application.void['setMainMenu:'](this.menuBar.handle);
        if (this.active) this.viewer.evaluate('window.nicotineInactiveHover?.(null)');
      }],
      ['performDocumentMenu:','void','v@:@',(_self,_selector,sender) =>
        this.menu.activate(Number(object(sender).i64.tag()))],
      ['showDocumentMenu:','void','v@:@',() => this.menuApp.showDockMenu()]

    ];
    for (const [name,result,encoding,handler] of methods) {
      const callback = Native.callback.returns(result)(null,null,null,handler);
      this.callbacks.push(callback);
      this.viewer.check(this.objc.u8.class_addMethod(delegateClass,this.objc.ptr.sel_registerName(name),callback,encoding),
        'Cannot install crop delegate ' + name);
    }
    this.objc.void.objc_registerClassPair(delegateClass);
    this.delegate = object(object(delegateClass).ptr.new());
    this.window.void['setDelegate:'](this.delegate.handle);
    this.createMenu();
  }
  paintBackground() {
    const [red, green, blue] = cropBackgroundRGB(this.viewer);
    const color = object(object(this.objc.ptr.objc_getClass('NSColor')).ptr[
      'colorWithSRGBRed:green:blue:alpha:'](red / 255.0, green / 255.0, blue / 255.0, 1.0));
    const content = object(this.window.ptr.contentView());
    content.void['setWantsLayer:'](true);
    object(content.ptr.layer()).void['setBackgroundColor:'](color.ptr.CGColor());
  }
  subclass(parent,name,methods) {
    const type = this.objc.ptr.objc_allocateClassPair(this.objc.ptr.objc_getClass(parent),name + ++nextShell,0n);
    this.viewer.check(!Native.isNull(type),'Cannot create ' + name);
    for (const [selector,result,args,encoding,handler] of methods) {
      const callback = Native.callback.returns(result)(null,null,...args,handler);
      this.callbacks.push(callback);
      this.viewer.check(this.objc.u8.class_addMethod(type,this.objc.ptr.sel_registerName(selector),callback,encoding),
        'Cannot install ' + selector);
    }
    this.objc.void.objc_registerClassPair(type);
    return object(type);
  }
  createMenu() {
    const cls = name => object(this.objc.ptr.objc_getClass(name));
    const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);
    this.menuApp = {title:this.crop.title,decorated:true,evaluate:script => {
      const action = /^window\.nicotineTitlebar\?\.activate\((\d+)\);$/.exec(script);
      if (action) cropShellAction(this,Number(action[1]));
    }};
    this.menu = macDocumentMenu(this.menuApp,{object,cls,text,
      sel:name => this.objc.ptr.sel_registerName(name),delegate:this.delegate,
      content:object(this.window.ptr.contentView()),window:this.window,
      rectangle:(...values) => Native.struct(rectangle,new Float64Array(values).buffer),
      rectangleType:rectangle,subclass:this.subclass.bind(this)});
    // Keep the standard Edit menu and its responder-chain shortcuts.
    this.menuBar = object(object(this.viewer.adapter.application.ptr.mainMenu()).ptr.copy());
    this.menu.bindApplicationMenu(object(this.menuBar.ptr['itemAtIndex:'](0n)));
    this.menu.receive(cropShellMenu(this));
  }
  attachHover() {
    // The framework's existing tracking area follows the WebView but still
    // refers to the desktop window. Temporarily replace only that area.
    const areas = object(this.web.ptr.trackingAreas());
    for (let index=0n; index<areas.u64.count(); index++) {
      const area = object(areas.ptr['objectAtIndex:'](index));
      const owner = area.ptr.owner();
      if (Native.isNull(owner)) continue;
      const name = this.objc.str.class_getName(this.objc.ptr.object_getClass(owner));
      if (!name.startsWith('NicotineInactiveHover')) continue;
      area.ptr.retain(); this.desktopHoverArea = area;
      this.web.void['removeTrackingArea:'](area.handle);
      break;
    }
    if (this.hover) {
      this.web.void['addTrackingArea:'](this.cropHoverArea.handle);
      return;
    }
    this.hover = inactiveMacHover({app:this.viewer,web:this.web,window:this.window,
      application:this.viewer.adapter.application,object,
      cls:name => object(this.objc.ptr.objc_getClass(name)),
      rectangle:(...values) => Native.struct(rectangle,new Float64Array(values).buffer),
      subclass:(parent,_name,methods) => this.subclass(parent,'RelayCropInactiveHover',methods)});
    const attached = object(this.web.ptr.trackingAreas());
    for (let index=0n; index<attached.u64.count(); index++) {
      const area = object(attached.ptr['objectAtIndex:'](index)), owner = area.ptr.owner();
      if (Native.isNull(owner)) continue;
      if (!this.objc.str.class_getName(this.objc.ptr.object_getClass(owner)).startsWith('RelayCropInactiveHover')) continue;
      area.ptr.retain(); this.cropHoverArea = area; break;
    }
  }
  detachHover() {
    if (this.cropHoverArea) this.web.void['removeTrackingArea:'](this.cropHoverArea.handle);
    if (!this.desktopHoverArea) return;
    this.web.void['addTrackingArea:'](this.desktopHoverArea.handle);
    this.desktopHoverArea.void.release(); this.desktopHoverArea = null;
  }
  activate(crop) {
    if (this.active && this.crop === crop) return false;
    const restored = this.crop === crop && !!this.window;
    if (!restored) { this.close(); this.create(crop); }
    this.active = true;
    this.viewer.window = this.window.handle;
    // The hidden desktop's framework delegate saves its own frame into the
    // viewer state. Suspend those window callbacks while that state is a crop.
    // WebKit and the session timer retain their original delegate independently.
    object(this.desktop).void['setDelegate:'](null);
    object(this.desktop).void['orderOut:'](null);
    this.reparent(this.window.ptr.contentView());
    this.attachHover();
    if (restored) {
      const size = new Float64Array(object(this.window.ptr.contentView()).bounds.returns(rectangle)());
      crop.initialContent = {width:Math.round(size[2]),height:Math.round(size[3])};
      crop.contentSize = {...crop.initialContent};
    }
    return restored;
  }
  deactivate(keep) {
    if (!this.active) return;
    this.active = false;
    this.detachHover();
    this.viewer.window = this.desktop;
    object(this.desktop).void['setDelegate:'](this.desktopDelegate);
    this.reparent(this.desktopContent);
    if (keep) this.paintBackground();
    if (!keep) this.close();
  }
  reparent(parent) {
    // WKWebView remains retained by the original framework owner. Retain across
    // removeFromSuperview as well to make this transfer's ownership explicit.
    this.web.ptr.retain();
    this.web.void.removeFromSuperview();
    const content = object(parent);
    this.web.void['setFrame:'](Native.struct(rectangle,content.bounds.returns(rectangle)()));
    content.void['addSubview:'](this.web.handle);
    this.web.void.release();
  }
  visibility() { if (this.active) this.viewer.refreshNativeVisibility?.(); }
  saveGeometry() {
    if (!this.window || this.window.u8.isMiniaturized() || this.window.u8.isZoomed()) return;
    const frame = Array.from(new Float64Array(this.window.frame.returns(rectangle)())).map(Math.round);
    Object.assign(this.crop.state,{x:frame[0],y:frame[1],width:frame[2],height:frame[3]});
    if (!this.crop.initialContent) { this.crop.recordWindowGeometry(frame); this.crop.save(); }
  }
  constrainResize() {
    if (!this.window || this.resizing || !this.crop.aspectRatio || this.window.u8.isZoomed()) return;
    const frame = new Float64Array(this.window.frame.returns(rectangle)());
    const content = new Float64Array(object(this.window.ptr.contentView()).bounds.returns(rectangle)());
    const [width,height] = this.viewer.fitVideoFrame(frame[2],frame[3],this.crop.state.width,this.crop.state.height,
      frame[2]-content[2],frame[3]-content[3],this.crop.aspectRatio);
    if (width === frame[2] && height === frame[3]) return;
    this.resizing = true;
    this.resizeWindow(width,height);
    this.resizing = false;
  }
  resizeWindow(width,height) {
    const frame = new Float64Array(this.window.frame.returns(rectangle)());
    this.window.void['setFrame:display:'](Native.struct(rectangle,
      new Float64Array([frame[0],frame[1]+frame[3]-height,width,height]).buffer),true);
  }
  setTopmost(value) { this.window.void['setLevel:'](value ? 3n : 0n); }
  setTitle(title) {
    const string = object(this.objc.ptr.objc_getClass('NSString')).ptr['stringWithUTF8String:'](title);
    this.window.void['setTitle:'](string);
  }
  minimize() { this.window.void['miniaturize:'](null); }
  isMinimized() { return !!this.window.u8.isMiniaturized(); }
  raise() {
    this.window.void['deminiaturize:'](null);
    this.window.void['makeKeyAndOrderFront:'](null);
    this.viewer.adapter.application.void['activateIgnoringOtherApps:'](true);
  }
  showWithoutActivation() { this.window.void.orderFrontRegardless(); }
  beginDrag() { this.window.void['performWindowDragWithEvent:'](this.viewer.adapter.application.ptr.currentEvent()); }
  about() {
    const cls = name => object(this.objc.ptr.objc_getClass(name));
    const text = value => cls('NSString').ptr['stringWithUTF8String:'](value);
    const alert = object(cls('NSAlert').ptr.new());
    try {
      alert.void['setMessageText:'](text('About Relay'));
      alert.void['setInformativeText:'](text(this.viewer.aboutText));
      alert.i64.runModal();
    } finally { alert.void.release(); }
  }
  close(crop = this.crop) {
    if (!this.window || this.crop !== crop) return;
    if (this.active) this.deactivate(true);
    this.hover?.close(); this.hover = null;
    this.cropHoverArea?.void.release(); this.cropHoverArea = null;
    this.menu.close();
    this.menuBar.void.release();
    this.window.void['setDelegate:'](null);
    this.window.void.close();
    this.window.void.release();
    this.delegate.void.release();
    this.window = null; this.crop = null;
  }
}
