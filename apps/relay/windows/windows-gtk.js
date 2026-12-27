import { installX11ErrorTrace } from './x11-error-trace.js';
import { GtkStyledWindow } from '../../../js/nicotine/styled-window/gtk.js';
import { WaylandEdges } from './edges-wayland.js';
import { layerShellAvailable } from '../../../js/nicotine/layer-shell-linux.js';
import { prepareKeyboardPriority } from '../../../js/nicotine/input/keyboard-priority-x11.js';
import { GtkWebViewAdapter } from '../../../js/nicotine/webview-gtk.js';
import { enableVideoTracks } from '../../../js/nicotine/media/webkit-gtk.js';
import { publishNativeVisibility } from './viewer-visibility.js';
import { GtkCropShells } from './crop-shells-gtk.js';

// App-owned auxiliary GTK windows; they share the main GTK event loop.
export class GtkRelayWindows extends GtkWebViewAdapter {
  cropNativeSizeControl = true;
  constructor(app) {
    super();
    this.app = app;
    app.x11ErrorTrace ??= installX11ErrorTrace(app);
    this.gtk = Native.library('libgtk-3.so.0');
    this.gdk = Native.library('libgdk-3.so.0');
    this.objects = Native.library('libgobject-2.0.so.0');
    this.glib = Native.library('libglib-2.0.so.0');
    this.callbacks = [];
    this.strips = [];
    this.edgeWindows = new Map();
  }
  x11Display() {
    if (this.remoteDisplay) return this.remoteDisplay;
    const display = this.gdk.ptr.gdk_display_get_default();
    if (this.objects.str.g_type_name_from_instance(display).includes('X11')) return display;
    const name = this.app.environment('DISPLAY');
    if (!name) throw Error('Qt remote viewers require an XWayland display.');
    const remote = this.gdk.ptr.gdk_display_open(name);
    if (Native.isNull(remote)) throw Error('Cannot open the remote viewer XWayland display.');
    if (!this.objects.str.g_type_name_from_instance(remote).includes('X11')) {
      this.gdk.void.gdk_display_close(remote);
      throw Error('Remote viewer display is not X11.');
    }
    this.remoteDisplay = remote;
    return remote;
  }
  connect(object, signal, result, arguments_, handler) {
    const callback = Native.callback.returns(result)(...arguments_, this.app.guarded(handler, result === 'void' ? undefined : 0));
    this.callbacks.push(callback);
    this.objects.u64.g_signal_connect_data(object, signal, callback, null, undefined, 0);
  }
  hideEdges() {
    for (const strip of this.edgeWindows.values()) if (strip.visible) {
      strip.visible = false;
      this.gtk.void.gtk_widget_hide(strip.window);
    }
    this.strips = [];
  }
  setEdges(edges, sleeping = []) {
    // Tile ordering is irrelevant to the four screen edges.
    edges = ['left', 'right', 'top', 'bottom'].filter(edge => edges.includes(edge));
    if (!edges.length) {
      if (this.edgeSignature === '') return;
      this.app.edgeDwell.cancel();
      this.hideEdges();
      this.waylandEdges?.setEdges([], [0, 0]);
      this.edgeSignature = '';
      return;
    }
    const display = this.gdk.ptr.gdk_display_get_default();
    const type = this.objects.str.g_type_name_from_instance(display);
    const wayland = type.includes('Wayland');
    const surface = this.gtk.ptr.gtk_widget_get_window(this.app.window);
    const monitor = this.gdk.ptr.gdk_display_get_monitor_at_window(display, surface);
    const geometry = new Int32Array(4);
    this.gdk.void.gdk_monitor_get_geometry(monitor, geometry.buffer);
    const [x, y, width, height] = geometry;
    this.layerShellSupported ??= layerShellAvailable(this.app);
    let screenName = '';
    if (this.layerShellSupported) {
      const screen = this.gdk.ptr.gdk_display_get_default_screen(display);
      const index = this.gdk.gdk_screen_get_monitor_at_window(screen, surface);
      const name = this.gdk.ptr.gdk_screen_get_monitor_plug_name(screen, index);
      if (!Native.isNull(name)) {
        try { screenName = this.app.libc.str.strncpy(new ArrayBuffer(256), name, 255n); }
        finally { this.glib.void.g_free(name); }
      }
    }
    const signature = JSON.stringify([edges, type, this.layerShellSupported, Array.from(geometry), screenName]);
    const colorsChanged = JSON.stringify(sleeping) !== JSON.stringify(this.sleepingEdges);
    this.sleepingEdges = sleeping;
    if (signature === this.edgeSignature && (!this.layerShellSupported || this.waylandEdges?.pid)) {
      if (colorsChanged) {
        if (this.layerShellSupported) this.waylandEdges.setEdges(edges, Array.from(geometry), screenName, sleeping);
        else for (const strip of this.edgeWindows.values()) if (strip.visible) this.gtk.void.gtk_widget_queue_draw(strip.window);
      }
      return;
    }
    this.app.edgeDwell.cancel();
    this.edgeMonitor = geometry;
    if (this.layerShellSupported) {
      this.hideEdges();
      (this.waylandEdges ??= new WaylandEdges(this.app)).setEdges(edges, Array.from(geometry), screenName, sleeping);
      this.edgeSignature = signature;
      return;
    }
    if (this.waylandEdges?.edges?.length) this.waylandEdges.setEdges([], [0, 0]);
    if (wayland) {
      this.hideEdges();
      this.edgeSignature = signature;
      this.app.notify({error: 'Screen-edge overlays require layer-shell and Quickshell on this Wayland desktop.'});
      return;
    }
    for (const [edge, strip] of this.edgeWindows) if (!edges.includes(edge) && strip.visible) {
      strip.visible = false;
      this.gtk.void.gtk_widget_hide(strip.window);
    }
    for (const edge of edges) {
      const bounds = [edge === 'right' ? x + width - 6 : x, edge === 'bottom' ? y + height - 6 : y,
        edge === 'left' || edge === 'right' ? 6 : width, edge === 'left' || edge === 'right' ? height : 6];
      let strip = this.edgeWindows.get(edge);
      if (!strip) {
        strip = this.createEdge(edge, display);
        this.edgeWindows.set(edge, strip);
      }
      const moved = !strip.bounds || strip.bounds.some((value, index) => value !== bounds[index]);
      strip.bounds = bounds;
      if (moved) {
        this.gtk.void.gtk_widget_set_size_request(strip.window, bounds[2], bounds[3]);
        this.gtk.void.gtk_window_resize(strip.window, bounds[2], bounds[3]);
        this.gtk.void.gtk_window_move(strip.window, bounds[0], bounds[1]);
      }
      if (moved || !strip.visible) strip.samplePointer();
      if (!strip.visible) {
        strip.visible = true;
        this.gtk.void.gtk_widget_show_all(strip.window);
      }
    }
    this.strips = edges.map(edge => this.edgeWindows.get(edge).window);
    this.edgeSignature = signature;
  }
  sampleSleepingEdges(now) {
    if (!this.strips.length || !this.sleepingEdges?.length || this.app.activeViewer ||
        now < (this.nextEdgeSample || 0)) return;
    this.nextEdgeSample = now + 100;
    if (!Native.isNull(this.gtk.ptr.gtk_grab_get_current())) return;
    const display = this.gdk.ptr.gdk_display_get_default();
    const seat = this.gdk.ptr.gdk_display_get_default_seat(display);
    const pointer = this.gdk.ptr.gdk_seat_get_pointer(seat);
    const root = this.gdk.ptr.gdk_get_default_root_window();
    const coords = this.edgeCoords ??= [new Int32Array(1), new Int32Array(1), new Uint32Array(1)];
    this.gdk.ptr.gdk_window_get_device_position(root, pointer, ...coords.map(value => value.buffer));
    const [px,py,buttons] = coords.map(value => value[0]);
    const [left,top,width,height] = this.edgeMonitor;
    if (px >= left+6 && px < left+width-6 && py >= top+6 && py < top+height-6) {
      for (const edge of this.sleepingEdges) this.edgeWindows.get(edge).initialInside = false;
      this.app.edgeDwell.leave(px-left,py-top,width,height);
      return;
    }
    // A pointer can reach the monitor boundary without crossing the XWayland surface.
    for (const edge of this.sleepingEdges) {
      const strip = this.edgeWindows.get(edge);
      if (!strip?.visible) continue;
      const [x,y,w,h] = strip.bounds;
      if (px >= x && px < x+w && py >= y && py < y+h) strip.enter(buttons);
    }
  }
  createEdge(edge, display) {
    const window = this.gtk.ptr.gtk_window_new(1);
    const strip = {window, visible:false, bounds:null, initialInside:false};
    this.gtk.void.gtk_window_set_title(window, 'Relay edge · ' + edge);
    this.gtk.void.gtk_window_set_decorated(window, 0);
    this.gtk.void.gtk_window_set_accept_focus(window, 0);
    this.gtk.void.gtk_window_set_focus_on_map(window, 0);
    this.gtk.void.gtk_window_set_keep_above(window, 1);
    const pointerX = new Int32Array(1), pointerY = new Int32Array(1);
    const readPointer = () => {
      const seat = this.gdk.ptr.gdk_display_get_default_seat(display);
      this.gdk.void.gdk_device_get_position(this.gdk.ptr.gdk_seat_get_pointer(seat), null, pointerX.buffer, pointerY.buffer);
    };
    strip.samplePointer = () => {
      readPointer();
      const [x, y, width, height] = strip.bounds;
      strip.initialInside = pointerX[0] >= x && pointerX[0] < x + width && pointerY[0] >= y && pointerY[0] < y + height;
    };
    this.connect(window, 'map-event', 'i32', [null, null, null], () => {
      // Re-sample after mapping: the returning remote may have owned the pointer
      // when the strip was first shown. Remapping beneath it is not entry.
      strip.samplePointer(); return 0;
    });
    this.gtk.void.gtk_widget_add_events(window, 4096 | 8192 | 4 | 32768);
    const modifiers = new Uint32Array(1);
    strip.enter = buttons => {
      if (strip.visible && !strip.initialInside && !this.app.activeViewer && !(buttons & 0x1f00)) {
        strip.initialInside = true;
        this.app.edgeDwell.enter(edge, () => {
          if (strip.visible && !this.app.activeViewer) this.app.pendingEdge = edge;
        });
      }
    };
    const activate = (_window, event) => {
      this.gdk.gdk_event_get_state(event, modifiers.buffer);
      strip.enter(modifiers[0]);
      return 1;
    };
    this.connect(window, 'enter-notify-event', 'i32', [null, null, null], activate);
    this.connect(window, 'motion-notify-event', 'i32', [null, null, null], activate);
    const rootX = new Float64Array(1), rootY = new Float64Array(1);
    this.connect(window, 'leave-notify-event', 'i32', [null, null, null], (_window, event) => {
      strip.initialInside = false;
      if (this.app.edgeDwell.target != null) {
        const [x, y, width, height] = this.edgeMonitor;
        if (this.gdk.gdk_event_get_root_coords(event, rootX.buffer, rootY.buffer)) {
          this.app.edgeDwell.leave(rootX[0] - x, rootY[0] - y, width, height);
        } else {
          readPointer();
          this.app.edgeDwell.leave(pointerX[0] - x, pointerY[0] - y, width, height);
        }
      }
      return 1;
    });
    const cairo = this.cairo ??= Native.library('libcairo.so.2');
    this.connect(window, 'draw', 'i32', [null, null, null], (_widget, context) => {
      if (this.sleepingEdges.includes(edge)) cairo.void.cairo_set_source_rgb(context, 1.0, 0.584, 0.0);
      else cairo.void.cairo_set_source_rgb(context, 1.0, 0.231, 0.188);
      cairo.void.cairo_paint(context); return 1;
    });
    return strip;
  }
  createCropHeader(viewer, window) {
    const gtk = this.gtk;
    const header = gtk.ptr.gtk_header_bar_new();
    gtk.void.gtk_header_bar_set_title(header, viewer.title);
    gtk.void.gtk_header_bar_set_show_close_button(header, 1);
    gtk.void.gtk_window_set_titlebar(window, header);
    viewer.cropHeader = header;
    const style = gtk.ptr.gtk_css_provider_new();
    const css = '.relay-crop-header, .relay-crop-header:backdrop { background: #000; color: #fff; } ' +
      '.relay-crop-header button, .relay-crop-header button:backdrop { background: transparent; color: #fff; border: 0; box-shadow: none; } ' +
      '.relay-crop-header button:hover { background: #222; } ' +
      '.relay-crop-header button:disabled { color: #888; } ' +
      '.relay-crop-header button:checked { background: #36554f; color: #fff; } ' +
      '.relay-display-modes { border: 1px solid #666; border-radius: 4px; } ' +
      '.relay-display-modes button { border-radius: 0; margin: 0; padding: 3px 6px; min-height: 20px; } ' +
      '.relay-display-modes button:first-child { border-radius: 3px 0 0 3px; } ' +
      '.relay-display-modes button:last-child { border-radius: 0 3px 3px 0; }';
    this.app.check(gtk.gtk_css_provider_load_from_data(style, css, -1n, null), 'Cannot style crop titlebar');
    gtk.void.gtk_style_context_add_class(gtk.ptr.gtk_widget_get_style_context(header), 'relay-crop-header');
    gtk.void.gtk_style_context_add_provider_for_screen(gtk.ptr.gtk_widget_get_screen(header), style, 600);
    this.objects.void.g_object_unref(style);
    const displayModes = gtk.ptr.gtk_box_new(0,0);
    gtk.void.gtk_widget_set_valign(displayModes,3);
    gtk.void.gtk_style_context_add_class(gtk.ptr.gtk_widget_get_style_context(displayModes),'relay-display-modes');
    viewer.displayModeButtons = {};
    for (const [mode,size,title] of [['local',16,'Local: request remote resolution matching the window'],
      ['fit',12,'Fit: scale the existing desktop to the window']]) {
      const button = gtk.ptr.gtk_toggle_button_new();
      const image = gtk.ptr.gtk_image_new_from_icon_name('video-display-symbolic',1);
      gtk.void.gtk_image_set_pixel_size(image,size);
      gtk.void.gtk_button_set_image(button,image);
      gtk.void.gtk_widget_set_size_request(button,30,-1);
      gtk.void.gtk_widget_set_tooltip_text(button,title);
      gtk.void.gtk_widget_set_can_focus(button,0);
      gtk.void.gtk_box_pack_start(displayModes,button,0,0,0);
      viewer.displayModeButtons[mode] = button;
      this.connect(button,'clicked','void',[null,null],() => {
        if (!viewer.updatingDisplayMode) viewer.sourceCrop?.handleMessage(JSON.stringify({action:'display-mode',mode}));
      });
    }
    gtk.void.gtk_header_bar_pack_end(header,displayModes);
    viewer.displayModeControls = displayModes;
    const nativeSize = gtk.ptr.gtk_button_new_with_label('1:1');
    gtk.void.gtk_widget_set_tooltip_text(nativeSize,'Show crop at native resolution');
    gtk.void.gtk_widget_set_can_focus(nativeSize,0);
    gtk.void.gtk_header_bar_pack_end(header,nativeSize);
    this.connect(nativeSize,'clicked','void',[null,null],() => viewer.sourceCrop?.nativeSize());
    viewer.cropNativeSizeButton = nativeSize;
    return header;
  }
  bindViewerWindowInput(viewer, window) {
    const gtk = this.gtk;
    this.connect(window, 'delete-event', 'i32', [null, null, null], () => {
      if (viewer.cropShells?.isCropWindow(window)) viewer.cropShells.closeRequested();
      else if (Native.address(window) === Native.address(viewer.window)) viewer.onClosed();
      return 1;
    });
    for (const [signal, down] of [['key-press-event', true], ['key-release-event', false]]) {
      this.connect(window, signal, 'i32', [null, null, null], (_window, event) => {
        if (Native.address(window) !== Native.address(viewer.window) ||
            !viewer.remoteActive || !gtk.gtk_window_is_active(window)) return 0;
        const symbol = new Uint32Array(1), code = new Uint16Array(1), state = new Uint32Array(1);
        this.gdk.gdk_event_get_keyval(event, symbol.buffer);
        this.gdk.gdk_event_get_keycode(event, code.buffer);
        this.gdk.gdk_event_get_state(event, state.buffer);
        const escape = down && symbol[0] === 0xff1b && (state[0] & 5) === 5;
        if (escape && !viewer.cropSelecting) { viewer.keyboardEscape = true; return 1; }
        if (!viewer.keyboardCaptured) return 0;
        viewer.queueInput({symbol: symbol[0], code: 'x:' + code[0], down, modifiers:state[0]});
        return 1;
      });
    }
    this.connect(window, 'grab-broken-event', 'i32', [null, null, null], () => {
      if (Native.address(window) === Native.address(viewer.window)) viewer.setKeyboardCapture(false);
      return 0;
    });
  }
  openViewer(viewer) {
    const gtk = this.gtk, webkit = this.webkit ??= Native.library('libwebkit2gtk-4.1.so.0');
    const jsc = this.jsc ??= Native.library('libjavascriptcoregtk-4.1.so.0');
    const window = gtk.ptr.gtk_window_new(0);
    viewer.window = window;
    viewer.minimize = () => gtk.void.gtk_window_iconify(viewer.window);
    viewer.isMinimized = () => {
      const surface = gtk.ptr.gtk_widget_get_window(viewer.window);
      return !Native.isNull(surface) && Boolean(this.gdk.gdk_window_get_state(surface) & 2);
    };
    gtk.void.gtk_window_set_title(window, viewer.title);
    gtk.void.gtk_window_set_decorated(window, Number(viewer.cropWindow === true));
    // Install the header before realization: GTK cannot replace a titlebar on
    // a realized window. Remote desktops hide it until their source is cropped.
    const header = this.createCropHeader(viewer, window);
    if (!viewer.cropWindow) {
      this.connect(window, 'window-state-event', 'i32', [null,null,null], () => {
        if (viewer.pendingCropWindow) this.applySourceCropWindow(viewer);
        return 0;
      });
      gtk.void.gtk_widget_set_no_show_all(header, true);
      gtk.void.gtk_widget_hide(header);
    }
    if (viewer.cropWindow) {
      viewer.setWindowBackend(this.objects.str.g_type_name_from_instance(this.gdk.ptr.gdk_display_get_default()));
      gtk.void.gtk_window_set_resizable(window, 1);
      const display = this.gdk.ptr.gdk_display_get_default();
      const monitor = this.gdk.ptr.gdk_display_get_monitor_at_point(display, viewer.state.x ?? 120, viewer.state.y ?? 120);
      const area = new Int32Array(4);
      this.gdk.void.gdk_monitor_get_workarea(monitor, area.buffer);
      const frame = viewer.placeWindow([viewer.state.x ?? area[0] + 80, viewer.state.y ?? area[1] + 80,
        viewer.state.width, viewer.state.height], Array.from(area));
      [viewer.state.x, viewer.state.y, viewer.state.width, viewer.state.height] = frame;
      if (viewer.windowCapabilities.restorePosition) gtk.void.gtk_window_move(window, frame[0], frame[1]);
    }
    const display = this.gdk.ptr.gdk_display_get_default();
    viewer.nativeWayland = this.objects.str.g_type_name_from_instance(display).includes('Wayland');
    // X11 overlays must cover panels/docks without being constrained to the
    // normal work area. Keyboard focus is explicitly granted on entry.
    if (!viewer.nativeWayland && !viewer.cropWindow) gtk.void.gtk_window_set_type_hint(window, 6); // GDK_WINDOW_TYPE_HINT_DOCK
    gtk.void.gtk_window_set_default_size(window, viewer.state.width, viewer.state.height);
    const visual = this.gdk.ptr.gdk_screen_get_rgba_visual(gtk.ptr.gtk_widget_get_screen(window));
    this.app.check(!Native.isNull(visual), 'Remote windows need a transparent desktop visual');
    gtk.void.gtk_widget_set_visual(window, visual);
    gtk.void.gtk_widget_set_app_paintable(window, 1);
    const context = webkit.ptr.webkit_web_context_new_ephemeral();
    const web = webkit.ptr.webkit_web_view_new_with_context(context);
    viewer.web = web;
    if (viewer.styledWindow) viewer.styledWindow.native = new GtkStyledWindow(viewer,window,web);
    viewer.beginDrag = (x,y) => gtk.void.gtk_window_begin_move_drag(viewer.window,1,
      Math.round(x),Math.round(y),gtk.u32.gtk_get_current_event_time());
    viewer.beginResize = edge => gtk.void.gtk_window_begin_resize_drag(viewer.window,
      {nw:0,n:1,ne:2,w:3,e:4,sw:5,s:6,se:7}[edge],1,0,0,gtk.u32.gtk_get_current_event_time());
    const visibility = force => {
      const activeWindow = viewer.window;
      const surface = this.gtk.ptr.gtk_widget_get_window(activeWindow);
      const state = Native.isNull(surface) ? 1 : this.gdk.gdk_window_get_state(surface);
      publishNativeVisibility(viewer,Boolean(this.gtk.gtk_widget_get_mapped(activeWindow)) && !(state & 3),force);
    };
    viewer.refreshNativeVisibility = () => visibility(true);
    gtk.void.gtk_widget_add_events(window,32768); // GDK_STRUCTURE_MASK: map/unmap/window state.
    for (const signal of ['focus-in-event','focus-out-event'])
      this.connect(window,signal,'i32',[null,null,null],() => {
        viewer.parent.logProtocol(viewer.computer,{event:'window-focus-observed',reason:signal});
        return 0;
      });
    for (const signal of ['map-event','unmap-event','window-state-event'])
      this.connect(window,signal,'i32',[null,null,null],() => { visibility(false); return 0; });
    viewer.setTopmost = value => gtk.void.gtk_window_set_keep_above(viewer.window, Number(value));
    if (viewer.cropWindow) {
      viewer.setTopmost = value => gtk.void.gtk_window_set_keep_above(window, Number(value && viewer.windowCapabilities.alwaysOnTop));
      viewer.state.top = viewer.state.top && viewer.windowCapabilities.alwaysOnTop;
      viewer.setTopmost(viewer.state.top);
      this.connect(window, 'configure-event', 'i32', [null,null,null], () => {
        const x = new Int32Array(1), y = new Int32Array(1), width = new Int32Array(1), height = new Int32Array(1);
        gtk.void.gtk_window_get_position(window, x.buffer, y.buffer);
        gtk.void.gtk_window_get_size(window, width.buffer, height.buffer);
        Object.assign(viewer.state, {width:width[0],height:height[0]});
        if (viewer.windowCapabilities.restorePosition) Object.assign(viewer.state,{x:x[0],y:y[0]});
        viewer.save(); return 0;
      });
      this.connect(web, 'size-allocate', 'void', [null,null,null], () => this.constrainCropWindow(viewer));
    }
    if (!viewer.cropWindow) {
      this.connect(window, 'configure-event', 'i32', [null,null,null], () => {
        if (viewer.cropShells?.crop === viewer.sourceCrop || !viewer.sourceCrop || viewer.sourceCrop.initialContent) return 0;
        if (viewer.windowedRemote && (gtk.gtk_window_is_maximized(window) || viewer.isMinimized())) return 0;
        const x=new Int32Array(1), y=new Int32Array(1), width=new Int32Array(1), height=new Int32Array(1);
        gtk.void.gtk_window_get_position(window,x.buffer,y.buffer);
        gtk.void.gtk_window_get_size(window,width.buffer,height.buffer);
        Object.assign(viewer.state,{x:x[0],y:y[0],width:width[0],height:height[0]});
        viewer.recordWindowGeometry([x[0],y[0],width[0],height[0]]); viewer.save(); return 0;
      });
      this.connect(web,'size-allocate','void',[null,null,null], () => {
        if (viewer.sourceCrop && (!viewer.cropShells || viewer.cropShells.active || viewer.sourceCrop.record.windowed)) {
          this.constrainCropWindow(viewer);
          if (!viewer.sourceCrop.initialContent) this.finishCropPlacement(viewer);
        }
      });
    }
    // Restore accelerated Zlib canvas drawing for the requested comparison;
    // ordinary VNC retains its software canvas path.
    if (viewer.computer.backend !== 'apple' || viewer.encodingChoice?.encoding === 'Zlib') {
      const settings = webkit.ptr.webkit_web_view_get_settings(web);
      const accelerated = viewer.encodingChoice?.encoding === 'Zlib' && this.app.gtkAccelerationAtStartup;
      try { webkit.void.webkit_settings_set_enable_2d_canvas_acceleration(settings, Number(accelerated)); }
      catch (_) { /* Older WebKit uses the canvas context's CPU preference. */ }
    }
    if (this.app.gtkAccelerationAtStartup) enableVideoTracks(webkit, web);
    this.objects.void.g_object_unref(context);
    webkit.void.webkit_web_view_set_background_color(web, new Float64Array(4).buffer);
    gtk.void.gtk_container_add(window, web);
    const manager = webkit.ptr.webkit_web_view_get_user_content_manager(web);
    this.connect(manager, 'script-message-received::windowAction', 'void', [null, null, null], (_manager, result) => {
      const text = jsc.ptr.jsc_value_to_string(webkit.ptr.webkit_javascript_result_get_js_value(result));
      try {
        const message = viewer.libc.str.strncpy(new ArrayBuffer(20001), text, 20000n);
        viewer.handleMessage(message);
      }
      finally { this.glib.void.g_free(text); }
    });
    this.app.check(webkit.webkit_user_content_manager_register_script_message_handler(manager, 'windowAction'), 'Cannot register remote window messages');
    this.connect(web, 'decide-policy', 'i32', [null, null, 0, null], (_web, decision, type) => {
      if (type === 0 || type === 1) {
        const action = webkit.ptr.webkit_navigation_policy_decision_get_navigation_action(decision);
        const uri = webkit.str.webkit_uri_request_get_uri(webkit.ptr.webkit_navigation_action_get_request(action));
        if (uri !== viewer.homeURL && uri !== 'about:blank') { webkit.void.webkit_policy_decision_ignore(decision); return 1; }
        // GTK defaults to autoplay without sound. Our trusted viewer must
        // resume remote audio after reconnect/fallback, as Qt and macOS do.
        const policies = webkit.ptr.webkit_website_policies_new_with_policies.variadic(1)('autoplay', 0, null);
        webkit.void.webkit_policy_decision_use_with_policies(decision, policies);
        this.objects.void.g_object_unref(policies);
        return 1;
      }
      return 0;
    });
    this.bindViewerWindowInput(viewer, window);
    // Receive right-button events before WebKit's default context-menu handling.
    // Queue alongside keys so Super-down, click and Super-up retain their order.
    for (const [signal, down] of [['button-press-event', true], ['button-release-event', false]]) {
      this.connect(web, signal, 'i32', [null, null, null], (_web, event) => {
        if (!viewer.remoteActive || !viewer.keyboardCaptured) return 0;
        const button = new Uint32Array(1);
        this.gdk.gdk_event_get_button(event, button.buffer);
        if (button[0] !== 3) return 0;
        const x = new Float64Array(1), y = new Float64Array(1), state = new Uint32Array(1);
        this.gdk.gdk_event_get_coords(event, x.buffer, y.buffer);
        this.gdk.gdk_event_get_state(event, state.buffer);
        viewer.queueInput({pointer: {x: x[0], y: y[0], down}});
        viewer.parent.logProtocol(viewer.computer, {event: 'native-right-button',
          reason: (down ? 'pressed' : 'released') + '; modifier mask ' + state[0]});
        return 1;
      });
    }
    let disposed = false;
    viewer.evaluate = script => {
      if (!disposed) webkit.void.webkit_web_view_evaluate_javascript(web, script, -1n, null, null, null, undefined, null);
    };
    viewer.dispose = () => {
      if (disposed) return;
      viewer.setKeyboardCapture(false);
      disposed = true;
      viewer.cropShells?.dispose();
      gtk.void.gtk_widget_destroy(window);
    };
    // Realize the WebView so it can authenticate while its native window stays hidden.
    gtk.void.gtk_widget_show_all(web);
    gtk.void.gtk_widget_realize(window);
    if (!viewer.cropWindow) this.allowKeyboardGrab(viewer, true);
    webkit.void.webkit_web_view_load_html(web, viewer.documentHTML, viewer.homeURL);
    if (viewer.cropWindow) gtk.void.gtk_widget_show_all(window);
  }
  prepareViewer(viewer) {
    viewer.supportsWindowSliding = viewer.windowCapabilities.restorePosition === true;
    const display = this.gdk.ptr.gdk_display_get_default();
    const monitor = this.gdk.ptr.gdk_display_get_monitor_at_window(display, this.gtk.ptr.gtk_widget_get_window(this.app.window));
    const bounds = new Int32Array(4);
    this.gdk.void.gdk_monitor_get_geometry(monitor, bounds.buffer);
    viewer.windowScale = this.gdk.gdk_monitor_get_scale_factor(monitor);
    if (viewer.nativeWayland) {
      // Wayland clients cannot position a top-level window globally. Ask the
      // compositor for fullscreen on the same output as the local Relay window.
      viewer.fullscreenMonitor = 0;
      for (let index = 0; index < this.gdk.gdk_display_get_n_monitors(display); index++) {
        if (Native.address(this.gdk.ptr.gdk_display_get_monitor(display, index)) === Native.address(monitor))
          viewer.fullscreenMonitor = index;
      }
    } else if (!viewer.wakePresented) this.fullscreenViewer(viewer, false);
    else this.gtk.void.gtk_window_fullscreen(viewer.window);
    this.gtk.void.gtk_window_set_keep_above(viewer.window, 1);
    this.gtk.void.gtk_window_set_skip_taskbar_hint(viewer.window, 1);
    return {x: bounds[0], y: bounds[1], width: bounds[2], height: bounds[3]};
  }
  resizeCropContent(crop, width, height) {
    const gtk = this.gtk;
    // GTK's requested window size excludes its CSD title bar. WebKit CSS and
    // GTK content coordinates are logical pixels; a delayed viewport message
    // must not derive a new scale from an allocation that has already changed.
    const minimum = new Int32Array(1), natural = new Int32Array(1);
    gtk.void.gtk_widget_get_preferred_width(crop.cropHeader, minimum.buffer, natural.buffer);
    if (!crop.windowedRemote && width < minimum[0]) { width=minimum[0]; if (crop.aspectRatio) height=width / crop.aspectRatio; }
    this.constrainCropWindow(crop,width);
    gtk.void.gtk_window_resize(crop.window, Math.round(width), Math.round(height + (crop.windowedRemote ? 40 : 0)));
    return {width:Math.round(width), height:Math.round(height)};
  }
  sourceCropWindow(viewer, active, presentation) {
    const gtk=this.gtk;
    if (active && viewer.sourceCrop.record.windowed !== true) {
      viewer.cropShells ??= new GtkCropShells(this, viewer);
      if (viewer.cropShells.activate(viewer.sourceCrop)) {
        viewer.pendingCropWindow = null;
        this.updateSourceCropSettings(viewer);
        viewer.refreshNativeVisibility?.();
        return;
      }
    } else if (!active && viewer.cropShells?.active) {
      viewer.cropShells.deactivate(viewer.suspendedCrop === viewer.sourceCrop);
      return;
    }
    viewer.pendingCropWindow = null;
    // GTK saves content dimensions. Protect restored sizes just like a new
    // crop until WebKit acknowledges them, ignoring its old desktop viewport.
    if (active && !viewer.sourceCrop.initialContent)
      viewer.sourceCrop.initialContent = {width:viewer.state.width,height:Math.max(1,viewer.state.height - (viewer.windowedRemote ? 40 : 0))};
    gtk.void.gtk_window_unfullscreen(viewer.window);
    gtk.void.gtk_window_set_type_hint(viewer.window,active ? 0 : 6);
    gtk.void.gtk_window_set_skip_taskbar_hint(viewer.window,Number(!active));
    const nativeHeader = active && !viewer.windowedRemote;
    gtk.void.gtk_window_set_decorated(viewer.window,Number(nativeHeader));
    gtk.void.gtk_window_set_resizable(viewer.window,1);
    gtk.void.gtk_widget_set_no_show_all(viewer.cropHeader,!nativeHeader);
    if (!active) {
      gtk.void.gtk_widget_hide(viewer.cropHeader);
      gtk.void.gtk_window_set_geometry_hints(viewer.window,null,new ArrayBuffer(56),0);
      return;
    }
    if (nativeHeader) gtk.void.gtk_widget_show_all(viewer.cropHeader);
    else gtk.void.gtk_widget_hide(viewer.cropHeader);
    gtk.void.gtk_window_set_keep_above(viewer.window,Number(viewer.state.top));
    viewer.pendingCropWindow = {crop:viewer.sourceCrop, content:{...viewer.sourceCrop.initialContent}};
    this.applySourceCropWindow(viewer);
    gtk.void.gtk_window_set_focus_on_map(viewer.window, 0);
    if (presentation?.maximized) gtk.void.gtk_window_maximize(viewer.window);
    if (presentation?.minimized) gtk.void.gtk_window_iconify(viewer.window);
    gtk.void.gtk_widget_show(viewer.window);
    this.allowKeyboardGrab(viewer, true);
    gtk.void.gtk_widget_set_visible(viewer.displayModeControls, Number(viewer.sourceCrop.record.windowed === true));
    gtk.void.gtk_widget_set_visible(viewer.cropNativeSizeButton, Number(viewer.sourceCrop.record.windowed !== true));
    this.updateSourceCropSettings(viewer);
  }
  applySourceCropWindow(viewer) {
    if (!viewer.pendingCropWindow || viewer.pendingCropWindow.crop !== viewer.sourceCrop) return;
    const gtk = this.gtk, surface = gtk.ptr.gtk_widget_get_window(viewer.window);
    // A fullscreen window restores its old frame asynchronously. Place the
    // crop only after GTK has observed the compositor's fullscreen exit.
    if (!surface || (this.gdk.gdk_window_get_state(surface) & 16)) return;
    const content = viewer.pendingCropWindow.content;
    viewer.pendingCropWindow = null;
    gtk.void.gtk_window_resize(viewer.window,content.width,
      content.height + (viewer.windowedRemote ? 40 : 0));
    if (Number.isInteger(viewer.state.x) && Number.isInteger(viewer.state.y))
      gtk.void.gtk_window_move(viewer.window,viewer.state.x,viewer.state.y);
  }
  cropContentOrigin(viewer) {
    const surface = this.gtk.ptr.gtk_widget_get_window(viewer.window);
    if (!surface) return null;
    const x = new Int32Array(1), y = new Int32Array(1);
    const dx = new Int32Array(1), dy = new Int32Array(1);
    if (!this.gtk.gtk_widget_translate_coordinates(viewer.web, viewer.window, 0, 0, dx.buffer, dy.buffer)) return null;
    if (!this.gdk.gdk_window_get_origin(surface, x.buffer, y.buffer)) return null;
    return {x:x[0] + dx[0], y:y[0] + dy[0]};
  }
  finishCropPlacement(viewer) {
    const position = viewer.sourceCrop?.initialPosition;
    if (!position || viewer.pendingCropWindow) return;
    const gtk=this.gtk, x=new Int32Array(1), y=new Int32Array(1);
    const origin = this.cropContentOrigin(viewer);
    if (!origin) return;
    gtk.void.gtk_window_get_position(viewer.window,x.buffer,y.buffer);
    const frame = {x:x[0] + position.x - origin.x, y:y[0] + position.y - origin.y};
    gtk.void.gtk_window_move(viewer.window,frame.x,frame.y);
    Object.assign(viewer.state,frame);
    viewer.sourceCrop.initialPosition = null;
  }
  updateSourceCropSettings(viewer) {
    if (!viewer.displayModeButtons || !viewer.sourceCrop) return;
    const settings = viewer.sourceCrop.settings();
    this.gtk.void.gtk_widget_set_sensitive(viewer.cropNativeSizeButton,Number(!settings.cropNativeSizeDisabled));
    viewer.updatingDisplayMode = true;
    for (const mode of ['local','fit']) {
      const button = viewer.displayModeButtons[mode];
      this.gtk.void.gtk_toggle_button_set_active(button,Number(settings.displayMode === mode));
      this.gtk.void.gtk_widget_set_sensitive(button,Number(mode === 'local' || settings.fitAvailable));
    }
    viewer.updatingDisplayMode = false;
  }
  sourceCropMenu(viewer,text) {
    viewer.sourceMenuText=text;

  }
  constrainCropWindow(crop, requestedWidth) {
    const gtk=this.gtk;
    if (!crop.aspectRatio) {
      gtk.void.gtk_window_set_geometry_hints(crop.window,null,new ArrayBuffer(56),0);
      crop.nativeAspectRatio = null;
      return;
    }
    const width=gtk.gtk_widget_get_allocated_width(crop.web), height=gtk.gtk_widget_get_allocated_height(crop.web) - (crop.windowedRemote ? 40 : 0);
    if (width<=1 || height<=1 || !crop.contentSize) return;
    // The window manager constrains the whole CSD surface, including shadows
    // and the header. Recalculate its ratio as content scales: a constant
    // outer ratio would progressively distort the content's fixed ratio.
    const baseWidth=gtk.gtk_widget_get_allocated_width(crop.window)-width;
    const baseHeight=gtk.gtk_widget_get_allocated_height(crop.window)-height;
    crop.aspectBase=[baseWidth,baseHeight];
    const contentWidth=requestedWidth ?? width;
    const ratio=(contentWidth+baseWidth)/(contentWidth/crop.aspectRatio+baseHeight);
    if(crop.nativeAspectRatio===ratio) return;
    crop.nativeAspectRatio=ratio;
    const geometry=new ArrayBuffer(56), hints=new DataView(geometry);
    hints.setFloat64(32,ratio,true); hints.setFloat64(40,ratio,true);
    gtk.void.gtk_window_set_geometry_hints(crop.window,null,geometry,16);
  }
  moveViewer(viewer, frame) {
    if (viewer.nativeWayland) return;
    this.gtk.void.gtk_window_move(viewer.window, frame.x, frame.y);
    this.gtk.void.gtk_window_resize(viewer.window, frame.width, frame.height);
    const surface = this.gtk.ptr.gtk_widget_get_window(viewer.window);
    if (!surface) return;
    const display = this.gdk.ptr.gdk_display_get_default();
    const xdisplay = this.gdk.ptr.gdk_x11_display_get_xdisplay(display);
    const xid = this.gdk.u64.gdk_x11_window_get_xid(surface);
    const x = this.x ??= Native.library('libX11.so.6'), scale = viewer.windowScale;
    x.XMoveResizeWindow(xdisplay, xid, frame.x * scale, frame.y * scale, frame.width * scale, frame.height * scale);
    x.XFlush(xdisplay);
  }
  fullscreenViewer(viewer, active) {
    if (viewer.nativeWayland) {
      if (active) {
        this.gtk.void.gtk_window_set_type_hint(viewer.window, 0);
        this.gtk.void.gtk_window_fullscreen_on_monitor(viewer.window,
          this.gdk.ptr.gdk_screen_get_default(), viewer.fullscreenMonitor ?? 0);
      }
      return;
    }
    // Dock windows move freely during the slide, but desktop panels can stack
    // above them. At arrival use a normal fullscreen window so the compositor
    // suppresses panels, just as it does for other fullscreen applications.
    if (active) {
      this.gtk.void.gtk_window_set_type_hint(viewer.window, 0); // NORMAL
      this.gtk.void.gtk_window_set_keep_above(viewer.window, Number(viewer.coverLocalApps));
      if (viewer.partialDesktop) this.gtk.void.gtk_window_unfullscreen(viewer.window);
      else this.gtk.void.gtk_window_fullscreen(viewer.window);
      if (!viewer.workspaceMode) this.gtk.void.gtk_window_present(viewer.window);
    } else {
      this.gtk.void.gtk_window_unfullscreen(viewer.window);
      this.gtk.void.gtk_window_set_type_hint(viewer.window, 6); // DOCK
    }
  }
  closeSuspendedCrop(viewer, crop) { viewer.cropShells?.close(crop); }
  showViewer(viewer, visible) {
    if (!visible && viewer.cropShells?.active && viewer.suspendedCrop === viewer.sourceCrop) return;
    if (visible) {
      this.gtk.void.gtk_window_set_focus_on_map(viewer.window, Number(!viewer.workspaceMode && !viewer.sourceCrop));
      this.gtk.void.gtk_widget_show_all(viewer.window);
      // The compositor can now identify this mapped viewer. Set permission
      // before the slide, rather than racing its first keyboard grab.
      this.allowKeyboardGrab(viewer, true);
      const display = this.gdk.ptr.gdk_display_get_default();
      const cursor = this.gdk.ptr.gdk_cursor_new_from_name(display, 'default');
      if (!Native.isNull(cursor)) {
        for (const widget of [viewer.window, viewer.web]) {
          const surface = this.gtk.ptr.gtk_widget_get_window(widget);
          if (!Native.isNull(surface)) this.gdk.void.gdk_window_set_cursor(surface, cursor);
        }
        this.objects.void.g_object_unref(cursor);
      }
    }
    else this.gtk.void.gtk_widget_hide(viewer.window);
  }
  focusViewer(viewer) {
    viewer.parent.logProtocol(viewer.computer,{event:'window-focus-request',reason:viewer.sourceCrop ? 'Explicit crop/window activation' : 'Desktop entry'});
    this.gtk.void.gtk_window_present(viewer.window);
    this.gtk.void.gtk_widget_grab_focus(viewer.web);
    if (!viewer.nativeWayland) {
      const surface = this.gtk.ptr.gtk_widget_get_window(viewer.window);
      if (!surface) return;
      const display = this.gdk.ptr.gdk_display_get_default();
      const xdisplay = this.gdk.ptr.gdk_x11_display_get_xdisplay(display);
      const xid = this.gdk.u64.gdk_x11_window_get_xid(surface);
      const x = this.x ??= Native.library('libX11.so.6');
      // A user touching an entry strip explicitly requests keyboard focus.
      x.XSetInputFocus(xdisplay, xid, 2, 0n);
      x.XFlush(xdisplay);
    }
  }
  keyboardFocused(viewer) { return !!this.gtk.gtk_window_is_active(viewer.window); }
  allowKeyboardGrab(viewer, active) {
    if (viewer.nativeWayland) return;
    const surface = this.gtk.ptr.gtk_widget_get_window(viewer.window);
    if (!surface) return;
    const display = this.gdk.ptr.gdk_x11_display_get_xdisplay(this.gdk.ptr.gdk_display_get_default());
    const x = this.x ??= Native.library('libX11.so.6');
    const xid = this.gdk.u64.gdk_x11_window_get_xid(surface);
    prepareKeyboardPriority(x, display, xid, 'com.thingcontrol.relay.remote', 'NicotineRelayRemote');
    // The per-window XWayland protocol asks the compositor to inhibit shortcuts
    // for this viewer. Permission remains until destruction; only an active
    // grab inhibits shortcuts. No global desktop preferences are changed.
    // XClientMessageEvent, LP64: header through format at 48; data.l starts at 56.
    const message = new ArrayBuffer(192), fields = new DataView(message);
    fields.setInt32(0, 33, true); // ClientMessage
    fields.setBigUint64(24, Native.address(display), true);
    fields.setBigUint64(32, xid, true);
    fields.setBigUint64(40, x.u64.XInternAtom(display, '_XWAYLAND_MAY_GRAB_KEYBOARD', 0), true);
    fields.setInt32(48, 32, true);
    fields.setBigInt64(56, active ? 1n : 0n, true);
    x.XSendEvent(display, x.u64.XDefaultRootWindow(display), 0, 0x180000n, message);
    x.XFlush(display);
  }
  captureKeyboard(viewer, active) {
    if (!active) {
      if (this.keyboardViewer === viewer) {
        this.keyboardViewer = null;
        this.gdk.void.gdk_seat_ungrab(this.keyboardSeat);
      }
      return false;
    }
    const surface = this.gtk.ptr.gtk_widget_get_window(viewer.window);
    if (!surface) return false;
    const display = this.gdk.ptr.gdk_display_get_default();
    const seat = this.gdk.ptr.gdk_display_get_default_seat(display);
    this.keyboardViewer?.setKeyboardCapture(false);
    // Capture pointer and keyboard together. Owner events preserves normal
    // WebView hit testing, including return strips and dragging. The grab
    // prevents local window-manager mouse bindings from stealing remote input.
    // GDK requests Wayland shortcut inhibition only for a keyboard-only grab.
    const capabilities = viewer.nativeWayland ? 8 : 9;
    const status = this.gdk.gdk_seat_grab(seat, surface, capabilities, 1, null, null, undefined, null);
    if (status !== 0) return false;
    this.keyboardSeat = seat;
    this.keyboardViewer = viewer;
    return true;
  }
  close() {
    this.keyboardViewer?.setKeyboardCapture(false);
    this.setEdges([]);
    this.waylandEdges?.close();
    for (const strip of this.edgeWindows.values()) this.gtk.void.gtk_widget_destroy(strip.window);
    this.edgeWindows.clear();
    this.edgeSignature = undefined;
    if (this.remoteDisplay) {
      this.gdk.void.gdk_display_close(this.remoteDisplay);
      this.remoteDisplay = null;
    }
  }
}
